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
 *
 * The links a site adds to the sidebar's Site group (`sidebarLinks`, stored in
 * `cms_sidebar_links`) are published the same way, so they are read and cached
 * beside the screens, against the same version.
 */
import {
  type FieldKind,
  type FieldMetadata,
  SIDEBAR_LINK_ICONS,
  type StoredSidebarLink,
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
  videos: boolean;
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
  // Off until a field asks for it, unlike the rest: a site that never turned
  // uploads on should see nothing about them, whatever state its schema is in.
  videos: false,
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

/** Whether any of these fields, at any depth, takes an uploaded video. */
export const takesVideoUploads = (fields: readonly FieldMetadata[]): boolean =>
  fields.some(
    (field) =>
      (field.kind === "video" && field.upload === true) ||
      takesVideoUploads(field.of ? [field.of] : (field.fields ?? [])),
  );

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
    videos: rows.some((row) => takesVideoUploads(row.fields)),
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

// The publish step checked these, but a row is read as data from a shared
// database, so one naming an icon this CMS cannot draw is dropped rather than
// trusted. The href is checked where it is resolved (`nav.tsx`).
const readSidebarLinks = async (): Promise<StoredSidebarLink[]> =>
  (
    (await db`
      SELECT label, href, icon FROM cms_sidebar_links ORDER BY position
    `) as StoredSidebarLink[]
  ).filter((link) =>
    (SIDEBAR_LINK_ICONS as readonly string[]).includes(link.icon),
  );

/** What the sidebar shows that the site's publish decides. */
export interface DeclaredSidebar {
  screens: DeclaredScreens;
  /** The site's own links, in declaration order; empty when it declares none. */
  links: StoredSidebarLink[];
}

let cached: { version: number; sidebar: DeclaredSidebar } | null = null;

/** The screens and links the published definitions declare, for the sidebar. */
export const declaredSidebar = async (): Promise<DeclaredSidebar> => {
  try {
    // The version is read first: a publish landing while the definitions are
    // read leaves an older version cached, and the next request reads again.
    const version = await readContentVersion(db);
    if (cached?.version === version) return cached.sidebar;
    const [definitions, links] = await Promise.all([
      readDefinitions(),
      readSidebarLinks(),
    ]);
    const sidebar = { screens: screensFor(definitions), links };
    cached = { version, sidebar };
    return sidebar;
  } catch (error) {
    log.warn(
      "screens",
      `Could not read the published schema, showing every screen: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { screens: ALL_SCREENS, links: [] };
  }
};

/** The screens the published schema declares, for the sidebar. */
export const declaredScreens = async (): Promise<DeclaredScreens> =>
  (await declaredSidebar()).screens;
