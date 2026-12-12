/**
 * Which of the CMS's content screens the site's published schema gives
 * anything to do.
 *
 * The sidebar lists a screen only when the definitions a site published on
 * deploy declare something it serves: a Tags item on a site with no `tag()`
 * field leads to a screen that can only say a developer must add one. It is
 * decided by what is declared, never by what content exists — a site with a
 * `tag()` field and no tags yet still needs Tags, because that is where the
 * first tag is made. A hidden screen still answers at its address.
 *
 * The nav renders on every signed-in page, so the answer is cached against
 * `cms_meta.content_version`: a site's publish bumps it whenever a definition
 * changes (as `cms:pull` does), so a request costs one primary-key read, and
 * the definitions are only walked again after something was published.
 */
import type {
  FieldKind,
  FieldMetadata,
} from "@alexpricedev/billet-cms/contract";
import { db } from "../database";
import { log } from "../logger";
import { readContentVersion } from "./publishing";

/** One flag per sidebar item the schema decides; true means show it. */
export interface DeclaredScreens {
  pages: boolean;
  slots: boolean;
  menus: boolean;
  collections: boolean;
  tags: boolean;
  media: boolean;
  files: boolean;
}

/**
 * Every screen shown: the answer before a site's first publish, and whenever
 * the schema can't be read. A sidebar of Export alone would leave a new
 * install with nowhere to go, and a failed read must not cost a menu.
 */
export const ALL_SCREENS: DeclaredScreens = {
  pages: true,
  slots: true,
  menus: true,
  collections: true,
  tags: true,
  media: true,
  files: true,
};

type Source = "block" | "pageType" | "collection" | "slot" | "menu";

interface DefinitionRow {
  source: Source;
  fields: FieldMetadata[];
}

// Every kind in a metadata tree, following a list's `of` and a group's
// `fields` the way the image guidance and ref walks do.
const collectKinds = (fields: FieldMetadata[], into: Set<FieldKind>): void => {
  for (const field of fields) {
    into.add(field.kind);
    if (field.of) collectKinds([field.of], into);
    if (field.fields) collectKinds(field.fields, into);
  }
};

/**
 * Decide the screens from the live definitions. Pure, so every rule can be
 * pinned without a database.
 */
export const screensFor = (rows: readonly DefinitionRow[]): DeclaredScreens => {
  const sources = new Set(rows.map((row) => row.source));
  const kinds = new Set<FieldKind>();
  for (const row of rows) collectKinds(row.fields, kinds);

  const pages = sources.has("pageType");
  const menus = sources.has("menu");
  const screens: DeclaredScreens = {
    pages,
    slots: sources.has("slot"),
    menus,
    collections: sources.has("collection"),
    tags: kinds.has("tag"),
    // Every page has a social image, so a site with pages always needs Media.
    media: pages || kinds.has("image"),
    // A link field, a rich text link and a menu item can each name a file.
    files: menus || kinds.has("link") || kinds.has("richText"),
  };
  return Object.values(screens).some(Boolean) ? screens : ALL_SCREENS;
};

const readDefinitions = async (): Promise<DefinitionRow[]> =>
  (await db`
    SELECT 'block' AS source, fields
    FROM cms_block_types WHERE removed_at IS NULL
    UNION ALL
    SELECT 'pageType', COALESCE(fields, '[]'::jsonb)
    FROM cms_page_types WHERE removed_at IS NULL
    UNION ALL
    SELECT 'collection', fields
    FROM cms_collections WHERE removed_at IS NULL
    UNION ALL
    SELECT 'slot', '[]'::jsonb FROM cms_slots WHERE removed_at IS NULL
    UNION ALL
    SELECT 'menu', '[]'::jsonb FROM cms_menus WHERE removed_at IS NULL
  `) as DefinitionRow[];

let cached: { version: number; screens: DeclaredScreens } | null = null;

/** The screens the published schema declares, for the sidebar. */
export const declaredScreens = async (): Promise<DeclaredScreens> => {
  try {
    // The version is read first: a publish landing while the definitions are
    // read leaves an older version cached, and the next request reads again.
    const version = await readContentVersion(db);
    if (cached?.version === version) return cached.screens;
    const screens = screensFor(await readDefinitions());
    cached = { version, screens };
    return screens;
  } catch (error) {
    log.warn(
      "screens",
      `Could not read the published schema, showing every screen: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return ALL_SCREENS;
  }
};
