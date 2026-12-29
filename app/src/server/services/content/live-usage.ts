/**
 * What on the live site depends on a record or a page: where a record is used,
 * what links to a page, and so what an unpublish would change.
 *
 * Like a file's usage there is no index to keep in step. The published content
 * is read whole and walked, because two of the questions can't be asked of one
 * row: a page can show a record through another record, and a typed link names a
 * page by its address rather than its id.
 *
 * Only what is stored can be found. A template that lists a whole collection,
 * or links to a page from the site's own code, leaves nothing in the content,
 * so callers must say the list may not be complete.
 */
import type { MenuItem } from "@alexpricedev/billet-cms/fields";
import { db } from "../database";
import { siteOrigin } from "../sign-in";
import { menuItemsOf } from "./menus";
import { listPageRedirects, type PageRecord } from "./pages";

export interface LiveUse {
  kind: "page" | "slot" | "record" | "menu";
  id: string;
  /** A page's title, a slot's or menu's label (or name), a record's title. */
  label: string;
  /** A page's URL, a slot's or menu's name, or a record's collection. */
  detail: string;
}

interface LiveTarget extends LiveUse {
  content: Record<string, unknown>;
}

/** Everything the site can show now, with its published content. */
const readLiveContent = async (): Promise<LiveTarget[]> =>
  (await db`
    SELECT t.kind, t.id, t.label, t.detail, r.content
    FROM (
      SELECT 'page' AS kind, id, title AS label, url AS detail,
             published_revision_id
      FROM cms_pages
      UNION ALL
      SELECT 'slot', id, COALESCE(label, name), name, published_revision_id
      FROM cms_slots WHERE removed_at IS NULL
      UNION ALL
      SELECT 'menu', id, COALESCE(label, name), name, published_revision_id
      FROM cms_menus WHERE removed_at IS NULL
      UNION ALL
      SELECT 'record', rec.id, rec.title, rec.collection,
             rec.published_revision_id
      FROM cms_records rec
      JOIN cms_collections c ON c.name = rec.collection AND c.removed_at IS NULL
    ) t
    JOIN cms_revisions r ON r.id = t.published_revision_id
    ORDER BY t.kind, lower(t.label), t.id
  `) as LiveTarget[];

const toUse = ({ kind, id, label, detail }: LiveTarget): LiveUse => ({
  kind,
  id,
  label,
  detail,
});

/** Whether any string or object inside `value` passes `matches`. */
const someValue = (
  value: unknown,
  matches: (value: string | Record<string, unknown>) => boolean,
): boolean => {
  if (typeof value === "string") return matches(value);
  if (Array.isArray(value)) {
    return value.some((entry) => someValue(entry, matches));
  }
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    matches(record) ||
    Object.values(record).some((entry) => someValue(entry, matches))
  );
};

export interface RecordUse extends LiveUse {
  /** The record it reaches this one through, or `null` when it names it. */
  through: string | null;
}

/**
 * The live pages, slots and records that show a record, directly or through
 * another record.
 *
 * A ref stores a record's id, which is a UUID, so finding the id anywhere in
 * the content finds the ref whatever field, list or group holds it.
 */
export const getRecordUsage = async (
  recordId: string,
): Promise<RecordUse[]> => {
  const live = await readLiveContent();
  const found = new Map<string, RecordUse>();
  let reached = [{ id: recordId, through: null as string | null }];

  while (reached.length > 0) {
    const next: typeof reached = [];
    for (const { id, through } of reached) {
      for (const target of live) {
        if (target.id === recordId || found.has(target.id)) continue;
        if (!someValue(target.content, (value) => value === id)) continue;
        found.set(target.id, { ...toUse(target), through });
        if (target.kind === "record") {
          next.push({ id: target.id, through: target.label });
        }
      }
    }
    reached = next;
  }
  return [...found.values()];
};

/**
 * The path a typed link leads to on this site, or `null` when it leads
 * elsewhere or isn't a link.
 */
const linkedPath = (value: string, origin: string | null): string | null => {
  const isPath = value.startsWith("/") && !value.startsWith("//");
  if (!isPath && !(origin && /^https?:\/\//i.test(value))) return null;
  try {
    const url = new URL(value, origin ?? "http://site.invalid");
    if (!isPath && url.origin !== origin) return null;
    return url.pathname.replace(/\/+$/, "") || "/";
  } catch {
    return null;
  }
};

const isPageLink = (value: unknown, pageId: string): boolean =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "page" &&
  "pageId" in value &&
  value.pageId === pageId;

const countItems = (items: readonly MenuItem[]): number =>
  items.reduce((total, item) => total + 1 + countItems(item.children ?? []), 0);

/**
 * How many items leave a menu when the page does: each link to it, all under
 * it, and any heading left with nothing beneath, which the site doesn't draw.
 */
const droppedItems = (items: readonly MenuItem[], pageId: string): number =>
  items.reduce((total, item) => {
    if (isPageLink(item.link, pageId)) return total + countItems([item]);
    const children = item.children ?? [];
    const dropped = droppedItems(children, pageId);
    const emptied =
      item.link === undefined &&
      dropped > 0 &&
      dropped === countItems(children);
    return total + dropped + (emptied ? 1 : 0);
  }, 0);

export interface PageLinkUse extends LiveUse {
  /**
   * A link typed as an address, rather than chosen as a page. The site drops a
   * page link to an unpublished page, but a typed one stays and leads to a 404.
   */
  typedLink: boolean;
  /** Menus only: how many items disappear, counting those under the link. */
  itemsDropped?: number;
}

export interface LivePageUsage {
  /** Old addresses that redirect to the page, which stop working with it. */
  redirects: string[];
  /** Live pages below it, which stay live at their own addresses. */
  childPages: LiveUse[];
  menus: PageLinkUse[];
  /** Other live pages, slots and records that link to it. */
  linkedFrom: PageLinkUse[];
}

/** What the site loses or breaks when a page is unpublished. */
export const getLivePageUsage = async (
  page: Pick<PageRecord, "id" | "url">,
): Promise<LivePageUsage> => {
  const [live, redirects] = await Promise.all([
    readLiveContent(),
    listPageRedirects(page.id),
  ]);
  const origin = siteOrigin();
  const addresses = new Set([page.url, ...redirects]);

  const links: PageLinkUse[] = [];
  for (const target of live) {
    if (target.id === page.id) continue;
    const pageLink = someValue(target.content, (value) =>
      isPageLink(value, page.id),
    );
    const typedLink = someValue(target.content, (value) => {
      if (typeof value !== "string") return false;
      const path = linkedPath(value, origin);
      return path !== null && addresses.has(path);
    });
    if (!pageLink && !typedLink) continue;
    links.push({
      ...toUse(target),
      typedLink,
      ...(target.kind === "menu"
        ? { itemsDropped: droppedItems(menuItemsOf(target.content), page.id) }
        : {}),
    });
  }

  return {
    redirects,
    // Every page is below the home page, which is never a parent.
    childPages:
      page.url === "/"
        ? []
        : live
            .filter(
              ({ kind, detail }) =>
                kind === "page" && detail.startsWith(`${page.url}/`),
            )
            .map(toUse),
    menus: links.filter(({ kind }) => kind === "menu"),
    linkedFrom: links.filter(({ kind }) => kind !== "menu"),
  };
};
