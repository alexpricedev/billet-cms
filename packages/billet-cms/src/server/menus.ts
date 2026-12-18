/**
 * Reading a published menu, for the site.
 *
 * A menu is stored as the tree an editor built: items that link to a CMS page
 * or a CMS file by id, items that link to a URL, and label-only items that
 * hold children (a
 * dropdown's trigger, a footer column's heading). The site wants something it
 * can draw without knowing any of that, so `getMenu` hands back `MenuEntry`s:
 * an href (or `null` for a label-only heading), the words, whether to open a
 * new tab, the description an editor gave it (or `null`), and the children.
 *
 * Resolving a page link follows the page reader's rule: only a published page
 * has an address on the site, so a link to an unpublished or deleted page
 * drops, and its children go with it. A page link with no label of its own
 * reads as the page's title. A file link reads as the file's current URL, and
 * as its display name when it has no label; a deleted file drops like a
 * deleted page. A heading left with nothing under it is skipped.
 *
 * Reads are cached and re-checked against `cms_meta.content_version` like
 * every other reader (`./cache.ts`), and a page's URL or title change bumps that
 * version, so a cached menu never outlives the address it resolved. A menu has
 * no preview — it shows on every page, so no one page is the place for its
 * draft — and a read is always the published revision. A row that no longer
 * validates logs a line and reads as an empty menu, never a 500.
 */
import type { SQL } from "bun";
import { TABLES } from "../contract";
import {
  MAX_MENU_DEPTH,
  type MenuContent,
  type MenuItem,
  menuContentSchema,
} from "../fields/definition";
import { ContentCache, type ReaderCacheOptions } from "./cache";
import type { CmsFilesReader } from "./files";
import type { SkipLogger } from "./log";

/** One item of a menu as the site draws it. */
export interface MenuEntry {
  /** Where the item goes, or `null` for a label-only heading. */
  href: string | null;
  label: string;
  /**
   * The line that goes with the label, or `null`. Only a menu declared with
   * `descriptions: true` has any.
   */
  description: string | null;
  newTab: boolean;
  children: MenuEntry[];
}

interface MenuRow {
  name: string;
  removed_at: Date | null;
  published_revision_id: string | null;
  revision_found: string | null;
  content: unknown;
}

interface LinkTarget {
  url: string;
  title: string;
}

/**
 * The read check. The structure and the labels are what the resolver relies
 * on; the declared `depth` and `max` are the editor's limits, checked on save,
 * so a deploy that tightens them leaves the published menu on the site until
 * an editor next saves it.
 */
const readSchema = menuContentSchema({
  depth: MAX_MENU_DEPTH,
  descriptions: true,
});

/** Every page id the tree links to, once each. */
const linkedPageIds = (
  items: readonly MenuItem[],
  into = new Set<string>(),
) => {
  for (const item of items) {
    if (item.link?.type === "page") into.add(item.link.pageId);
    linkedPageIds(item.children ?? [], into);
  }
  return into;
};

/** Every file id the tree links to, once each. */
const linkedFileIds = (
  items: readonly MenuItem[],
  into = new Set<string>(),
) => {
  for (const item of items) {
    if (item.link?.type === "file") into.add(item.link.fileId);
    linkedFileIds(item.children ?? [], into);
  }
  return into;
};

/** Turn the stored tree into entries, dropping what no longer resolves. */
const resolveItems = (
  items: readonly MenuItem[],
  pages: ReadonlyMap<string, LinkTarget>,
  files: ReadonlyMap<string, LinkTarget>,
): MenuEntry[] => {
  const entries: MenuEntry[] = [];
  for (const item of items) {
    const children = resolveItems(item.children ?? [], pages, files);
    const link = item.link;
    const description = item.description ?? null;
    if (link === undefined) {
      // A heading is only worth drawing over something.
      if (children.length === 0 || item.label === undefined) continue;
      entries.push({
        href: null,
        label: item.label,
        description,
        newTab: false,
        children,
      });
      continue;
    }
    if (link.type === "url") {
      entries.push({
        href: link.url,
        // The schema requires a URL link's label; the fallback is for the type.
        label: item.label ?? link.url,
        description,
        newTab: link.newTab === true,
        children,
      });
      continue;
    }
    const target =
      link.type === "page" ? pages.get(link.pageId) : files.get(link.fileId);
    if (target === undefined) continue;
    entries.push({
      href: target.url,
      label: item.label ?? target.title,
      description,
      newTab: link.newTab === true,
      children,
    });
  }
  return entries;
};

export interface MenuReader {
  getMenu(name: string): Promise<MenuEntry[]>;
  invalidate(): void;
}

/**
 * Build the menu half of a content reader. `createContentReader` wires it in
 * beside the slots, with the same cache options, so both share one poll.
 */
export const createMenuReader = (options: {
  sql: SQL;
  onSkip: SkipLogger;
  cache: ReaderCacheOptions;
  files: CmsFilesReader;
}): MenuReader => {
  const { sql, onSkip } = options;

  /**
   * The menu row and its published revision in one query, then the published
   * pages its links name in a second, only when it links to any.
   */
  const loadMenu = async (name: string): Promise<MenuEntry[]> => {
    const rows = (await sql.unsafe(
      `SELECT m.name, m.removed_at, m.published_revision_id,
              r.id AS revision_found, r.content
       FROM ${TABLES.menus} m
       LEFT JOIN ${TABLES.revisions} r ON r.id = m.published_revision_id
       WHERE m.name = $1`,
      [name],
    )) as MenuRow[];
    const menu = rows[0];
    if (!menu) return [];
    if (menu.removed_at !== null) {
      onSkip(`menu "${name}" is no longer declared in the site's config`);
      return [];
    }
    // Never published: nothing to draw, and nothing wrong.
    if (!menu.published_revision_id) return [];
    if (!menu.revision_found) {
      onSkip(`menu "${name}" points at a revision that no longer exists`);
      return [];
    }

    const parsed = readSchema.safeParse(menu.content);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map(
          (issue) => `${issue.path.join(".") || "(content)"}: ${issue.message}`,
        )
        .join("; ");
      onSkip(`menu "${name}" content no longer validates — ${detail}`);
      return [];
    }
    const content: MenuContent = parsed.data;

    const ids = [...linkedPageIds(content.items)];
    const pages = new Map<string, LinkTarget>();
    if (ids.length > 0) {
      // One placeholder per id: a bound array would not arrive as a list.
      const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");
      const linked = (await sql.unsafe(
        `SELECT id, url, title FROM ${TABLES.pages}
         WHERE published_revision_id IS NOT NULL AND id IN (${placeholders})`,
        ids,
      )) as { id: string; url: string; title: string }[];
      for (const page of linked) {
        pages.set(page.id, { url: page.url, title: page.title });
      }
    }
    const files = new Map<string, LinkTarget>();
    for (const id of linkedFileIds(content.items)) {
      const file = await options.files.getFile(id);
      if (file) files.set(id, { url: file.url, title: file.name });
    }
    return resolveItems(content.items, pages, files);
  };

  const cache = new ContentCache<MenuEntry[]>({
    ...options.cache,
    load: loadMenu,
  });

  return {
    async getMenu(name: string): Promise<MenuEntry[]> {
      try {
        return await cache.get(name);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        onSkip(`could not read menu "${name}": ${message}`);
        return [];
      }
    },
    invalidate(): void {
      cache.invalidate();
    },
  };
};
