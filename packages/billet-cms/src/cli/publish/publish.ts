/**
 * Publish a site's definitions into the CMS's tables on deploy.
 *
 * The site is the source of truth; the database is the runtime contract. This
 * runs once per deploy, writes the block types, page types, slots, sections,
 * collections and menus the site declares, and marks anything a previous deploy declared but this one
 * no longer does as `removed_at` — never deleting it (Q4), so saved content
 * keeps pointing at a row and the CMS can flag what no longer validates.
 * Sidebar links are the exception: nothing points at one, so a changed list
 * replaces the stored one.
 *
 * Re-publishing the same definitions writes nothing: each stored document
 * carries a schema hash the next publish compares against, so an unchanged
 * deploy leaves `content_version` alone and the site's cache stays warm.
 */
import type { SQL } from "bun";
import {
  type FieldMetadata,
  MAX_SIDEBAR_LINKS,
  type StoredCollection,
  type StoredPageType,
  type StoredSchema,
  TABLES,
} from "../../contract";
import {
  type BlockDefinitionShape,
  type BlockFields,
  blockStoredSchema,
  type CollectionDefinition,
  collectionStoredSchema,
  type MenuDefinition,
  type PageTypeDefinition,
  pageTypeStoredSchema,
  type SectionDefinition,
  type SidebarLinkDefinition,
  type SlotDefinition,
} from "../../fields";
import { assertContractVersion, CmsNotSetUpError } from "./version";

/** Everything a site's config module declares. */
export interface SiteDefinitions {
  blocks?: readonly BlockDefinitionShape[];
  slots?: readonly SlotDefinition[];
  pageTypes?: readonly PageTypeDefinition[];
  /** Optional: a site that declares no sections still publishes. */
  sections?: readonly SectionDefinition[];
  /** Optional: a site that declares no collections still publishes. */
  collections?: readonly CollectionDefinition[];
  /** Optional: a site that declares no menus still publishes. */
  menus?: readonly MenuDefinition[];
  /** Optional: a site that declares none gets the sidebar's View site alone. */
  sidebarLinks?: readonly SidebarLinkDefinition[];
}

/** What one publish did, for the CLI's summary and the tests' assertions. */
export interface PublishSummary {
  blocks: number;
  pageTypes: number;
  slots: number;
  sections: number;
  collections: number;
  menus: number;
  sidebarLinks: number;
  removedBlocks: number;
  removedPageTypes: number;
  removedSlots: number;
  removedSections: number;
  removedCollections: number;
  removedMenus: number;
  /** `cms_meta.content_version` after the publish. */
  contentVersion: number;
  /** False when every definition was already stored as-is. */
  changed: boolean;
}

interface MetaRow {
  contract_version: string;
  content_version: string;
}

interface DefinitionRow {
  name: string;
  removed_at: Date | null;
}

interface BlockTypeRow extends DefinitionRow {
  schema_hash: string;
}

interface PageTypeRow extends DefinitionRow {
  schema_hash: string;
}

interface SlotRow extends DefinitionRow {
  block_name: string;
  label: string | null;
  help: string | null;
  position: number;
}

interface SectionRow extends DefinitionRow {
  label: string | null;
  paths: string[];
  position: number;
}

interface CollectionRow extends DefinitionRow {
  schema_hash: string;
}

interface MenuRow extends DefinitionRow {
  label: string | null;
  help: string | null;
  depth: number;
  max_items: number | null;
  descriptions: boolean;
  position: number;
}

interface SidebarLinkRow {
  label: string;
  href: string;
  icon: string;
}

interface SyncResult {
  changed: boolean;
  removed: number;
}

// SQLSTATEs that mean "the CMS's schema isn't what this build expects": the
// `cms_meta` relation is missing, or the column holding the version is. Both
// are setup problems, not mismatches — `assertContractVersion` has nothing to
// compare.
const NOT_SET_UP_CODES = new Set(["42P01", "42703"]);

const isNotSetUp = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { errno?: unknown }).errno;
  return typeof code === "string" && NOT_SET_UP_CODES.has(code);
};

/**
 * Check the shape of a site's definitions before any database work.
 *
 * A config module is plain data from outside this package, so the loader
 * cannot rely on the types: a mis-wired `blocks: [slotDefinition]` should say
 * so clearly rather than fail later on a missing field.
 */
export const validateDefinitions = (definitions: SiteDefinitions): void => {
  assertArrays(definitions);
  checkKind(definitions.blocks, "block", "blocks");
  checkKind(definitions.pageTypes, "pageType", "pageTypes");
  checkKind(definitions.slots, "slot", "slots");
  checkKind(definitions.sections, "section", "sections");
  checkKind(definitions.collections, "collection", "collections");
  checkKind(definitions.menus, "menu", "menus");
  checkKind(definitions.sidebarLinks, "sidebarLink", "sidebarLinks");
  if ((definitions.sidebarLinks ?? []).length > MAX_SIDEBAR_LINKS) {
    throw new Error(
      `The CMS config declares ${definitions.sidebarLinks?.length} sidebar links; the sidebar holds ${MAX_SIDEBAR_LINKS} at most`,
    );
  }
  assertUniqueNames(
    (definitions.blocks ?? []).map(({ name }) => name),
    "block type",
  );
  assertUniqueNames(
    (definitions.pageTypes ?? []).map(({ name }) => name),
    "page type",
  );
  assertUniqueNames(
    (definitions.slots ?? []).map(({ name }) => name),
    "slot",
  );
  assertUniqueNames(
    (definitions.sections ?? []).map(({ name }) => name),
    "section",
  );
  assertUniqueNames(
    (definitions.collections ?? []).map(({ name }) => name),
    "collection",
  );
  assertUniqueNames(
    (definitions.menus ?? []).map(({ name }) => name),
    "menu",
  );
  assertBlocksResolve(definitions);
  assertRefsResolve(definitions);
  assertChildTypesResolve(definitions);
};

/**
 * Refuse a page type whose `children.allowed` names a type this publish doesn't
 * declare: the CMS would offer no way to create the only pages allowed there.
 */
const assertChildTypesResolve = (definitions: SiteDefinitions): void => {
  const names = new Set((definitions.pageTypes ?? []).map(({ name }) => name));
  for (const definition of definitions.pageTypes ?? []) {
    for (const child of definition.children?.allowed ?? []) {
      if (!names.has(child)) {
        throw new Error(
          `Page type "${definition.name}" allows "${child}" pages under it, but this publish doesn't declare a page type by that name`,
        );
      }
    }
  }
};

/**
 * Require the original three collections to be present, and each one an array.
 *
 * A site with no blocks must still export `blocks = []`: an absent key reads
 * the same as a config wired to the wrong module, and only the explicit empty
 * array says the site means it. `sections` is the exception — it is optional,
 * so an absent key means "no sections" and every page groups by type, and so are
 * `collections`, `menus` and `sidebarLinks`. A value
 * that isn't an array is checked here too, so a `blocks: {}` typo names itself
 * instead of failing later as a confusing "not iterable" from the validator
 * below.
 */
const assertArrays = (definitions: SiteDefinitions): void => {
  const arrays = {
    blocks: definitions.blocks,
    pageTypes: definitions.pageTypes,
    slots: definitions.slots,
    sections: definitions.sections,
    collections: definitions.collections,
    menus: definitions.menus,
    sidebarLinks: definitions.sidebarLinks,
  };

  for (const [name, value] of Object.entries(arrays)) {
    if (value !== undefined && !Array.isArray(value)) {
      throw new Error(
        `Expected "${name}" in the CMS config to be an array, but it is ` +
          `${describeType(value)}. Export it as an array — for example ` +
          `\`export const ${name} = []\`.`,
      );
    }
  }

  if (
    definitions.blocks === undefined &&
    definitions.pageTypes === undefined &&
    definitions.slots === undefined
  ) {
    throw new Error(
      "The CMS config declares none of blocks, pageTypes or slots. Export the " +
        "definitions you have — a site with no blocks should still " +
        "`export const blocks = []` — then publish again.",
    );
  }
};

const describeType = (value: unknown): string =>
  value === null ? "null" : typeof value;

/**
 * Every block a slot or page type names has to be in the same publish.
 *
 * A slot filled by an undeclared block, or a page type allowing one, would
 * publish a row the CMS can't build a form from — a dangling reference that
 * only shows up when an editor opens the page. The config is all in one file,
 * so this is a mistake the publish can name before it writes anything.
 */
const assertBlocksResolve = (definitions: SiteDefinitions): void => {
  const blockNames = new Set(
    (definitions.blocks ?? []).map(({ name }) => name),
  );

  for (const definition of definitions.slots ?? []) {
    if (!blockNames.has(definition.blockName)) {
      throw new Error(
        `Slot "${definition.name}" is filled by block "${definition.blockName}", which this publish doesn't declare`,
      );
    }
  }

  for (const definition of definitions.pageTypes ?? []) {
    const referenced = [
      ...definition.allowedBlocks,
      ...definition.requiredBlocks,
    ];
    for (const block of referenced) {
      if (!blockNames.has(block.name)) {
        throw new Error(
          `Page type "${definition.name}" references block "${block.name}", which this publish doesn't declare`,
        );
      }
    }
  }
};

/** Every `ref` field in a metadata tree, through lists and groups. */
const refsIn = (fields: readonly FieldMetadata[]): FieldMetadata[] =>
  fields.flatMap((field) => [
    ...(field.kind === "ref" ? [field] : []),
    ...(field.of ? refsIn([field.of]) : []),
    ...(field.fields ? refsIn(field.fields) : []),
  ]);

const metadataOf = (fields: BlockFields): FieldMetadata[] =>
  Object.entries(fields).map(([name, field]) => field.metadata(name));

/**
 * Every `ref()` has to name a collection this publish declares.
 *
 * A ref to an undeclared collection publishes a picker with nothing to pick
 * from, and a typo in a collection name would only show up as an editor
 * staring at an empty list — so the publish names it before it writes.
 */
const assertRefsResolve = (definitions: SiteDefinitions): void => {
  const collectionNames = new Set(
    (definitions.collections ?? []).map(({ name }) => name),
  );
  const owners: [string, BlockFields][] = [
    ...(definitions.blocks ?? []).map((definition): [string, BlockFields] => [
      `Block "${definition.name}"`,
      definition.fields,
    ]),
    ...(definitions.pageTypes ?? []).map(
      (definition): [string, BlockFields] => [
        `Page type "${definition.name}"`,
        definition.fields ?? {},
      ],
    ),
    ...(definitions.collections ?? []).map(
      (definition): [string, BlockFields] => [
        `Collection "${definition.name}"`,
        definition.fields,
      ],
    ),
  ];
  for (const [owner, fields] of owners) {
    for (const field of refsIn(metadataOf(fields))) {
      if (field.collection && !collectionNames.has(field.collection)) {
        throw new Error(
          `${owner} has a ref to collection "${field.collection}", which this publish doesn't declare`,
        );
      }
    }
  }
};

const checkKind = (
  definitions: readonly { kind?: string; name?: string }[] | undefined,
  expected: string,
  collection: string,
): void => {
  for (const definition of definitions ?? []) {
    if (definition.kind !== expected) {
      const named = definition.name ? ` ("${definition.name}")` : "";
      throw new Error(
        `Expected "${collection}" to contain only ${expected} definitions, but found "${definition.kind ?? "unknown"}"${named}`,
      );
    }
  }
};

const assertUniqueNames = (
  names: readonly string[],
  collection: string,
): void => {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      throw new Error(`Duplicate ${collection} "${name}" in this publish`);
    }
    seen.add(name);
  }
};

export const publish = async (
  sql: SQL,
  definitions: SiteDefinitions,
): Promise<PublishSummary> => {
  validateDefinitions(definitions);

  const blocks = definitions.blocks ?? [];
  const pageTypes = definitions.pageTypes ?? [];
  const slots = definitions.slots ?? [];
  const sections = definitions.sections ?? [];
  const collections = definitions.collections ?? [];
  const menus = definitions.menus ?? [];
  const sidebarLinks = definitions.sidebarLinks ?? [];

  return await sql.begin(async (tx) => {
    const meta = await readMeta(tx);
    assertContractVersion(meta?.contract_version);

    // One timestamp for every row this publish marks removed, so a deploy's
    // removals read as a single event.
    const removedAt = new Date();
    const blockResult = await syncBlockTypes(tx, blocks, removedAt);
    const pageTypeResult = await syncPageTypes(tx, pageTypes, removedAt);
    const slotResult = await syncSlots(tx, slots, removedAt);
    const sectionResult = await syncSections(tx, sections, removedAt);
    const collectionResult = await syncCollections(tx, collections, removedAt);
    const menuResult = await syncMenus(tx, menus, removedAt);
    const sidebarLinksChanged = await syncSidebarLinks(tx, sidebarLinks);

    const changed =
      blockResult.changed ||
      pageTypeResult.changed ||
      slotResult.changed ||
      sectionResult.changed ||
      collectionResult.changed ||
      menuResult.changed ||
      sidebarLinksChanged;
    const contentVersion = changed
      ? await bumpContentVersion(tx)
      : Number(meta?.content_version ?? 0);

    return {
      blocks: blocks.length,
      pageTypes: pageTypes.length,
      slots: slots.length,
      sections: sections.length,
      collections: collections.length,
      menus: menus.length,
      sidebarLinks: sidebarLinks.length,
      removedBlocks: blockResult.removed,
      removedPageTypes: pageTypeResult.removed,
      removedSlots: slotResult.removed,
      removedSections: sectionResult.removed,
      removedCollections: collectionResult.removed,
      removedMenus: menuResult.removed,
      contentVersion,
      changed,
    };
  });
};

const readMeta = async (tx: SQL): Promise<MetaRow | undefined> => {
  try {
    // `FOR UPDATE` is what serialises concurrent publishes. Two deploys racing
    // would otherwise both read the pre-publish `content_version`, both decide
    // their definitions changed, and collide writing rows (or bump the version
    // twice for one change). The lock makes the second wait, re-read the row
    // after the first commits, and see the definitions already current.
    const rows = (await tx.unsafe(
      `SELECT contract_version, content_version FROM ${TABLES.meta} WHERE id = 1 FOR UPDATE`,
    )) as MetaRow[];
    return rows[0];
  } catch (error) {
    if (isNotSetUp(error)) throw new CmsNotSetUpError();
    throw error;
  }
};

const bumpContentVersion = async (tx: SQL): Promise<number> => {
  const rows = (await tx.unsafe(
    `UPDATE ${TABLES.meta}
     SET content_version = content_version + 1, updated_at = CURRENT_TIMESTAMP
     WHERE id = 1
     RETURNING content_version`,
  )) as { content_version: string }[];
  return Number(rows[0]?.content_version ?? 0);
};

/**
 * Mark every stored row a deploy no longer declares as removed.
 *
 * A row already marked removed is left alone, so its original `removed_at` —
 * when the site dropped it — is never overwritten by a later publish.
 */
const markMissingRemoved = async (
  tx: SQL,
  table: string,
  existing: readonly DefinitionRow[],
  desiredNames: ReadonlySet<string>,
  removedAt: Date,
): Promise<number> => {
  let removed = 0;
  for (const row of existing) {
    if (desiredNames.has(row.name) || row.removed_at !== null) continue;
    await tx.unsafe(
      `UPDATE ${table}
       SET removed_at = $1, updated_at = CURRENT_TIMESTAMP
       WHERE name = $2`,
      [removedAt, row.name],
    );
    removed += 1;
  }
  return removed;
};

const syncBlockTypes = async (
  tx: SQL,
  blocks: readonly BlockDefinitionShape[],
  removedAt: Date,
): Promise<SyncResult> => {
  const desired = new Map<string, StoredSchema>();
  for (const definition of blocks) {
    desired.set(definition.name, blockStoredSchema(definition));
  }

  const existing = (await tx.unsafe(
    `SELECT name, schema_hash, removed_at FROM ${TABLES.blockTypes}`,
  )) as BlockTypeRow[];

  let changed = false;
  for (const [name, schema] of desired) {
    const current = existing.find((row) => row.name === name);
    if (current === undefined) {
      await tx.unsafe(
        `INSERT INTO ${TABLES.blockTypes}
           (name, label, json_schema, fields, schema_hash)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          name,
          schema.label,
          schema.jsonSchema,
          schema.fields,
          schema.schemaHash,
        ],
      );
      changed = true;
    } else if (
      current.schema_hash !== schema.schemaHash ||
      current.removed_at !== null
    ) {
      // A re-added block clears `removed_at`; a changed one rewrites its schema.
      await tx.unsafe(
        `UPDATE ${TABLES.blockTypes}
         SET label = $1, json_schema = $2, fields = $3, schema_hash = $4,
             removed_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE name = $5`,
        [
          schema.label,
          schema.jsonSchema,
          schema.fields,
          schema.schemaHash,
          name,
        ],
      );
      changed = true;
    }
  }

  const removed = await markMissingRemoved(
    tx,
    TABLES.blockTypes,
    existing,
    new Set(desired.keys()),
    removedAt,
  );
  return { changed: changed || removed > 0, removed };
};

const syncPageTypes = async (
  tx: SQL,
  pageTypes: readonly PageTypeDefinition[],
  removedAt: Date,
): Promise<SyncResult> => {
  const desired = new Map<string, StoredPageType>();
  for (const definition of pageTypes) {
    desired.set(definition.name, pageTypeStoredSchema(definition));
  }

  const existing = (await tx.unsafe(
    `SELECT name, schema_hash, removed_at FROM ${TABLES.pageTypes}`,
  )) as PageTypeRow[];

  let changed = false;
  for (const [name, schema] of desired) {
    const current = existing.find((row) => row.name === name);
    if (current === undefined) {
      await tx.unsafe(
        `INSERT INTO ${TABLES.pageTypes}
           (name, label, help, allowed_blocks, required_blocks, block_limits,
            json_schema, schema_hash, fields, fields_json_schema, children)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          name,
          schema.label ?? null,
          schema.help ?? null,
          schema.allowedBlocks,
          schema.requiredBlocks,
          schema.limits,
          schema.jsonSchema,
          schema.schemaHash,
          schema.fields ?? null,
          schema.fieldsJsonSchema ?? null,
          schema.children ?? null,
        ],
      );
      changed = true;
    } else if (
      current.schema_hash !== schema.schemaHash ||
      current.removed_at !== null
    ) {
      await tx.unsafe(
        `UPDATE ${TABLES.pageTypes}
         SET label = $1, help = $2, allowed_blocks = $3, required_blocks = $4,
             block_limits = $5, json_schema = $6, schema_hash = $7,
             fields = $8, fields_json_schema = $9, children = $10,
             removed_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE name = $11`,
        [
          schema.label ?? null,
          schema.help ?? null,
          schema.allowedBlocks,
          schema.requiredBlocks,
          schema.limits,
          schema.jsonSchema,
          schema.schemaHash,
          schema.fields ?? null,
          schema.fieldsJsonSchema ?? null,
          schema.children ?? null,
          name,
        ],
      );
      changed = true;
    }
  }

  const removed = await markMissingRemoved(
    tx,
    TABLES.pageTypes,
    existing,
    new Set(desired.keys()),
    removedAt,
  );
  return { changed: changed || removed > 0, removed };
};

/**
 * `position` is the slot's place in the config array, compared like a
 * section's: moving a slot in the config re-publishes its row, and the CMS
 * lists slots in that order.
 */
const slotMatches = (
  row: SlotRow,
  definition: SlotDefinition,
  position: number,
): boolean =>
  row.position === position &&
  row.block_name === definition.blockName &&
  (row.label ?? null) === (definition.label ?? null) &&
  (row.help ?? null) === (definition.help ?? null);

const syncSlots = async (
  tx: SQL,
  slots: readonly SlotDefinition[],
  removedAt: Date,
): Promise<SyncResult> => {
  const existing = (await tx.unsafe(
    `SELECT name, block_name, label, help, position,
            removed_at
     FROM ${TABLES.slots}`,
  )) as SlotRow[];

  let changed = false;
  for (const [position, definition] of slots.entries()) {
    const current = existing.find((row) => row.name === definition.name);
    if (current === undefined) {
      await tx.unsafe(
        `INSERT INTO ${TABLES.slots}
           (name, block_name, label, help, position)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          definition.name,
          definition.blockName,
          definition.label ?? null,
          definition.help ?? null,
          position,
        ],
      );
      changed = true;
    } else if (
      !slotMatches(current, definition, position) ||
      current.removed_at !== null
    ) {
      await tx.unsafe(
        `UPDATE ${TABLES.slots}
         SET block_name = $1, label = $2, help = $3, position = $4,
             removed_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE name = $5`,
        [
          definition.blockName,
          definition.label ?? null,
          definition.help ?? null,
          position,
          definition.name,
        ],
      );
      changed = true;
    }
  }

  const removed = await markMissingRemoved(
    tx,
    TABLES.slots,
    existing,
    new Set(slots.map(({ name }) => name)),
    removedAt,
  );
  return { changed: changed || removed > 0, removed };
};

/**
 * A section has no schema hash: its row is just where it sits and what it
 * matches, so a re-publish compares the stored values directly.
 *
 * `position` is the section's place in the config array. It is part of the
 * comparison, so moving a section up or down rewrites its row and the Pages
 * list follows the new order.
 */
const sectionMatches = (
  row: SectionRow,
  definition: SectionDefinition,
  position: number,
): boolean =>
  (row.label ?? null) === (definition.label ?? null) &&
  row.position === position &&
  row.paths.length === definition.paths.length &&
  row.paths.every((path, index) => path === definition.paths[index]);

const syncSections = async (
  tx: SQL,
  sections: readonly SectionDefinition[],
  removedAt: Date,
): Promise<SyncResult> => {
  const existing = (await tx.unsafe(
    `SELECT name, label, paths, position, removed_at
     FROM ${TABLES.pageSections}`,
  )) as SectionRow[];

  let changed = false;
  for (const [position, definition] of sections.entries()) {
    const current = existing.find((row) => row.name === definition.name);
    if (current === undefined) {
      await tx.unsafe(
        `INSERT INTO ${TABLES.pageSections} (name, label, paths, position)
         VALUES ($1, $2, $3, $4)`,
        [definition.name, definition.label ?? null, definition.paths, position],
      );
      changed = true;
    } else if (
      !sectionMatches(current, definition, position) ||
      current.removed_at !== null
    ) {
      await tx.unsafe(
        `UPDATE ${TABLES.pageSections}
         SET label = $1, paths = $2, position = $3, removed_at = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE name = $4`,
        [definition.label ?? null, definition.paths, position, definition.name],
      );
      changed = true;
    }
  }

  const removed = await markMissingRemoved(
    tx,
    TABLES.pageSections,
    existing,
    new Set(sections.map(({ name }) => name)),
    removedAt,
  );
  return { changed: changed || removed > 0, removed };
};

const syncCollections = async (
  tx: SQL,
  collections: readonly CollectionDefinition[],
  removedAt: Date,
): Promise<SyncResult> => {
  const desired = new Map<string, StoredCollection>();
  for (const definition of collections) {
    desired.set(definition.name, collectionStoredSchema(definition));
  }

  const existing = (await tx.unsafe(
    `SELECT name, schema_hash, removed_at FROM ${TABLES.collections}`,
  )) as CollectionRow[];

  let changed = false;
  for (const [name, stored] of desired) {
    const current = existing.find((row) => row.name === name);
    const values = [
      stored.label,
      stored.help ?? null,
      stored.titleField,
      stored.order.field,
      stored.order.direction,
      stored.jsonSchema,
      stored.fields,
      stored.schemaHash,
      name,
    ];
    if (current === undefined) {
      await tx.unsafe(
        `INSERT INTO ${TABLES.collections}
           (label, help, title_field, order_field, order_direction,
            json_schema, fields, schema_hash, name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        values,
      );
      changed = true;
    } else if (
      current.schema_hash !== stored.schemaHash ||
      current.removed_at !== null
    ) {
      await tx.unsafe(
        `UPDATE ${TABLES.collections}
         SET label = $1, help = $2, title_field = $3, order_field = $4,
             order_direction = $5, json_schema = $6,
             fields = $7, schema_hash = $8,
             removed_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE name = $9`,
        values,
      );
      changed = true;
    }
  }

  const removed = await markMissingRemoved(
    tx,
    TABLES.collections,
    existing,
    new Set(desired.keys()),
    removedAt,
  );
  return { changed: changed || removed > 0, removed };
};

/**
 * A menu has no schema hash: like a slot, its row is its settings and its place
 * in the config, so a re-publish compares the stored values directly. Raising
 * `depth` or `max` never touches the menu's content; lowering one leaves a
 * published menu as it is until an editor next saves it.
 */
const menuMatches = (
  row: MenuRow,
  definition: MenuDefinition,
  position: number,
): boolean =>
  row.position === position &&
  row.depth === definition.depth &&
  (row.max_items ?? null) === (definition.max ?? null) &&
  row.descriptions === (definition.descriptions === true) &&
  (row.label ?? null) === (definition.label ?? null) &&
  (row.help ?? null) === (definition.help ?? null);

const syncMenus = async (
  tx: SQL,
  menus: readonly MenuDefinition[],
  removedAt: Date,
): Promise<SyncResult> => {
  const existing = (await tx.unsafe(
    `SELECT name, label, help, depth, max_items, descriptions, position,
            removed_at
     FROM ${TABLES.menus}`,
  )) as MenuRow[];

  let changed = false;
  for (const [position, definition] of menus.entries()) {
    const current = existing.find((row) => row.name === definition.name);
    const values = [
      definition.label ?? null,
      definition.help ?? null,
      definition.depth,
      definition.max ?? null,
      definition.descriptions === true,
      position,
      definition.name,
    ];
    if (current === undefined) {
      await tx.unsafe(
        `INSERT INTO ${TABLES.menus}
           (label, help, depth, max_items, descriptions, position, name)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        values,
      );
      changed = true;
    } else if (
      !menuMatches(current, definition, position) ||
      current.removed_at !== null
    ) {
      await tx.unsafe(
        `UPDATE ${TABLES.menus}
         SET label = $1, help = $2, depth = $3, max_items = $4,
             descriptions = $5, position = $6,
             removed_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE name = $7`,
        values,
      );
      changed = true;
    }
  }

  const removed = await markMissingRemoved(
    tx,
    TABLES.menus,
    existing,
    new Set(menus.map(({ name }) => name)),
    removedAt,
  );
  return { changed: changed || removed > 0, removed };
};

/**
 * Sidebar links have no names and nothing refers to them, so the stored list
 * is compared as a whole, in order, and replaced when it differs. Reports
 * whether it wrote anything.
 */
const syncSidebarLinks = async (
  tx: SQL,
  links: readonly SidebarLinkDefinition[],
): Promise<boolean> => {
  const existing = (await tx.unsafe(
    `SELECT label, href, icon FROM ${TABLES.sidebarLinks} ORDER BY position`,
  )) as SidebarLinkRow[];

  const same =
    existing.length === links.length &&
    existing.every(
      (row, index) =>
        row.label === links[index].label &&
        row.href === links[index].href &&
        row.icon === links[index].icon,
    );
  if (same) return false;

  await tx.unsafe(`DELETE FROM ${TABLES.sidebarLinks}`);
  for (const [position, link] of links.entries()) {
    await tx.unsafe(
      `INSERT INTO ${TABLES.sidebarLinks} (position, label, href, icon)
       VALUES ($1, $2, $3, $4)`,
      [position, link.label, link.href, link.icon],
    );
  }
  return true;
};
