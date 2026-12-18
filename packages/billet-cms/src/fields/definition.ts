/**
 * Blocks, slots, page types, sections and sidebar links — the things a site
 * declares in code and publishes on deploy.
 *
 * `render` is carried here so a site's templates can use the same definition
 * the publish step sees, but it is never serialised: the CMS builds its forms
 * from the JSON Schema and metadata instead of importing site code.
 */
import { z } from "zod";
import {
  type BlockLimit,
  CHILD_ORDERS,
  type ChildOrder,
  type CollectionOrder,
  DEFAULT_SIDEBAR_LINK_ICON,
  hashJson,
  MAX_SIDEBAR_LINK_LABEL_LENGTH,
  SIDEBAR_LINK_ICONS,
  type SidebarLinkIcon,
  STORED_SCHEMA_FORMAT,
  STORED_SCHEMA_FORMAT_VERSION,
  type StoredCollection,
  type StoredPageType,
  type StoredSchema,
} from "../contract";
import { type Field, type LinkValue, link, readSchemaOf } from "./field";
import { assertName, SLOT_NAME_PATTERN } from "./name";
import { assertMinMax, assertNonNegativeInteger } from "./options";
import { sameOriginPath, sameOriginPathPattern } from "./path";

export type BlockFields = Record<string, Field>;

/** The validated content a block's render function receives. */
export type BlockContent<F extends BlockFields> = {
  [K in keyof F]: z.infer<F[K]["schema"]>;
};

export type BlockRender<F extends BlockFields> = (
  content: BlockContent<F>,
) => unknown;

export interface BlockDefinition<F extends BlockFields = BlockFields>
  extends BlockDefinitionShape {
  readonly fields: F;
  /**
   * The site's render function. Never published, and never called by this
   * package — it is here so a site can keep a block's markup next to its
   * declaration if it wants to.
   *
   * Always present so that `definition.render(content)` keeps typing for the
   * sites that do use it; a block declared without one gets a no-op that
   * returns `undefined`.
   */
  readonly render: BlockRender<F>;
}

/**
 * A block definition with its render function erased.
 *
 * The publish step and `slot()`/`pageType()` never call `render`, and a
 * `BlockDefinition<F>` for a specific `F` is not assignable to
 * `BlockDefinition<BlockFields>` — `render` is contravariant in its content —
 * so the shape is what those APIs take instead.
 */
export interface BlockDefinitionShape {
  readonly kind: "block";
  /** The block type name, unique within its kind. */
  readonly name: string;
  /**
   * The block type's human name, shown to editors instead of the slug. Never
   * empty: `block()` refuses a missing or blank label where it is declared.
   */
  readonly label: string;
  readonly fields: BlockFields;
}

/** The options `block()` takes between its name and its fields. */
export interface BlockOptions {
  /**
   * The human name the CMS shows for this block type ("Full-width image"),
   * in the editor's legends and its Add block menu. Required, and must not be
   * blank.
   */
  label: string;
}

/**
 * A block declared without a render function.
 *
 * Returning `undefined` rather than throwing because nothing in this package
 * calls `render`: it would only ever fire in a site that asked a block it never
 * gave markup to for markup, which its own types already describe.
 */
const noRender: BlockRender<BlockFields> = () => undefined;

/**
 * Define a block type.
 *
 * `label` is the human name the CMS shows wherever the block type appears to
 * an editor. It is required and must not be blank: a slug is not a name an
 * editor should have to decode, and a missing label would otherwise reach the
 * CMS as an empty caption.
 *
 * `render` is optional. The publish step, `slot()` and `pageType()` never call
 * it, and the CMS builds its form from the published metadata, so a site that
 * renders its blocks in templates — most of them — has nothing to put there and
 * should leave it out rather than write a stub.
 */
export const block = <F extends BlockFields>(
  name: string,
  options: BlockOptions,
  fields: F,
  render: BlockRender<F> = noRender,
): BlockDefinition<F> => {
  assertName(name, "block");
  const label = options?.label;
  if (typeof label !== "string" || label.trim() === "") {
    throw new Error(`Block "${name}" must have a non-empty label`);
  }
  for (const fieldName of Object.keys(fields)) {
    assertName(fieldName, "field", { context: `in block "${name}"` });
  }
  if (Object.hasOwn(fields, "type")) {
    // A page's content is an array of blocks told apart by a `type`
    // discriminator (see `blockVariantSchema`). A field named `type` would
    // overwrite it and make the stored content ambiguous, so it is rejected
    // where the mistake is, not when the page fails to validate.
    throw new Error(
      `Block "${name}" declares a field named "type", which collides with the block's page-content discriminator`,
    );
  }
  return { kind: "block", name, label: label.trim(), fields, render };
};

export interface SlotOptions {
  label?: string;
  /**
   * A line for the editor under the field: what it changes on the live site,
   * or what leaving it empty does. Leave it out when the label says enough.
   * Never describe code or layout; one sentence, two at most. The rules and
   * examples: runbooks/INSTALLING-IN-A-SITE.md, "Writing help text".
   */
  help?: string;
}

export interface SlotDefinition {
  readonly kind: "slot";
  /** The slot name as declared in the template, e.g. `"home.hero"`. */
  readonly name: string;
  /** The block type that fills the slot. */
  readonly blockName: string;
  readonly label?: string;
  readonly help?: string;
}

/**
 * Define a slot: a named piece of content, filled by a block type, that the
 * site reads wherever it needs it (a footer, an email, an error message). It
 * belongs to no page; the name's dots are only for the site's own order.
 */
export const slot = (
  name: string,
  definition: BlockDefinitionShape,
  options: SlotOptions = {},
): SlotDefinition => {
  assertName(name, "slot", { pattern: SLOT_NAME_PATTERN });

  // A slot belongs to no page (0.16.0): a site still passing the options
  // that tied it to one is told why here, not left wondering where they went.
  for (const removed of ["page", "previewPath"] as const) {
    if (removed in options) {
      throw new Error(
        `Slot "${name}" passes \`${removed}\`, which slots no longer take: ` +
          "a slot belongs to no page, so the CMS lists it under Shared content " +
          "and it has no preview. Remove the option.",
      );
    }
  }

  return {
    kind: "slot",
    name,
    blockName: definition.name,
    ...(options.label !== undefined ? { label: options.label } : {}),
    ...(options.help !== undefined ? { help: options.help } : {}),
  };
};

/** How deep a menu goes when its declaration does not say. */
export const DEFAULT_MENU_DEPTH = 2;

/** The deepest a menu may be declared: a top level and two below it. */
export const MAX_MENU_DEPTH = 3;

/** The longest label a menu item may carry, in characters. */
export const MAX_MENU_LABEL_LENGTH = 120;

/** The longest description a menu item may carry, in characters. */
export const MAX_MENU_DESCRIPTION_LENGTH = 200;

export interface MenuOptions {
  label?: string;
  /**
   * A line for the editor under the field: what it changes on the live site,
   * or what leaving it empty does. Leave it out when the label says enough.
   * Never describe code or layout; one sentence, two at most. The rules and
   * examples: runbooks/INSTALLING-IN-A-SITE.md, "Writing help text".
   */
  help?: string;
  /** How many levels the tree may have, from 1 to 3. Defaults to 2. */
  depth?: number;
  /** The most items in the whole tree, every level counted. */
  max?: number;
  /**
   * Give every item a description: a line of words the editor writes and the
   * site draws beside the item's label, as a header dropdown does under each
   * link. Off unless set, so a menu that draws none never offers the box.
   */
  descriptions?: boolean;
}

export interface MenuDefinition {
  readonly kind: "menu";
  /** The menu name the site reads it by, e.g. `"header"`. */
  readonly name: string;
  readonly label?: string;
  readonly help?: string;
  readonly depth: number;
  readonly max?: number;
  /** Present, and `true`, only on a menu whose items carry descriptions. */
  readonly descriptions?: true;
}

/**
 * One item in a stored menu.
 *
 * An item with a `link` is a link: its `label` may be left out for a page
 * link, which then reads as the page's current title, and must be there for a
 * URL. An item without one is a label that holds children — a dropdown's
 * trigger or a footer column's heading — and its `label` is required. The
 * link's own `label` is not read: the item's is the menu's words.
 *
 * `description` is a line that goes with the label, on a menu declared with
 * `descriptions: true`; any item may carry one, and none has to.
 */
export interface MenuItem {
  label?: string;
  description?: string;
  link?: LinkValue;
  children?: MenuItem[];
}

/** The content of a menu's revision. */
export interface MenuContent {
  items: MenuItem[];
}

/**
 * Define a menu: a named tree of links editors build, which the site reads
 * with `getMenu` wherever it draws it (a header, a footer). Like a slot it
 * belongs to no page, so it has no preview.
 *
 * `depth` and `max` are checked here, where they are written: a menu the
 * editor could never fill, or one deeper than any site navigation needs, is a
 * declaration mistake rather than something to find in the editor.
 */
export const menu = (
  name: string,
  options: MenuOptions = {},
): MenuDefinition => {
  assertName(name, "menu", { pattern: SLOT_NAME_PATTERN });

  const depth = options.depth ?? DEFAULT_MENU_DEPTH;
  if (!Number.isInteger(depth) || depth < 1 || depth > MAX_MENU_DEPTH) {
    throw new Error(
      `Menu "${name}" depth must be an integer from 1 to ${MAX_MENU_DEPTH}, got ${depth}`,
    );
  }
  const max = options.max;
  if (max !== undefined && (!Number.isInteger(max) || max < 1)) {
    throw new Error(
      `Menu "${name}" max must be a positive integer, got ${max}`,
    );
  }

  return {
    kind: "menu",
    name,
    depth,
    ...(max !== undefined ? { max } : {}),
    ...(options.descriptions === true ? { descriptions: true as const } : {}),
    ...(options.label !== undefined ? { label: options.label } : {}),
    ...(options.help !== undefined ? { help: options.help } : {}),
  };
};

const menuLabel = z.string().trim().min(1).max(MAX_MENU_LABEL_LENGTH);

const menuDescription = z
  .string()
  .trim()
  .min(1)
  .max(MAX_MENU_DESCRIPTION_LENGTH);

/**
 * One item, at any depth: the shape and the label rules. How deep the tree
 * goes and how many items it holds are the menu's, so `menuContentSchema`
 * checks them over the whole tree.
 */
const menuItemSchema: z.ZodType<MenuItem> = z
  .strictObject({
    label: menuLabel.optional(),
    description: menuDescription.optional(),
    link: link().schema.optional(),
    get children() {
      return z.array(menuItemSchema).optional();
    },
  })
  .superRefine((item, ctx) => {
    if (item.label !== undefined) return;
    if (item.link === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["label"],
        message: "An item without a link needs a label",
      });
    } else if (item.link.type === "url") {
      ctx.addIssue({
        code: "custom",
        path: ["label"],
        message: "A link to a URL needs a label",
      });
    }
  });

/**
 * The Zod schema for a menu revision's content, `{ items }`, for the menu
 * `definition` declares: every item's shape, no deeper than its `depth`, and no
 * more items than its `max` across every level, and a description only where
 * the menu has `descriptions`.
 *
 * The CMS validates a save with it, built from the stored `depth`, `max_items`
 * and `descriptions`; the site's reader passes
 * `{ depth: MAX_MENU_DEPTH, descriptions: true }`, so a deploy that tightens
 * the limits does not take a published menu off the site.
 */
export const menuContentSchema = (
  definition: Pick<MenuDefinition, "depth" | "max"> & {
    descriptions?: boolean;
  },
): z.ZodType<MenuContent> =>
  z
    .strictObject({ items: z.array(menuItemSchema) })
    .superRefine((content, ctx) => {
      let count = 0;
      const walk = (
        items: readonly MenuItem[],
        level: number,
        path: (string | number)[],
      ): void => {
        for (const [index, item] of items.entries()) {
          count += 1;
          if (item.description !== undefined && !definition.descriptions) {
            ctx.addIssue({
              code: "custom",
              path: [...path, index, "description"],
              message: "This menu's items don't have descriptions",
            });
          }
          const children = item.children ?? [];
          if (children.length === 0) continue;
          const childrenPath = [...path, index, "children"];
          if (level >= definition.depth) {
            ctx.addIssue({
              code: "custom",
              path: childrenPath,
              message:
                definition.depth === 1
                  ? "This menu has one level: its items cannot hold others"
                  : `This menu goes ${definition.depth} levels deep at most`,
            });
            continue;
          }
          walk(children, level + 1, childrenPath);
        }
      };
      walk(content.items, 1, ["items"]);
      if (definition.max !== undefined && count > definition.max) {
        ctx.addIssue({
          code: "custom",
          path: ["items"],
          message: `This menu holds ${definition.max} item${definition.max === 1 ? "" : "s"} at most, counting every level`,
        });
      }
    });

export interface PageTypeOptions {
  label?: string;
  /**
   * A line for the editor under the field: what it changes on the live site,
   * or what leaving it empty does. Leave it out when the label says enough.
   * Never describe code or layout; one sentence, two at most. The rules and
   * examples: runbooks/INSTALLING-IN-A-SITE.md, "Writing help text".
   */
  help?: string;
  /** The block types a page of this type may contain. */
  allowedBlocks?: readonly BlockDefinitionShape[];
  /** The block types a page of this type must contain. */
  requiredBlocks?: readonly BlockDefinitionShape[];
  /** Per-block limits, such as `{ hero: { max: 1, position: "top" } }`. */
  limits?: Record<string, BlockLimit>;
  /**
   * Typed fields every page of this type carries beside its blocks: an
   * article's kind, date, author and summary. They draft and publish with the
   * page, and `listPages` can filter and sort on them.
   */
  fields?: BlockFields;
  /**
   * The rules for pages filed under a page of this type. A page is under
   * another when the other is its nearest ancestor by URL: `/blog/launch` is
   * under `/blog`. `allowed` lists the page types that may go there (a
   * definition, or a name for a type declared later or for this type itself);
   * left out, any type may. `order` is how the CMS lists them and how
   * `listPages({ under })` returns them; it defaults to `"manual"`, the order
   * editors set with Move up and Move down.
   */
  children?: PageChildrenOptions;
}

export interface PageChildrenOptions {
  allowed?: readonly (PageTypeDefinition | string)[];
  order?: ChildOrder;
}

export interface PageTypeDefinition {
  readonly kind: "pageType";
  readonly name: string;
  readonly label?: string;
  readonly help?: string;
  readonly allowedBlocks: readonly BlockDefinitionShape[];
  readonly requiredBlocks: readonly BlockDefinitionShape[];
  readonly limits: Record<string, BlockLimit>;
  /** The page type's own fields; absent or empty when it declares none. */
  readonly fields?: BlockFields;
  /** The rules for the pages under it; absent when it declares none. */
  readonly children?: {
    readonly allowed: readonly string[];
    readonly order: ChildOrder;
  };
}

/**
 * Define a page type.
 *
 * Required blocks and limit keys must name an allowed block. This is a config
 * mistake that would otherwise surface as an editor staring at a form the page
 * type says can't be built, so it throws here, at the declaration.
 */
export const pageType = (
  name: string,
  options: PageTypeOptions = {},
): PageTypeDefinition => {
  assertName(name, "page type");
  const allowedBlocks = options.allowedBlocks ?? [];
  const requiredBlocks = options.requiredBlocks ?? [];
  const limits = options.limits ?? {};
  const allowedNames = new Set(
    allowedBlocks.map((definition) => definition.name),
  );

  for (const definition of requiredBlocks) {
    if (!allowedNames.has(definition.name)) {
      throw new Error(
        `Page type "${name}" requires block "${definition.name}", which is not in allowedBlocks`,
      );
    }
  }
  for (const [blockName, limit] of Object.entries(limits)) {
    if (!allowedNames.has(blockName)) {
      throw new Error(
        `Page type "${name}" sets limits for "${blockName}", which is not in allowedBlocks`,
      );
    }
    const label = `Page type "${name}" limit for "${blockName}"`;
    if (limit.min !== undefined)
      assertNonNegativeInteger(limit.min, `${label} min`);
    if (limit.max !== undefined)
      assertNonNegativeInteger(limit.max, `${label} max`);
    assertMinMax(limit.min, limit.max, label);
  }

  const fields = options.fields ?? {};
  for (const fieldName of Object.keys(fields)) {
    assertName(fieldName, "field", { context: `in page type "${name}"` });
  }

  const children = options.children;
  if (
    children?.order !== undefined &&
    !(CHILD_ORDERS as readonly string[]).includes(children.order)
  ) {
    throw new Error(
      `Page type "${name}" has an unknown children order ${JSON.stringify(children.order)}: use one of ${CHILD_ORDERS.join(", ")}`,
    );
  }
  const allowedChildren = (children?.allowed ?? []).map((entry) =>
    typeof entry === "string" ? entry : entry.name,
  );
  for (const childName of allowedChildren) {
    assertName(childName, "page type", {
      context: `in the children of page type "${name}"`,
    });
  }

  return {
    kind: "pageType",
    name,
    allowedBlocks,
    requiredBlocks,
    limits,
    fields,
    ...(children !== undefined
      ? {
          children: {
            allowed: [...new Set(allowedChildren)],
            order: children.order ?? "manual",
          },
        }
      : {}),
    ...(options.label !== undefined ? { label: options.label } : {}),
    ...(options.help !== undefined ? { help: options.help } : {}),
  };
};

export interface SectionOptions {
  /**
   * The human name the CMS shows for this section ("Case studies"). Optional:
   * the CMS falls back to the humanised name.
   */
  label?: string;
  /**
   * The site paths whose pages belong to this section. Required and non-empty.
   *
   * A pattern is a site path: `*` matches within one segment, `**` matches any
   * number of segments, and everything else is literal. So `"/case-study-*"`
   * covers `/case-study-one` but not `/case-study/one`, and `"/journal/**"`
   * covers every page under `/journal`.
   */
  paths: readonly string[];
}

export interface SectionDefinition {
  readonly kind: "section";
  readonly name: string;
  readonly label?: string;
  readonly paths: readonly string[];
}

/**
 * Define a section: a heading the Pages list groups pages under, chosen by URL
 * pattern.
 *
 * The patterns are matched against a page's URL in the order the sections are
 * declared, so a page belongs to the first section that matches it. A page that
 * matches none falls back to its page type's heading.
 */
export const section = (
  name: string,
  options: SectionOptions,
): SectionDefinition => {
  assertName(name, "section");

  const paths = options?.paths;
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error(
      `Section "${name}" must declare a non-empty array of paths`,
    );
  }
  const label = options.label;
  if (
    label !== undefined &&
    (typeof label !== "string" || label.trim() === "")
  ) {
    throw new Error(`Section "${name}" must have a non-empty label`);
  }

  for (const path of paths) {
    // The CMS matches these against page URLs, which are site paths, so a
    // pattern that could not be one — a bare host, `//host`, or a backslash the
    // browser reads as one — is refused where it is written.
    if (typeof path !== "string" || sameOriginPathPattern(path) === null) {
      throw new Error(
        `Section "${name}" has an invalid path pattern ${JSON.stringify(path)}: ` +
          'it must be a same-origin path starting with "/" (without "//" or ' +
          "a backslash)",
      );
    }
  }

  return {
    kind: "section",
    name,
    paths,
    ...(label !== undefined ? { label } : {}),
  };
};

export interface SidebarLinkOptions {
  /** The words in the sidebar ("Editors"). Required, 40 characters at most. */
  label: string;
  /**
   * A path on the site, starting with `/` ("/admin/editors"). The CMS opens it
   * on `SITE_APP_URL` in a new tab, so it is never a full URL.
   */
  href: string;
  /** One of `SIDEBAR_LINK_ICONS`. Defaults to `"link"`. */
  icon?: SidebarLinkIcon;
}

export interface SidebarLinkDefinition {
  readonly kind: "sidebarLink";
  readonly label: string;
  readonly href: string;
  readonly icon: SidebarLinkIcon;
}

/**
 * Define a link in the CMS sidebar's Site group, under View site: a screen of
 * the site's own an editor needs beside the CMS, such as its user admin.
 *
 * The CMS resolves `href` against the site's address, so a link can only lead
 * to the site the CMS edits; a full URL, `//host` or a backslash is refused
 * here, where it is written.
 */
export const sidebarLink = (
  options: SidebarLinkOptions,
): SidebarLinkDefinition => {
  const label =
    typeof options?.label === "string" ? options.label.trim() : undefined;
  if (!label) {
    throw new Error("A sidebar link must have a non-empty label");
  }
  if (label.length > MAX_SIDEBAR_LINK_LABEL_LENGTH) {
    throw new Error(
      `Sidebar link "${label}" has a label longer than ${MAX_SIDEBAR_LINK_LABEL_LENGTH} characters`,
    );
  }

  const href = options.href;
  if (
    typeof href !== "string" ||
    sameOriginPath(href) === null ||
    /\s/.test(href)
  ) {
    throw new Error(
      `Sidebar link "${label}" has an invalid href ${JSON.stringify(href)}: ` +
        'it must be a path on the site starting with "/" (not a full URL, ' +
        '"//" or a backslash), such as "/admin/editors"',
    );
  }

  const icon = options.icon ?? DEFAULT_SIDEBAR_LINK_ICON;
  if (!(SIDEBAR_LINK_ICONS as readonly string[]).includes(icon)) {
    throw new Error(
      `Sidebar link "${label}" names an unknown icon ${JSON.stringify(icon)}: ` +
        `use one of ${SIDEBAR_LINK_ICONS.join(", ")}`,
    );
  }

  return { kind: "sidebarLink", label, href, icon };
};

/** How a collection is ordered by default, as declared. */
export type CollectionOrderOption =
  | "manual"
  | { field: string; direction?: "asc" | "desc" };

export interface CollectionOptions<F extends BlockFields> {
  /** The human name the CMS shows ("FAQs"). Defaults to the humanised name. */
  label?: string;
  /**
   * A line for the editor under the field: what it changes on the live site,
   * or what leaving it empty does. Leave it out when the label says enough.
   * Never describe code or layout; one sentence, two at most. The rules and
   * examples: runbooks/INSTALLING-IN-A-SITE.md, "Writing help text".
   */
  help?: string;
  /** The record's fields, declared with the same vocabulary as a block's. */
  fields: F;
  /**
   * The text field that names a record in the CMS: its list, its search and
   * every ref picker. Defaults to the first `text()` field.
   */
  title?: keyof F & string;
  /**
   * The default order: `"manual"` (editors drag records into order, the
   * default) or a field to sort by, such as `{ field: "start" }` for events.
   */
  order?: CollectionOrderOption;
}

export interface CollectionDefinition<F extends BlockFields = BlockFields> {
  readonly kind: "collection";
  readonly name: string;
  readonly label: string;
  readonly help?: string;
  readonly fields: F;
  readonly titleField: string;
  readonly order: CollectionOrder;
}

/** The kinds a collection can sort by: values with a natural order. */
const SORTABLE_KINDS = new Set(["text", "date", "number", "boolean", "select"]);

const humaniseName = (name: string): string => {
  const words = name.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * Define a collection: records many pages share, each with a stable id, edited
 * on its own screen with draft, preview and publish per record.
 *
 * ```ts
 * export const faqs = collection("faqs", {
 *   label: "FAQs",
 *   fields: {
 *     question: text({ max: 200 }),
 *     answer: richText(),
 *     category: ref("faq-categories"),
 *   },
 * });
 * ```
 *
 * A block points at records with `ref("faqs")`; the site reads them with
 * `listRecords`, `getRecord` and `getRecords`.
 */
export const collection = <F extends BlockFields>(
  name: string,
  options: CollectionOptions<F>,
): CollectionDefinition<F> => {
  assertName(name, "collection");
  // 0.9.0 removed record preview. A site upgrading with the option still set
  // would otherwise lose it without a word, so it fails where it is written.
  if (options && "previewPath" in options) {
    throw new Error(
      `Collection "${name}" has a previewPath, but collections no longer ` +
        "preview: a record is data many pages render, so it names no page. " +
        "Remove the option.",
    );
  }
  const fields = options?.fields;
  if (typeof fields !== "object" || fields === null) {
    throw new Error(`Collection "${name}" must declare its fields`);
  }
  const entries = Object.entries(fields);
  if (entries.length === 0) {
    throw new Error(`Collection "${name}" needs at least one field`);
  }
  for (const [fieldName] of entries) {
    assertName(fieldName, "field", { context: `in collection "${name}"` });
  }

  const label = options.label ?? humaniseName(name);
  if (typeof label !== "string" || label.trim() === "") {
    throw new Error(`Collection "${name}" must have a non-empty label`);
  }

  const titleField =
    options.title ?? entries.find(([, field]) => field.kind === "text")?.[0];
  if (titleField === undefined) {
    throw new Error(
      `Collection "${name}" has no text field to name its records; add one or set title`,
    );
  }
  const title = fields[titleField];
  if (title === undefined || title.kind !== "text") {
    throw new Error(
      `Collection "${name}" title "${titleField}" must name one of its text() fields`,
    );
  }

  const declared = options.order ?? "manual";
  let order: CollectionOrder;
  if (declared === "manual") {
    order = { field: null, direction: "asc" };
  } else {
    const field = fields[declared.field];
    if (field === undefined) {
      throw new Error(
        `Collection "${name}" orders by "${declared.field}", which is not one of its fields`,
      );
    }
    if (!SORTABLE_KINDS.has(field.kind) || field.metadata("x").many) {
      throw new Error(
        `Collection "${name}" cannot order by "${declared.field}": a ${field.kind} field has no single value to sort`,
      );
    }
    const direction = declared.direction ?? "asc";
    if (direction !== "asc" && direction !== "desc") {
      throw new Error(
        `Collection "${name}" order direction must be "asc" or "desc"`,
      );
    }
    order = { field: declared.field, direction };
  }

  return {
    kind: "collection",
    name,
    label: label.trim(),
    fields,
    titleField,
    order,
    ...(options.help !== undefined ? { help: options.help } : {}),
  };
};

/** The Zod shape of a block's fields, keyed by field name. */
const fieldShape = (fields: BlockFields): Record<string, z.ZodType> =>
  Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [name, field.schema]),
  );

/**
 * The same shape, with each composite field's read variant where it has one.
 *
 * Stripping an unknown key at the top level is not enough once a field can
 * nest: a `group` whose child was dropped by a deploy still carries that key
 * inside its own object, which the top-level strip never sees.
 */
const readFieldShape = (fields: BlockFields): Record<string, z.ZodType> =>
  Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [name, readSchemaOf(field)]),
  );

/** The Zod schema for a block's stored content: just its fields. */
export const blockContentSchema = (
  definition: BlockDefinitionShape,
): z.ZodType => z.strictObject(fieldShape(definition.fields));

/**
 * The same schema for a read: unknown keys are stripped rather than refused.
 *
 * `blockContentSchema` is strict because the publish step turns it into the
 * stored JSON Schema, where `additionalProperties: false` is the contract the
 * CMS validates against. On the read side that strictness is wrong: Q4 says a
 * field a deploy has dropped stays in the stored content and must not break a
 * read, so the site's own check strips the removed key instead of rejecting the
 * whole block. A field whose type changed still fails, which is the mismatch
 * this check exists to catch.
 */
export const blockContentReadSchema = (
  definition: BlockDefinitionShape,
): z.ZodType => z.object(readFieldShape(definition.fields));

/**
 * A block as it appears inside a page's content array: its fields plus a `type`
 * discriminator, so several block types can share one array and be told apart.
 *
 * Returned as the concrete object rather than a widened `z.ZodType` so
 * `discriminatedUnion` can see the `type` literal it keys on.
 */
const blockVariantSchema = (definition: BlockDefinitionShape) =>
  z.strictObject({
    type: z.literal(definition.name),
    ...fieldShape(definition.fields),
  });

/** The Zod schema for a page's content: an array of the allowed blocks. */
export const pageTypeContentSchema = (
  definition: PageTypeDefinition,
): z.ZodType => {
  const variants = definition.allowedBlocks.map(blockVariantSchema);
  if (variants.length === 0) return z.array(z.never());
  if (variants.length === 1) return z.array(variants[0]);

  // A page's blocks are told apart by their `type` literal, which is exactly
  // what `discriminatedUnion` keys on: it fails fast with "invalid
  // discriminator" rather than walking every branch. Its stored JSON Schema is
  // equivalent to the `anyOf` a plain union emitted — only one branch can match
  // a distinct literal, so `oneOf` and `anyOf` accept the same documents.
  const [first, ...rest] = variants;
  return z.array(z.discriminatedUnion("type", [first, ...rest]));
};

/** Flatten a block type to the document stored in `cms_block_types`. */
export const blockStoredSchema = (
  definition: BlockDefinitionShape,
): StoredSchema => {
  const jsonSchema = z.toJSONSchema(blockContentSchema(definition)) as Record<
    string,
    unknown
  >;
  const fields = Object.entries(definition.fields).map(([name, field]) =>
    field.metadata(name),
  );

  return {
    format: STORED_SCHEMA_FORMAT,
    version: STORED_SCHEMA_FORMAT_VERSION,
    name: definition.name,
    label: definition.label,
    jsonSchema,
    fields,
    // The label is part of the hash: renaming a block changes what the CMS
    // shows, so a deploy that only renames it must still re-publish the row.
    schemaHash: hashJson({ jsonSchema, fields, label: definition.label }),
  };
};

/** The Zod schema for one record's stored content: just its fields. */
export const collectionContentSchema = (
  definition: Pick<CollectionDefinition, "fields">,
): z.ZodType => z.strictObject(fieldShape(definition.fields));

/** The same schema for a read: unknown keys are stripped (Q4). */
export const collectionContentReadSchema = (
  definition: Pick<CollectionDefinition, "fields">,
): z.ZodType => z.object(readFieldShape(definition.fields));

/** Flatten a collection to the document stored in `cms_collections`. */
export const collectionStoredSchema = (
  definition: CollectionDefinition,
): StoredCollection => {
  const jsonSchema = z.toJSONSchema(
    collectionContentSchema(definition),
  ) as Record<string, unknown>;
  const fields = Object.entries(definition.fields).map(([name, field]) =>
    field.metadata(name),
  );
  const { label, titleField, order, help } = definition;

  return {
    format: STORED_SCHEMA_FORMAT,
    version: STORED_SCHEMA_FORMAT_VERSION,
    name: definition.name,
    label,
    titleField,
    order,
    jsonSchema,
    fields,
    schemaHash: hashJson({
      jsonSchema,
      fields,
      label,
      help,
      titleField,
      order,
    }),
    ...(help !== undefined ? { help } : {}),
  };
};

/** The Zod schema for a page's own `fields` object. */
export const pageFieldsSchema = (
  definition: Pick<PageTypeDefinition, "fields">,
): z.ZodType => z.strictObject(fieldShape(definition.fields ?? {}));

/** The same schema for a read: unknown keys are stripped (Q4). */
export const pageFieldsReadSchema = (
  definition: Pick<PageTypeDefinition, "fields">,
): z.ZodType => z.object(readFieldShape(definition.fields ?? {}));

/** Flatten a page type to the document stored in `cms_page_types`. */
export const pageTypeStoredSchema = (
  definition: PageTypeDefinition,
): StoredPageType => {
  const jsonSchema = z.toJSONSchema(
    pageTypeContentSchema(definition),
  ) as Record<string, unknown>;
  const allowedBlocks = definition.allowedBlocks.map(({ name }) => name);
  const requiredBlocks = definition.requiredBlocks.map(({ name }) => name);
  const { limits } = definition;
  const declaredFields = Object.entries(definition.fields ?? {});
  // Only a page type that declares fields carries them, so the hash of one
  // that doesn't — every page type before contract 0.14 — is unchanged and an
  // upgrade does not republish it for nothing.
  const typed =
    declaredFields.length > 0
      ? {
          fields: declaredFields.map(([name, field]) => field.metadata(name)),
          fieldsJsonSchema: z.toJSONSchema(
            pageFieldsSchema(definition),
          ) as Record<string, unknown>,
        }
      : {};

  return {
    format: STORED_SCHEMA_FORMAT,
    version: STORED_SCHEMA_FORMAT_VERSION,
    name: definition.name,
    allowedBlocks,
    requiredBlocks,
    limits,
    jsonSchema,
    schemaHash: hashJson({
      jsonSchema,
      allowedBlocks,
      requiredBlocks,
      limits,
      label: definition.label,
      help: definition.help,
      ...typed,
      // Only a page type that declares children carries them, for the same
      // reason as `typed`: an upgrade must not republish every page type.
      ...(definition.children ? { children: definition.children } : {}),
    }),
    ...typed,
    ...(definition.children
      ? {
          children: {
            allowed: [...definition.children.allowed],
            order: definition.children.order,
          },
        }
      : {}),
    ...(definition.label !== undefined ? { label: definition.label } : {}),
    ...(definition.help !== undefined ? { help: definition.help } : {}),
  };
};
