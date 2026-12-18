import type {
  BlockDefinitionShape,
  CollectionDefinition,
  PageTypeDefinition,
} from "@alexpricedev/billet-cms/fields";
import {
  blockStoredSchema,
  collectionStoredSchema,
  pageTypeStoredSchema,
} from "@alexpricedev/billet-cms/fields";
import type { SQL } from "bun";

/**
 * Publish a block type into `cms_block_types` the way a site's deploy would.
 *
 * The stored document comes from the plugin's own `blockStoredSchema`, so a
 * test's block and a real publish produce exactly the same row: the JSON Schema
 * the write layer validates against and the field metadata tree the form is
 * built from. `unsafe` mirrors the publish step — the JSONB documents are bound
 * as plain parameters, outside the tagged template the parameter guard checks.
 */
export const seedBlockType = async (
  db: SQL,
  definition: BlockDefinitionShape,
): Promise<string> => {
  const stored = blockStoredSchema(definition);
  const rows = (await db.unsafe(
    `INSERT INTO cms_block_types (name, label, json_schema, fields, schema_hash)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [
      stored.name,
      stored.label,
      stored.jsonSchema,
      stored.fields,
      stored.schemaHash,
    ],
  )) as { id: string }[];
  return rows[0].id;
};

export interface SeedSlotInput {
  name: string;
  blockName: string;
  label?: string;
  /** The slot's place in the site's config. */
  position?: number;
}

export const seedSlot = async (
  db: SQL,
  input: SeedSlotInput,
): Promise<string> => {
  const rows = (await db`
    INSERT INTO cms_slots (name, block_name, label, position)
    VALUES (
      ${input.name},
      ${input.blockName},
      ${input.label ?? null},
      ${input.position ?? 0}
    )
    RETURNING id
  `) as { id: string }[];
  return rows[0].id;
};

export interface SeedMenuInput {
  name: string;
  label?: string;
  help?: string;
  depth?: number;
  max?: number;
  descriptions?: boolean;
  /** The menu's place in the site's config. */
  position?: number;
  removed?: boolean;
}

/** Publish a menu into `cms_menus` the way a site's deploy would. */
export const seedMenu = async (
  db: SQL,
  input: SeedMenuInput,
): Promise<string> => {
  const rows = (await db`
    INSERT INTO cms_menus
      (name, label, help, depth, max_items, descriptions, position, removed_at)
    VALUES (
      ${input.name},
      ${input.label ?? null},
      ${input.help ?? null},
      ${input.depth ?? 2},
      ${input.max ?? null},
      ${input.descriptions ?? false},
      ${input.position ?? 0},
      ${input.removed ? new Date() : null}
    )
    RETURNING id
  `) as { id: string }[];
  return rows[0].id;
};

export interface SeedSectionInput {
  name: string;
  label?: string | null;
  paths: string[];
  position: number;
  removed?: boolean;
}

/**
 * Publish a section into `cms_page_sections` the way a site's deploy would.
 *
 * `paths` is the JSONB column; `unsafe` binds the plain array the way the
 * publish step does, outside the tagged template the parameter guard checks.
 */
export const seedSection = async (
  db: SQL,
  input: SeedSectionInput,
): Promise<string> => {
  const rows = (await db.unsafe(
    `INSERT INTO cms_page_sections (name, label, paths, position, removed_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [
      input.name,
      input.label ?? null,
      input.paths,
      input.position,
      input.removed ? new Date() : null,
    ],
  )) as { id: string }[];
  return rows[0].id;
};

/**
 * Publish a page type into `cms_page_types` the way a site's deploy would.
 *
 * Built from the plugin's `pageTypeStoredSchema`, so the allowed/required blocks,
 * the limits and the JSON Schema are exactly what a publish writes.
 */
export const seedPageType = async (
  db: SQL,
  definition: PageTypeDefinition,
): Promise<string> => {
  const stored = pageTypeStoredSchema(definition);
  const rows = (await db.unsafe(
    `INSERT INTO cms_page_types
       (name, label, help, allowed_blocks, required_blocks, block_limits,
        json_schema, schema_hash, fields, fields_json_schema, children)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id`,
    [
      stored.name,
      stored.label ?? null,
      stored.help ?? null,
      stored.allowedBlocks,
      stored.requiredBlocks,
      stored.limits,
      stored.jsonSchema,
      stored.schemaHash,
      stored.fields ?? null,
      stored.fieldsJsonSchema ?? null,
      stored.children ?? null,
    ],
  )) as { id: string }[];
  return rows[0].id;
};

/**
 * Publish a collection into `cms_collections` the way a site's deploy would,
 * from the plugin's own `collectionStoredSchema`.
 */
export const seedCollection = async (
  db: SQL,
  definition: CollectionDefinition,
): Promise<string> => {
  const stored = collectionStoredSchema(definition);
  const rows = (await db.unsafe(
    `INSERT INTO cms_collections
       (name, label, help, title_field, order_field, order_direction,
        json_schema, fields, schema_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [
      stored.name,
      stored.label,
      stored.help ?? null,
      stored.titleField,
      stored.order.field,
      stored.order.direction,
      stored.jsonSchema,
      stored.fields,
      stored.schemaHash,
    ],
  )) as { id: string }[];
  return rows[0].id;
};
