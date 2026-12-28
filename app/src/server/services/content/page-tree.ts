/**
 * Pages as a tree, nested by URL.
 *
 * A page sits under its nearest ancestor by URL: `/blog/launch` is under
 * `/blog`, and `/blog/2026/recap` is under `/blog/2026` if that page exists,
 * otherwise under `/blog`. The home page (`/`) is never a parent — every page
 * would be under it — so it leads the top level instead.
 *
 * The parent's page type decides two things about the pages under it
 * (`cms_page_types.children`): which page types may go there, and their order.
 * Without a rule, and at the top level, the order is manual: the positions
 * editors set with Move up and Move down, then the pages nobody has moved yet,
 * by title. The site's `listPages({ under })` reads the same order.
 *
 * `buildPageTree` and `parentOf` are pure; the Pages list calls them over rows
 * it already read. `placementIssue` and `movePage` read what they need.
 */

import type { ChildOrder } from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { inList } from "../../utils/sql";
import { db } from "../database";
import { listPageTypes, type PageTypeRecord } from "./definitions";
import type { FieldSettingIssue, PageRecord } from "./pages";
import { bumpContentVersion } from "./publishing";

export interface PageTreeNode {
  page: PageRecord;
  children: PageTreeNode[];
  /** How `children` are ordered, from this page's type. */
  childOrder: ChildOrder;
}

/** The ancestors of `url`, nearest first, never including `/`. */
const ancestorsOf = (url: string): string[] => {
  const segments = url.split("/").filter(Boolean);
  const ancestors: string[] = [];
  for (let i = segments.length - 1; i >= 1; i--) {
    ancestors.push(`/${segments.slice(0, i).join("/")}`);
  }
  return ancestors;
};

/** The nearest page above `url`, or `null` for a top-level page. */
export const parentOf = <P extends Pick<PageRecord, "url">>(
  url: string,
  byUrl: ReadonlyMap<string, P>,
): P | null => {
  for (const ancestor of ancestorsOf(url)) {
    const parent = byUrl.get(ancestor);
    if (parent) return parent;
  }
  return null;
};

const byTitle = (a: PageRecord, b: PageRecord): number =>
  a.title.localeCompare(b.title) || a.url.localeCompare(b.url);

/** Sort siblings the way their parent says. */
export const sortSiblings = (
  pages: PageRecord[],
  order: ChildOrder,
): PageRecord[] => {
  const sorted = [...pages];
  switch (order) {
    case "title":
      return sorted.sort(byTitle);
    case "newest":
      return sorted.sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || byTitle(a, b),
      );
    case "oldest":
      return sorted.sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() || byTitle(a, b),
      );
    default:
      return sorted.sort((a, b) => {
        if (a.position !== null && b.position !== null) {
          return a.position - b.position || byTitle(a, b);
        }
        if (a.position !== null) return -1;
        if (b.position !== null) return 1;
        return byTitle(a, b);
      });
  }
};

const childOrderOf = (
  page: PageRecord,
  types: ReadonlyMap<string, PageTypeRecord>,
): ChildOrder => types.get(page.pageType)?.children?.order ?? "manual";

/**
 * Nest `pages` by URL and order every level.
 *
 * A page whose parent is not in `pages` (a caller passing one section's pages)
 * is a root of what was passed. The home page, when present, leads the roots.
 */
export const buildPageTree = (
  pages: PageRecord[],
  pageTypes: PageTypeRecord[],
): PageTreeNode[] => {
  const types = new Map(pageTypes.map((type) => [type.name, type]));
  const byUrl = new Map(pages.map((page) => [page.url, page]));
  const childrenOf = new Map<string, PageRecord[]>();
  const roots: PageRecord[] = [];

  for (const page of pages) {
    const parent = page.url === "/" ? null : parentOf(page.url, byUrl);
    if (parent) {
      const siblings = childrenOf.get(parent.id);
      if (siblings) siblings.push(page);
      else childrenOf.set(parent.id, [page]);
    } else {
      roots.push(page);
    }
  }

  const nodeOf = (page: PageRecord): PageTreeNode => {
    const childOrder = childOrderOf(page, types);
    return {
      page,
      childOrder,
      children: sortSiblings(childrenOf.get(page.id) ?? [], childOrder).map(
        nodeOf,
      ),
    };
  };

  const home = roots.filter((page) => page.url === "/");
  const rest = sortSiblings(
    roots.filter((page) => page.url !== "/"),
    "manual",
  );
  return [...home, ...rest].map(nodeOf);
};

/** Every page in the tree, depth first, in display order. */
export const flattenTree = (nodes: PageTreeNode[]): PageRecord[] =>
  nodes.flatMap((node) => [node.page, ...flattenTree(node.children)]);

const typeLabel = (name: string, types: ReadonlyMap<string, PageTypeRecord>) =>
  types.get(name)?.label ?? name;

/** "Blog post", "Blog post or Event", "Blog post, Event or Report". */
const listOr = (labels: string[]): string =>
  labels.length <= 1
    ? (labels[0] ?? "")
    : `${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]}`;

/**
 * Why a page of `pageType` can't go at `url`, or `null` when it can.
 *
 * The rule is the parent's: a parent whose type lists `children.allowed`
 * takes only those types under it. `exceptPageId` is the page being saved, so
 * a page is never its own parent.
 */
export const placementIssue = async (
  url: string,
  pageType: string,
  exceptPageId: string | null,
  sql: SQL = db,
): Promise<FieldSettingIssue | null> => {
  if (url === "/") return null;
  const ancestors = ancestorsOf(url);
  if (ancestors.length === 0) return null;

  const rows = (await sql`
    SELECT p.id, p.url, p.title, p.page_type
    FROM cms_pages p
    WHERE p.url IN ${inList(ancestors)}
  `) as { id: string; url: string; title: string; page_type: string }[];
  const byUrl = new Map(
    rows.filter((row) => row.id !== exceptPageId).map((row) => [row.url, row]),
  );
  const parent = parentOf(url, byUrl);
  if (!parent) return null;

  const types = new Map(
    (await listPageTypes(sql)).map((type) => [type.name, type]),
  );
  const allowed = types.get(parent.page_type)?.children?.allowed ?? [];
  if (allowed.length === 0 || allowed.includes(pageType)) return null;

  const labels = allowed.map((name) => typeLabel(name, types));
  return {
    path: "url",
    message: `Only ${listOr(labels)} pages can go under ${parent.title} (${parent.url}).`,
  };
};

/**
 * Swap a page with its neighbour among its siblings.
 *
 * Only a manual order has positions to change. The whole sibling list is
 * renumbered 1..n in its new order, as `moveRecord` does: pages nobody has
 * moved have no number, and a swap needs every sibling to have one. A move
 * changes what the site's `listPages({ under })` returns, so it bumps
 * `content_version` when either page is published. Returns false when there is
 * no neighbour that way, or the order isn't manual.
 */
export const movePage = async (
  pageId: string,
  direction: "up" | "down",
): Promise<boolean> =>
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('cms_pages:order'))`;
    const pages = (
      (await tx`
        SELECT id, page_type, url, title, position, created_at,
               published_revision_id
        FROM cms_pages
      `) as {
        id: string;
        page_type: string;
        url: string;
        title: string;
        position: number | null;
        created_at: Date;
        published_revision_id: string | null;
      }[]
    ).map(
      (row): PageRecord => ({
        id: row.id,
        pageType: row.page_type,
        url: row.url,
        draftUrl: null,
        title: row.title,
        seoDescription: null,
        socialImageId: null,
        publishedRevisionId: row.published_revision_id,
        createdAt: row.created_at,
        updatedAt: row.created_at,
        position: row.position,
      }),
    );
    const page = pages.find((candidate) => candidate.id === pageId);
    if (!page || page.url === "/") return false;

    const types = new Map(
      (await listPageTypes()).map((type) => [type.name, type]),
    );
    const byUrl = new Map(pages.map((candidate) => [candidate.url, candidate]));
    const parent = parentOf(page.url, byUrl);
    const order = parent ? childOrderOf(parent, types) : "manual";
    if (order !== "manual") return false;

    const siblings = sortSiblings(
      pages.filter(
        (candidate) =>
          candidate.url !== "/" &&
          parentOf(candidate.url, byUrl)?.id === parent?.id,
      ),
      "manual",
    );
    const index = siblings.findIndex((candidate) => candidate.id === pageId);
    const other = direction === "up" ? index - 1 : index + 1;
    if (index === -1 || other < 0 || other >= siblings.length) return false;

    const ids = siblings.map((sibling) => sibling.id);
    [ids[index], ids[other]] = [ids[other], ids[index]];
    for (const [i, id] of ids.entries()) {
      await tx`UPDATE cms_pages SET position = ${i + 1} WHERE id = ${id}`;
    }
    if (
      siblings[index].publishedRevisionId ||
      siblings[other].publishedRevisionId
    ) {
      await bumpContentVersion(tx);
    }
    return true;
  });
