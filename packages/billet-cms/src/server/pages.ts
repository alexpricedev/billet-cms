/**
 * Reading and serving the pages an editor created, for the site.
 *
 * A page is a URL, a title and some SEO settings around a list of validated
 * blocks. The site renders its own markup — the plugin never imports a site's
 * block code — so this module answers two questions and leaves the markup to the
 * caller:
 *
 *   1. **Where does this path go?** `getRedirect` answers with the current URL of
 *      the page a `cms_redirects` row points at, which is what makes a rename a
 *      working 301 and keeps a link stored by page id alive.
 *   2. **What is on this path?** `getPage` returns the published page, its
 *      blocks validated against the block types the site published.
 *
 * `createCmsPageRoute` is the catch-all a site mounts in its own fallback, just
 * before its 404: redirect first (the query string rides along, so a preview
 * token survives a 301 — review round 3, Q2), then a valid preview reads the
 * draft, then the published page, then `null` so the site's 404 runs. App routes
 * always win because the handler is only reached for a path no route claimed.
 *
 * Reads are cached per process and invalidated on `cms_meta.content_version`
 * (Q3), the same poll the slot and media readers use, so a publish shows within
 * a second.
 * The routes a path can take — every published page's URL and every redirect —
 * are loaded as one table and cached under one key, so a 404 runs no per-path
 * query and adds no per-path cache entry (review round 1). A removed block, an
 * unpublished page or a missing CMS table is a skip and a log, never a 500 on a
 * public page.
 *
 * A valid preview token (`./preview`, Phase 6) leaves that cache for the page
 * the token names only: `getPage(path, { preview })` reads that page's draft
 * directly and the catch-all wraps the rendered page in the banner and the
 * no-cache headers, while a token for a slot, or for another page, still reads
 * published from the cache.
 */
import type { SQL } from "bun";
import {
  type FieldMetadata,
  PREVIEW_QUERY_PARAM,
  readPageSettings,
  TABLES,
} from "../contract";
import type { LinkValue } from "../fields/field";
import { sameOriginPath } from "../fields/path";
import type { PreviewAccess } from "../preview";
import { applyPreview, getPreviewAccess } from "../preview";
import { validateContent } from "../schema";
import {
  CONTENT_VERSION_POLL_MS,
  ContentCache,
  readerCacheOptions,
} from "./cache";
import {
  type FieldOrder,
  FieldQueryError,
  type FieldWhere,
  orderConditions,
  orderList,
  pagingClauses,
  Query,
  whereConditions,
} from "./field-query";
import { createFilesReader, resolveFileLinks } from "./files";
import { defaultSkipLogger, type SkipLogger } from "./log";
import { latestRevisionId } from "./revisions";

// Re-exported for the sites and tests that imported it from here before it
// moved to the field vocabulary (`../fields/path`).
export { sameOriginPath };

/** One block of a page's content: its fields plus the `type` discriminator. */
export interface CmsPageBlock {
  type: string;
  [key: string]: unknown;
}

/** A published page, ready for the site's own render function. */
export interface CmsPage {
  id: string;
  /** The canonical path, e.g. `/about`. */
  url: string;
  title: string;
  seoDescription: string | null;
  socialImageId: string | null;
  pageType: string;
  blocks: CmsPageBlock[];
  /**
   * The page type's own typed fields (`pageType(..., { fields })`), validated
   * against what the site published. Empty when the page type declares none,
   * or when the stored values no longer validate (that is logged).
   */
  fields: Record<string, unknown>;
  /** When the page row last changed, for a sitemap `lastmod`. */
  lastModified: Date;
}

/** What `listPages` reads: one page type's published pages, by their fields. */
export interface ListPagesOptions {
  /** The page type, by name. */
  type: string;
  /** Conditions on the page type's fields, the same vocabulary `listRecords` takes. */
  where?: FieldWhere;
  /**
   * Only the pages filed beneath this path: `under: "/blog"` reads
   * `/blog/launch` and `/blog/2026/recap`, never `/blog` itself. Without an
   * `orderBy` they come back in the order the page at `under` sets for its
   * children (its page type's `children.order`, so a manual order editors set
   * in the CMS is the order the site lists).
   */
  under?: string;
  /**
   * Order by the page type's fields; ties, and the default, go by URL. With
   * `under` and no `orderBy`, the default is the parent's child order instead.
   */
  orderBy?: FieldOrder | readonly FieldOrder[];
  limit?: number;
  offset?: number;
  /** A page token shows that page's draft, in filters and order as well as content. */
  preview?: PreviewAccess | null;
}

/** A page of pages, and how many matched before `limit` and `offset`. */
export interface CmsPageList {
  pages: CmsPage[];
  total: number;
}

/** One entry the site merges into its own `sitemap.xml`. */
export interface CmsSitemapEntry {
  url: string;
  lastModified: Date;
}

export interface CmsPagesOptions {
  /** The site's pool, shared with its own Billet tables. */
  sql: SQL;
  /** Injected clock in milliseconds, for tests. Defaults to `Date.now`. */
  now?: () => number;
  /** How often `content_version` is re-read. Defaults to one second (Q3). */
  versionPollMs?: number;
  /**
   * Where skipped content is reported. Defaults to the console.
   *
   * It does not receive `content_version` poll failures: the poll is shared
   * between every reader on the pool, so it logs through the default logger
   * rather than any one reader's sink. A reader built with an injected `now`
   * gets a private poll and does report through this logger.
   */
  onSkip?: SkipLogger;
}

export interface CmsPagesReader {
  /**
   * The published page at `path`, or `null` when there is none.
   *
   * Pass `{ preview }` with valid preview access to read the *draft* the token
   * covers; `null` is the published read, so a caller can forward the access a
   * request carried without branching. A page token bypasses the content-version
   * cache for the page it names only — that draft is never served from, or
   * written to, the published cache — while every other page (a slot's token, or
   * a page token for a different page) still reads as published from the cache.
   */
  getPage(
    path: string,
    options?: { preview?: PreviewAccess | null },
  ): Promise<CmsPage | null>;
  /** The current URL a redirect at `path` points at, or `null`. */
  getRedirect(path: string): Promise<string | null>;
  /**
   * The href a stored link resolves to, or `null` when its page or file is
   * gone. A file link resolves to the file's current URL, which a replace
   * changes.
   *
   * Pass `{ preview }` with valid preview access to resolve a link to an
   * unpublished page, the way `getPage` reads one: a published target still
   * resolves from the cache, while a draft target costs one direct, uncached
   * read per access — memoised, so repeated links to the same draft read it
   * once — so its URL never enters the published route table. Without preview
   * access only published pages resolve.
   */
  resolveLink(
    link: LinkValue,
    options?: { preview?: PreviewAccess | null },
  ): Promise<string | null>;
  /** The published pages a site merges into its sitemap, in URL order. */
  listSitemapEntries(): Promise<CmsSitemapEntry[]>;
  /**
   * One page type's published pages, filtered and ordered by its typed fields,
   * with the total they were paged from. A filter naming a field the page type
   * does not declare throws, as `listRecords` does.
   */
  listPages(options: ListPagesOptions): Promise<CmsPageList>;
  /**
   * A hard reset: drop every cached entry and re-read `content_version` on the
   * next read.
   */
  invalidate(): void;
}

interface PageRow {
  id: string;
  page_type: string;
  url: string;
  title: string;
  seo_description: string | null;
  social_image_id: string | null;
  published_revision_id: string | null;
  updated_at: Date;
}

// The columns both page reads select. Shared so the published read and the
// preview read cannot drift into selecting different fields.
const PAGE_COLUMNS = `id, page_type, url, title, seo_description, social_image_id,
              published_revision_id, updated_at`;

interface BlockTypeRow {
  name: string;
  json_schema: Record<string, unknown>;
  removed_at: Date | null;
}

interface PageTypeFieldsRow {
  fields: FieldMetadata[] | null;
  fields_json_schema: Record<string, unknown> | null;
}

/**
 * Every route a request can take, in one read.
 *
 * `byUrl` answers "what page is at this path?" and `redirects` answers "where
 * did this path move to?". Both are built from the *published* pages only
 * (review round 1): a draft is not served and a redirect to it resolves to
 * nothing, so a page becomes live when it is published and not before.
 */
interface RouteTable {
  /** Published path to page id. */
  byUrl: Map<string, string>;
  /** Page id to its published path, for resolving a stored link. */
  byId: Map<string, string>;
  /** Old path to the current path of its *published* target page. */
  redirects: Map<string, string>;
}

/** Trailing slashes are stripped before a lookup; `/` stays as it is. */
const canonicalPath = (path: string): string => {
  if (path === "/") return "/";
  return path.replace(/\/+$/, "");
};

/**
 * Trim a stored text setting, treating a whitespace-only one as unset.
 *
 * The editor trims on write, so a blank description normally never reaches a
 * row — but a hand edit, a pull from an older CMS or the site's own migration
 * can leave one, and the reader's contract is "`null` means unset". Normalising
 * here keeps a site that reads `page.seoDescription` directly (rather than
 * through `pageSeo`) from rendering a blank description tag.
 */
const optionalText = (value: string | null): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/** The page row as a draft revision would publish it. */
const withDraftSettings = (
  row: PageRow,
  content: Record<string, unknown>,
): PageRow => {
  const settings = readPageSettings(content);
  if (!settings) return row;
  return {
    ...row,
    page_type: settings.pageType,
    title: settings.title,
    seo_description: settings.seoDescription,
    social_image_id: settings.socialImageId,
  };
};

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Read every published page's URL and every redirect into one table.
 *
 * Loading the whole table once — rather than looking a path up as it arrives —
 * is what keeps the catch-all cheap: the table has one cache entry, and a path
 * that matches nothing (a 404) is a lookup that misses rather than a query and
 * a cache entry keyed by the missing path.
 */
const loadRoutes = async (sql: SQL): Promise<RouteTable> => {
  const pages = (await sql.unsafe(
    `SELECT id, url FROM ${TABLES.pages} WHERE published_revision_id IS NOT NULL`,
  )) as { id: string; url: string }[];

  const byUrl = new Map<string, string>();
  const byId = new Map<string, string>();
  for (const page of pages) {
    byUrl.set(page.url, page.id);
    byId.set(page.id, page.url);
  }

  const rows = (await sql.unsafe(
    `SELECT from_path, to_page_id FROM ${TABLES.redirects}`,
  )) as { from_path: string; to_page_id: string }[];

  const redirects = new Map<string, string>();
  for (const row of rows) {
    // A redirect whose page isn't published resolves to nothing, so the site
    // never 301s to a page it wouldn't serve.
    const url = byId.get(row.to_page_id);
    if (url) redirects.set(row.from_path, url);
  }

  return { byUrl, byId, redirects };
};

/**
 * Build a page reader, cached per pool.
 *
 * `getPage`, `getRedirect` and `resolveLink` share one cache: the routes are one
 * entry, and one page's blocks are another, so the version is read once a second
 * no matter how many of them a request used.
 */
export const createCmsPages = (options: CmsPagesOptions): CmsPagesReader => {
  const { sql } = options;
  const onSkip = options.onSkip ?? defaultSkipLogger;
  // One poll for the whole pool, shared with the slot and media readers, so a
  // process asks `cms_meta` once a second rather than once per reader. A
  // failed version check is logged by the shared poll through the default
  // logger, not this reader's `onSkip` (see `readerCacheOptions`).
  const cacheOptions = readerCacheOptions(sql, options, onSkip);
  // The files library, on the same poll: a file link's URL, and the rich text
  // file links in a page's blocks and fields, are resolved through it.
  const files = createFilesReader({ sql, onSkip, cache: cacheOptions });

  /**
   * The draft URLs already read for a preview access, by page id.
   *
   * A previewed page can carry any number of links to the same draft, and the
   * site forwards the one access object `getPreviewAccess` returned to every
   * `resolveLink` call in the render, so one read per page per preview is
   * enough. Keyed weakly on the access: it is request-scoped, and this must not
   * keep it — or a draft it named — alive between requests.
   */
  const draftUrls = new WeakMap<
    PreviewAccess,
    Map<string, Promise<string | null>>
  >();

  const readDraftUrl = (
    access: PreviewAccess,
    pageId: string,
  ): Promise<string | null> => {
    let byId = draftUrls.get(access);
    if (!byId) {
      byId = new Map();
      draftUrls.set(access, byId);
    }
    const known = byId.get(pageId);
    if (known) return known;
    const read = (async () => {
      const rows = (await sql.unsafe(
        `SELECT url FROM ${TABLES.pages} WHERE id = $1`,
        [pageId],
      )) as { url: string }[];
      return rows[0]?.url ?? null;
    })();
    byId.set(pageId, read);
    // A failed read is transient, so let the next link try again rather than
    // pinning the failure (and its skipped-link log) to the rest of the preview.
    read.catch(() => byId?.delete(pageId));
    return read;
  };

  /** The block types, by name, loaded once per page render. */
  const loadBlockTypes = async (): Promise<Map<string, BlockTypeRow>> => {
    const blockTypes = (await sql.unsafe(
      `SELECT name, json_schema, removed_at FROM ${TABLES.blockTypes}`,
    )) as BlockTypeRow[];
    return new Map(blockTypes.map((row) => [row.name, row]));
  };

  /**
   * Build a page from a row and a revision, validating every block.
   *
   * Shared by the published read and the preview read so a draft and a published
   * revision go through exactly the same validation — a block a deploy removed
   * or one that no longer validates is skipped and logged either way.
   *
   * A draft's title, SEO description, social image and page type wait in its
   * revision until Publish copies them onto the row, so `draft` reads them from
   * there.
   */
  const renderPage = async (
    row: PageRow,
    revisionId: string,
    { draft = false }: { draft?: boolean } = {},
  ): Promise<CmsPage | null> => {
    const revisions = (await sql.unsafe(
      `SELECT content FROM ${TABLES.revisions} WHERE id = $1`,
      [revisionId],
    )) as { content: Record<string, unknown> }[];
    const revision = revisions[0];
    if (!revision) {
      onSkip(`page "${row.url}" points at a revision that no longer exists`);
      return null;
    }
    const page = draft ? withDraftSettings(row, revision.content) : row;

    const byName = await loadBlockTypes();
    const blocks = Array.isArray(revision.content.blocks)
      ? revision.content.blocks
      : [];
    const rendered: CmsPageBlock[] = [];

    for (const raw of blocks) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        onSkip(`page "${page.url}" has a block that isn't an object`);
        continue;
      }
      const block = raw as Record<string, unknown>;
      const type = block.type;
      if (typeof type !== "string") {
        onSkip(`page "${page.url}" has a block with no type`);
        continue;
      }

      const blockType = byName.get(type);
      if (!blockType) {
        onSkip(
          `page "${page.url}" uses block "${type}", which is not published`,
        );
        continue;
      }
      if (blockType.removed_at !== null) {
        onSkip(
          `page "${page.url}" uses block "${type}", which was removed by a deploy`,
        );
        continue;
      }

      const { type: _type, ...fields } = block;
      // Removed fields are tolerated (Q4): a field a deploy dropped stays in the
      // stored content and must not fail the whole block.
      const validation = validateContent(blockType.json_schema, fields, {
        allowAdditionalFields: true,
      });
      if (!validation.success) {
        const detail = validation.issues
          .map(
            (issue) =>
              `${issue.path.join(".") || "(content)"}: ${issue.message}`,
          )
          .join("; ");
        onSkip(
          `page "${page.url}" block "${type}" no longer validates — ${detail}`,
        );
        continue;
      }

      rendered.push({ type, ...(validation.data as Record<string, unknown>) });
    }

    return {
      id: page.id,
      url: page.url,
      title: page.title,
      seoDescription: optionalText(page.seo_description),
      socialImageId: page.social_image_id,
      pageType: page.page_type,
      // A rich text link to a file is stored by id and read with the file's
      // current URL, so a replace reaches every page that links to it.
      blocks: await resolveFileLinks(rendered, files.getFile),
      fields: await resolveFileLinks(
        await readFields(page, revision.content.fields),
        files.getFile,
      ),
      lastModified: page.updated_at,
    };
  };

  /** The page type's declared fields, or `null` when it isn't published. */
  const loadPageTypeFields = async (
    name: string,
  ): Promise<PageTypeFieldsRow | null> => {
    const rows = (await sql.unsafe(
      `SELECT fields, fields_json_schema FROM ${TABLES.pageTypes} WHERE name = $1`,
      [name],
    )) as PageTypeFieldsRow[];
    return rows[0] ?? null;
  };

  /**
   * A revision's page fields, validated against the page type's published
   * schema. Values a deploy removed are tolerated in storage but left out
   * here, and a page whose fields no longer validate still renders its blocks.
   */
  const readFields = async (
    page: PageRow,
    stored: unknown,
  ): Promise<Record<string, unknown>> => {
    const pageType = await loadPageTypeFields(page.page_type);
    const schema = pageType?.fields_json_schema;
    if (!schema) return {};
    const value =
      typeof stored === "object" && stored !== null && !Array.isArray(stored)
        ? stored
        : {};
    const validation = validateContent(schema, value, {
      allowAdditionalFields: true,
    });
    if (!validation.success) {
      onSkip(`page "${page.url}" has fields that no longer validate`);
      return {};
    }
    const declared = new Set((pageType.fields ?? []).map((f) => f.name));
    return Object.fromEntries(
      Object.entries(validation.data as Record<string, unknown>).filter(
        ([name]) => declared.has(name),
      ),
    );
  };

  /** A page's newest draft, for the page a preview token names. */
  const loadDraftPage = async (pageId: string): Promise<CmsPage | null> => {
    const pages = (await sql.unsafe(
      `SELECT ${PAGE_COLUMNS} FROM ${TABLES.pages} WHERE id = $1`,
      [pageId],
    )) as PageRow[];
    const page = pages[0];
    if (!page) return null;
    const revisionId = await latestRevisionId(sql, "page", page.id);
    return revisionId
      ? await renderPage(page, revisionId, { draft: true })
      : null;
  };

  interface ListSpec {
    type: string;
    under?: string;
    where?: FieldWhere;
    orderBy?: FieldOrder | readonly FieldOrder[];
    limit?: number;
    offset?: number;
    previewId?: string | null;
  }

  /** The ids `listPages` matched, in order, and the total before paging. */
  const loadList = async (
    spec: ListSpec,
  ): Promise<{ ids: string[]; total: number }> => {
    const pageType = await loadPageTypeFields(spec.type);
    if (!pageType) {
      onSkip(`page type "${spec.type}" is not published`);
      return { ids: [], total: 0 };
    }
    const fields = new Map((pageType.fields ?? []).map((f) => [f.name, f]));
    const who = { fn: "listPages", owner: `page type "${spec.type}"` };

    const query = new Query();
    const typeParam = query.bind(spec.type);
    const previewParam = query.bind(spec.previewId ?? null);
    const conditions = whereConditions(query, who, fields, spec.where);
    if (spec.under !== undefined) {
      const prefix = spec.under.replace(/\/+$/, "");
      conditions.push(`starts_with(url, ${query.bind(`${prefix}/`)})`);
    }
    const childOrder =
      spec.under !== undefined && spec.orderBy === undefined
        ? await loadChildOrder(spec.under)
        : [];
    const order = [
      ...orderConditions(query, who, fields, orderList(spec.orderBy)),
      ...childOrder,
      "url ASC",
    ].join(", ");
    const paging = pagingClauses(query, "listPages", spec.limit, spec.offset);

    // `live` holds each page as the site should see it: its fields from the
    // published revision, or, for the page a token names, the newest draft's
    // fields, title and page type.
    const rows = (await sql.unsafe(
      `WITH live AS (
         SELECT p.id, p.url, p.position, p.created_at,
                COALESCE(draft.content #>> '{settings,title}', p.title) AS title,
                COALESCE((CASE WHEN p.id::text = ${previewParam}::text
                  THEN draft.content ELSE pub.content END) -> 'fields',
                  '{}'::jsonb) AS content
         FROM ${TABLES.pages} p
         LEFT JOIN ${TABLES.revisions} pub ON pub.id = p.published_revision_id
         LEFT JOIN LATERAL (
           SELECT content FROM ${TABLES.revisions}
           WHERE p.id::text = ${previewParam}::text
             AND target_type = 'page' AND target_id = p.id
           ORDER BY created_at DESC, id DESC LIMIT 1
         ) draft ON TRUE
         WHERE COALESCE(draft.content #>> '{settings,pageType}', p.page_type)
               = ${typeParam}
           AND (p.published_revision_id IS NOT NULL
                OR p.id::text = ${previewParam}::text)
       )
       SELECT id, COUNT(*) OVER () AS total
       FROM live
       WHERE TRUE
         ${conditions.map((c) => `AND (${c})`).join("\n         ")}
       ORDER BY ${order}${paging}`,
      query.params,
    )) as { id: string; total: string | number }[];

    return {
      ids: rows.map((row) => row.id),
      total: rows.length > 0 ? Number(rows[0].total) : 0,
    };
  };

  /**
   * The ORDER BY terms for the pages under `url`, from the page type of the
   * page there. No page, or a type with no rule, is the manual order: positions
   * editors set, then the unnumbered pages by title, as the CMS lists them.
   */
  const loadChildOrder = async (url: string): Promise<string[]> => {
    const rows = (await sql.unsafe(
      `SELECT pt.children
       FROM ${TABLES.pages} p
       JOIN ${TABLES.pageTypes} pt ON pt.name = p.page_type
       WHERE p.url = $1`,
      [url.replace(/\/+$/, "") || "/"],
    )) as { children: { order?: string } | null }[];
    switch (rows[0]?.children?.order) {
      case "title":
        return ["title ASC"];
      case "newest":
        return ["created_at DESC"];
      case "oldest":
        return ["created_at ASC"];
      default:
        return ["position ASC NULLS LAST", "title ASC"];
    }
  };

  const loadPage = async (pageId: string): Promise<CmsPage | null> => {
    const pages = (await sql.unsafe(
      `SELECT ${PAGE_COLUMNS}
       FROM ${TABLES.pages} WHERE id = $1`,
      [pageId],
    )) as PageRow[];

    const page = pages[0];
    // Never published: nothing to render, and nothing wrong.
    if (!page?.published_revision_id) return null;
    return await renderPage(page, page.published_revision_id);
  };

  /**
   * The draft read a valid preview token triggers, uncached and by URL.
   *
   * The page is looked up by its path regardless of whether it is published —
   * a page previewed before it ever goes live has no published revision to find
   * — and only the token's own subject uses its newest revision. Every other
   * page, and every page reached with a slot's token, reads as published.
   */
  const loadPreviewPage = async (
    path: string,
    access: PreviewAccess,
  ): Promise<CmsPage | null> => {
    const pages = (await sql.unsafe(
      `SELECT ${PAGE_COLUMNS}
       FROM ${TABLES.pages} WHERE url = $1`,
      [path],
    )) as PageRow[];

    const page = pages[0];
    if (!page) return null;

    const draft = access.subjectType === "page" && access.subjectId === page.id;
    const revisionId = draft
      ? await latestRevisionId(sql, "page", page.id)
      : page.published_revision_id;

    if (!revisionId) return null;
    return await renderPage(page, revisionId, { draft });
  };

  /**
   * The routing table's last successful load, kept across failures.
   *
   * A failure to read the table is transient — the CMS is down, or
   * mid-migration — and the site must keep rendering with the routes it last
   * saw rather than 404 every page. It survives `invalidate()`: it is a failure
   * fallback, not a cache entry, so it is replaced by the next successful load
   * rather than dropped with the cached entries. The content may be newer than
   * the fallback, but it is the best available.
   */
  let lastGoodRoutes: RouteTable | null = null;
  /**
   * The last routes failure and when it happened, for the back-off.
   *
   * Kept whether or not there is a last good table, so a database that is still
   * failing is queried at most once per poll interval rather than once per
   * request — the failure must not be frozen into the cache, but it must not be
   * re-attempted on every read either.
   */
  let routesError: { error: unknown; at: number } | null = null;
  /** When "serving the last good table" was last reported, for the back-off. */
  let routesErrorLoggedAt = Number.NEGATIVE_INFINITY;
  const pollMs = options.versionPollMs ?? CONTENT_VERSION_POLL_MS;

  // One loader dispatching on the key: `ContentCache` caches one value per key
  // but has a single `load`, so the key is what tells it what to read on a miss.
  // The routes load stays strict: a throw is a miss the cache does not store, so
  // a transient failure can't be cached under the current version and outlive
  // the outage. `routes()` below is what turns that throw into a fallback.
  const loadByKey = async (key: string): Promise<unknown> => {
    if (key === "routes") return await loadRoutes(sql);
    const prefix = "page:";
    if (key.startsWith(prefix)) return await loadPage(key.slice(prefix.length));
    const list = "list:";
    if (key.startsWith(list)) {
      return await loadList(JSON.parse(key.slice(list.length)) as ListSpec);
    }
    return null;
  };

  const cache = new ContentCache<unknown>({
    ...cacheOptions,
    load: loadByKey,
  });

  /**
   * Load the routing table, tolerating a failure.
   *
   * The cache read is strict, so a failure never lands in the cache; this is
   * where it becomes a fallback. With a last good table, the failure is logged
   * once per interval and that table is served, so a site keeps its links and
   * 301s while the database is briefly unreachable. With none (the first read
   * after boot), the failure is remembered for one poll interval so a broken
   * database is queried at most once a second rather than once per request, and
   * re-thrown for the caller to report. The next successful load replaces the
   * fallback and clears the failure, so a recovered database is seen on the
   * first read past the interval.
   */
  const routes = async (): Promise<RouteTable> => {
    const now = options.now?.() ?? Date.now();
    if (routesError !== null && now - routesError.at < pollMs) {
      if (lastGoodRoutes !== null) return lastGoodRoutes;
      throw routesError.error;
    }

    try {
      const table = (await cache.get("routes")) as RouteTable;
      lastGoodRoutes = table;
      routesError = null;
      return table;
    } catch (error) {
      const failedAt = options.now?.() ?? Date.now();
      routesError = { error, at: failedAt };
      if (lastGoodRoutes !== null) {
        if (failedAt - routesErrorLoggedAt >= pollMs) {
          onSkip(
            `could not read the CMS routing table, serving the last good one: ${describe(error)}`,
          );
          routesErrorLoggedAt = failedAt;
        }
        return lastGoodRoutes;
      }
      throw error;
    }
  };

  return {
    async getPage(
      path: string,
      readOptions?: { preview?: PreviewAccess | null },
    ): Promise<CmsPage | null> {
      const canonical = canonicalPath(path);
      const preview = readOptions?.preview;
      try {
        // A preview bypasses the cache for the token's own page only, the way
        // the slot reader keeps the cache for slots a token does not cover: a
        // page token reads *that* page's draft uncached, while a slot's token,
        // or a page token for a different page, leaves the published page in
        // the cache. So previewing one page does not force every other page on
        // the site to re-read.
        if (preview?.subjectType === "page") {
          const table = await routes();
          const pageId = table.byUrl.get(canonical);
          if (pageId === preview.subjectId) {
            return await loadPreviewPage(canonical, preview);
          }
          if (pageId)
            return (await cache.get(`page:${pageId}`)) as CmsPage | null;
          // The URL is not a published page. If the token's subject is, this
          // path cannot be its draft: a page's URL lives on the page row, not
          // in a revision, so a draft cannot move it. Return the published
          // view (nothing here) instead of running the uncached URL lookup,
          // which used to put a `cms_pages` SELECT on every 404 a page token
          // asked for. Only an unpublished subject can be found this way.
          if (table.byId.has(preview.subjectId)) return null;
          return await loadPreviewPage(canonical, preview);
        }

        const table = await routes();
        const pageId = table.byUrl.get(canonical);
        // A miss is a 404, not a query: no page is loaded and no cache entry is
        // keyed by the path that wasn't there.
        if (!pageId) return null;
        return (await cache.get(`page:${pageId}`)) as CmsPage | null;
      } catch (error) {
        onSkip(`could not read page "${canonical}": ${describe(error)}`);
        return null;
      }
    },

    async getRedirect(path: string): Promise<string | null> {
      const canonical = canonicalPath(path);
      try {
        const table = await routes();
        return table.redirects.get(canonical) ?? null;
      } catch (error) {
        onSkip(`could not read redirect "${canonical}": ${describe(error)}`);
        return null;
      }
    },

    async resolveLink(
      link: LinkValue,
      readOptions?: { preview?: PreviewAccess | null },
    ): Promise<string | null> {
      if (link.type === "url") return link.url;
      // A file has no draft, so a preview resolves it as the site does.
      if (link.type === "file") {
        return (await files.getFile(link.fileId))?.url ?? null;
      }
      try {
        const table = await routes();
        // Published wins: the route table only holds published pages, so a hit
        // is the live URL whether or not this is a preview read.
        const published = table.byId.get(link.pageId);
        if (published !== undefined) return published;
        // An unpublished target resolves only during a preview. This read is
        // uncached on purpose: the route table is the published cache, and a
        // draft's URL must never enter it. It is memoised per access so a page
        // linking the same draft many times reads it once.
        if (readOptions?.preview) {
          return await readDraftUrl(readOptions.preview, link.pageId);
        }
        return null;
      } catch (error) {
        onSkip(
          `could not resolve a link to page "${link.pageId}": ${describe(error)}`,
        );
        return null;
      }
    },

    async listSitemapEntries(): Promise<CmsSitemapEntry[]> {
      try {
        const rows = (await sql.unsafe(
          `SELECT url, updated_at FROM ${TABLES.pages}
           WHERE published_revision_id IS NOT NULL
           ORDER BY url`,
        )) as { url: string; updated_at: Date }[];
        return rows.map((row) => ({
          url: row.url,
          lastModified: row.updated_at,
        }));
      } catch (error) {
        onSkip(`could not read the CMS sitemap: ${describe(error)}`);
        return [];
      }
    },

    async listPages(listOptions: ListPagesOptions): Promise<CmsPageList> {
      const preview = listOptions.preview;
      const previewId =
        preview?.subjectType === "page" ? preview.subjectId : null;
      const spec: ListSpec = {
        type: listOptions.type,
        ...(listOptions.under !== undefined
          ? { under: listOptions.under }
          : {}),
        ...(listOptions.where ? { where: listOptions.where } : {}),
        ...(listOptions.orderBy ? { orderBy: listOptions.orderBy } : {}),
        ...(listOptions.limit !== undefined
          ? { limit: listOptions.limit }
          : {}),
        ...(listOptions.offset !== undefined
          ? { offset: listOptions.offset }
          : {}),
      };
      try {
        // A page token reads around the cache, as `getPage` does, so its draft
        // fields can move the page into or out of the list.
        const matched = previewId
          ? await loadList({ ...spec, previewId })
          : ((await cache.get(`list:${JSON.stringify(spec)}`)) as {
              ids: string[];
              total: number;
            });
        const pages: CmsPage[] = [];
        for (const id of matched.ids) {
          const page =
            id === previewId
              ? await loadDraftPage(id)
              : ((await cache.get(`page:${id}`)) as CmsPage | null);
          if (page) pages.push(page);
        }
        return { pages, total: matched.total };
      } catch (error) {
        if (error instanceof FieldQueryError) throw error;
        onSkip(
          `could not list pages of type "${listOptions.type}": ${describe(error)}`,
        );
        return { pages: [], total: 0 };
      }
    },

    invalidate(): void {
      cache.invalidate();
      files.invalidate();
    },
  };
};

/**
 * What the catch-all hands the site's render function alongside the page.
 *
 * The render function may itself read slots (a CMS page whose template also
 * mounts `slot("…")`). Passing the request's preview access through is what lets
 * a slot previewed inside a CMS-served page render its draft: the site forwards
 * `preview` to `getSlot`, and `null` means the published read, so a caller can
 * pass it on without branching.
 */
export interface CmsPageRenderContext {
  /** The preview access the request carried, or `null` for a published read. */
  preview: PreviewAccess | null;
  /** The request being served. */
  req: Request;
}

export interface CmsPageRouteOptions extends CmsPagesOptions {
  /**
   * Use this reader instead of building one. A site that already holds the
   * process-wide reader (or one it built with custom options) can pass it so
   * the catch-all shares its cache and its version poll.
   */
  reader?: CmsPagesReader;
  /**
   * Render a resolved page to a Response. The site owns the layout and the block
   * render functions; the plugin owns the redirect/page/404 decision around it.
   * The context carries the preview access, so the page can forward it to any
   * slot it mounts — which is how a slot preview works on a CMS-served page.
   */
  render: (
    page: CmsPage,
    context: CmsPageRenderContext,
  ) => Response | Promise<Response>;
}

/**
 * The catch-all a site mounts in its fallback, just before its 404.
 *
 * Order is the spec's: a redirect answers first (a 301 to the page's current
 * URL, query string preserved), then a published page is rendered, then `null`
 * so the site's own `render404` runs. A non-GET/HEAD request is left to the site
 * — the CMS serves pages, not form posts.
 *
 * With no `reader` and no custom `now`/`versionPollMs`/`onSkip`, it uses the
 * process-wide reader for `sql` (the same one `getPage` and
 * `listSitemapEntries` use), so mounting the catch-all and reading a page
 * directly run one cache and one version poll rather than two.
 */
export const createCmsPageRoute = (
  options: CmsPageRouteOptions,
): ((req: Request) => Promise<Response | null>) => {
  const reader =
    options.reader ??
    (options.now || options.versionPollMs !== undefined || options.onSkip
      ? createCmsPages(options)
      : getCmsPagesReader(options.sql));
  const onSkip = options.onSkip ?? defaultSkipLogger;

  return async (req: Request): Promise<Response | null> => {
    const method = req.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") return null;

    const url = new URL(req.url);

    // Redirects answer first, before preview (review round 3, Q2): a page's old
    // URL 301s to its current one, and the query string rides along, so a
    // preview opened against a path that has since moved still lands on the
    // page the token names — with `?cms_preview=…` intact.
    const redirected = await reader.getRedirect(url.pathname);
    const location = redirected === null ? null : sameOriginPath(redirected);
    if (location !== null) {
      // A redirect that carries a preview token is part of a previewed read, so
      // it must not be cached; the target page's own response is `no-store` too.
      // Any other rename is rare and stable, so a browser may keep the 301 for
      // an hour rather than asking on every visit.
      const carriesPreview = url.searchParams.has(PREVIEW_QUERY_PARAM);
      return new Response("", {
        status: 301,
        headers: {
          Location: `${location}${url.search}`,
          "Cache-Control": carriesPreview ? "no-store" : "public, max-age=3600",
        },
      });
    }

    // Preview: a valid token reads the draft for its subject, bypassing the
    // published cache. An unknown or expired token resolves to `null` and the
    // request takes the published path below, unchanged.
    const preview = await getPreviewAccess(options.sql, req, { onSkip });
    if (preview) {
      const page = await reader.getPage(url.pathname, { preview });
      if (page) {
        return await applyPreview(
          await options.render(page, { preview, req }),
          preview,
        );
      }
      return null;
    }

    const page = await reader.getPage(url.pathname);
    if (page) return await options.render(page, { preview: null, req });

    return null;
  };
};

/**
 * Readers, one per pool, keyed the way the slot reader is.
 *
 * A convenience for a site rendering a page in its own route rather than
 * mounting the catch-all.
 */
const readers = new WeakMap<SQL, CmsPagesReader>();

export const getCmsPagesReader = (sql: SQL): CmsPagesReader => {
  const existing = readers.get(sql);
  if (existing) return existing;
  const reader = createCmsPages({ sql });
  readers.set(sql, reader);
  return reader;
};

/** The published page at `path`, using a process-wide reader for `sql`. */
export const getPage = (
  sql: SQL,
  path: string,
  options?: { preview?: PreviewAccess | null },
): Promise<CmsPage | null> => getCmsPagesReader(sql).getPage(path, options);

/** The published pages a site merges into its sitemap. */
export const listSitemapEntries = (sql: SQL): Promise<CmsSitemapEntry[]> =>
  getCmsPagesReader(sql).listSitemapEntries();

/**
 * One page type's published pages, filtered and ordered by its typed fields.
 *
 * ```ts
 * const { pages, total } = await listPages(sql, {
 *   type: "event",
 *   where: { start: { gte: formatCmsDate(new Date(), { time: true }) } },
 *   orderBy: { field: "start" },
 *   limit: 10,
 * });
 * ```
 */
export const listPages = (
  sql: SQL,
  options: ListPagesOptions,
): Promise<CmsPageList> => getCmsPagesReader(sql).listPages(options);
