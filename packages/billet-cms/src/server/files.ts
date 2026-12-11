/**
 * Reading the files library, and resolving the links that point into it, for
 * the site.
 *
 * A file is a PDF an editor uploaded to the CMS: a `cms_files` row with a
 * display name, the name it was uploaded as, and the public URL of its current
 * bytes. Content never stores that URL. A link field stores
 * `{ type: "file", fileId }` and a rich text link mark stores
 * `attrs.fileId`, because a replace gives the file new bytes under a new key —
 * the bucket serves every key with year-long immutable caching, so the old URL
 * cannot simply be overwritten — and every link has to follow it. This module
 * is where an id becomes a URL:
 *
 *   const file = await getFile(sql, link.fileId);      // or
 *   const file = await getFileByName(sql, "annual-report.pdf");
 *   file?.url  // the current address, or no file at all
 *
 * The page, slot and record readers call `resolveFileLinks` on the content they
 * return, so a rich text document's file links already carry their current
 * `href` when `renderRichText` sees them, and one whose file was deleted has
 * lost its link and kept its words. A link field's value goes through the page
 * reader's `resolveLink`, which answers a file link with the same URL.
 *
 * The library is small, so it is read whole — one query, cached against
 * `cms_meta.content_version` like every other reader — and every lookup is a
 * map read. Any write in the CMS (upload, replace, rename, delete) moves that
 * version, so a replaced file's new URL is on the site within about a second.
 * A missing `cms_files` table (a CMS that has not run migration 031) is a skip
 * and a log, and reads as an empty library.
 */
import type { SQL } from "bun";
import { TABLES } from "../contract";
import {
  ContentCache,
  type ReaderCacheOptions,
  readerCacheOptions,
} from "./cache";
import { defaultSkipLogger, type SkipLogger } from "./log";

/** One file, as the site links to it. */
export interface CmsFile {
  id: string;
  /** The display name an editor gave it, e.g. "Annual report 2025". */
  name: string;
  /** The name it was last uploaded as, e.g. `annual-report-2025.pdf`. */
  filename: string;
  /** The public URL of the current bytes. Changes on every replace. */
  url: string;
  contentType: string;
  /** In bytes. */
  size: number;
  /** When the file was last uploaded, replaced or renamed. */
  updatedAt: Date;
}

interface FileRow {
  id: string;
  name: string;
  filename: string;
  url: string;
  content_type: string;
  byte_size: number | string;
  updated_at: Date;
}

const toFile = (row: FileRow): CmsFile => ({
  id: row.id,
  name: row.name,
  filename: row.filename,
  url: row.url,
  contentType: row.content_type,
  size: Number(row.byte_size),
  updatedAt: row.updated_at,
});

export interface CmsFilesOptions {
  /** The site's pool, shared with its own Billet tables. */
  sql: SQL;
  /** Injected clock in milliseconds, for tests. Defaults to `Date.now`. */
  now?: () => number;
  /** How often `content_version` is re-read. Defaults to one second (Q3). */
  versionPollMs?: number;
  /** Where a failed read is reported. Defaults to the console. */
  onSkip?: SkipLogger;
}

export interface CmsFilesReader {
  /** The file with this id, or `null` when there is none. */
  getFile(id: string): Promise<CmsFile | null>;
  /**
   * The file uploaded under this name, matched without regard to case, or
   * `null`. When more than one file has the name, the one changed most
   * recently answers.
   */
  getFileByName(filename: string): Promise<CmsFile | null>;
  /** Every file, by display name. */
  listFiles(): Promise<CmsFile[]>;
  /** A hard reset: drop the cached library and re-read the version. */
  invalidate(): void;
}

interface Library {
  files: CmsFile[];
  byId: Map<string, CmsFile>;
  byName: Map<string, CmsFile>;
}

const EMPTY: Library = { files: [], byId: new Map(), byName: new Map() };

/**
 * Build a files reader on cache options another reader already holds, so the
 * page, slot and record readers resolve file links on their own poll and clock.
 */
export const createFilesReader = (options: {
  sql: SQL;
  onSkip: SkipLogger;
  cache: ReaderCacheOptions;
}): CmsFilesReader => {
  const { sql, onSkip } = options;

  const loadLibrary = async (): Promise<Library> => {
    const rows = (await sql.unsafe(
      `SELECT id, name, filename, url, content_type, byte_size, updated_at
       FROM ${TABLES.files}
       ORDER BY lower(name), updated_at DESC, id`,
    )) as FileRow[];
    const files = rows.map(toFile);
    const byName = new Map<string, CmsFile>();
    for (const file of files) {
      const key = file.filename.toLowerCase();
      const known = byName.get(key);
      if (!known || file.updatedAt > known.updatedAt) byName.set(key, file);
    }
    return {
      files,
      byId: new Map(files.map((file) => [file.id, file])),
      byName,
    };
  };

  const cache = new ContentCache<Library>({
    ...options.cache,
    load: loadLibrary,
  });

  const library = async (): Promise<Library> => {
    try {
      return await cache.get("library");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      onSkip(`could not read the CMS files: ${message}`);
      return EMPTY;
    }
  };

  return {
    async getFile(id: string): Promise<CmsFile | null> {
      return (await library()).byId.get(id) ?? null;
    },
    async getFileByName(filename: string): Promise<CmsFile | null> {
      return (
        (await library()).byName.get(filename.trim().toLowerCase()) ?? null
      );
    },
    async listFiles(): Promise<CmsFile[]> {
      return [...(await library()).files];
    },
    invalidate(): void {
      cache.invalidate();
    },
  };
};

export const createCmsFiles = (options: CmsFilesOptions): CmsFilesReader => {
  const onSkip = options.onSkip ?? defaultSkipLogger;
  return createFilesReader({
    sql: options.sql,
    onSkip,
    cache: readerCacheOptions(options.sql, options, onSkip),
  });
};

const readers = new WeakMap<SQL, CmsFilesReader>();

export const getCmsFilesReader = (sql: SQL): CmsFilesReader => {
  const existing = readers.get(sql);
  if (existing) return existing;
  const reader = createCmsFiles({ sql });
  readers.set(sql, reader);
  return reader;
};

/** The file with this id, using a process-wide reader for `sql`. */
export const getFile = (sql: SQL, id: string): Promise<CmsFile | null> =>
  getCmsFilesReader(sql).getFile(id);

/**
 * The file uploaded as `filename` (e.g. `annual-report.pdf`), using a
 * process-wide reader for `sql`. Case is ignored.
 */
export const getFileByName = (
  sql: SQL,
  filename: string,
): Promise<CmsFile | null> => getCmsFilesReader(sql).getFileByName(filename);

/** Every file, by display name, using a process-wide reader for `sql`. */
export const listFiles = (sql: SQL): Promise<CmsFile[]> =>
  getCmsFilesReader(sql).listFiles();

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** The file id a rich text link mark names, or `null` for any other mark. */
const markFileId = (mark: unknown): string | null => {
  const record = asRecord(mark);
  if (record?.type !== "link") return null;
  const fileId = asRecord(record.attrs)?.fileId;
  return typeof fileId === "string" ? fileId : null;
};

/** Every file id a value's rich text link marks name, at any depth. */
const collectMarkFileIds = (value: unknown, into: Set<string>): void => {
  if (Array.isArray(value)) {
    for (const item of value) collectMarkFileIds(item, into);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  if (Array.isArray(record.marks)) {
    for (const mark of record.marks) {
      const id = markFileId(mark);
      if (id) into.add(id);
    }
  }
  for (const child of Object.values(record)) collectMarkFileIds(child, into);
};

/** A copy of `value` with each file link mark resolved or dropped. */
const rewriteMarks = (
  value: unknown,
  urls: ReadonlyMap<string, string | null>,
): unknown => {
  if (Array.isArray(value))
    return value.map((item) => rewriteMarks(item, urls));
  const record = asRecord(value);
  if (!record) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) {
    if (key === "marks" && Array.isArray(child)) {
      copy.marks = child.flatMap((mark) => {
        const id = markFileId(mark);
        if (id === null) return [mark];
        const url = urls.get(id);
        if (!url) return [];
        const link = mark as { type: "link"; attrs: Record<string, unknown> };
        return [{ ...link, attrs: { ...link.attrs, href: url } }];
      });
      continue;
    }
    copy[key] = rewriteMarks(child, urls);
  }
  return copy;
};

/**
 * Give every rich text file link in `content` its file's current URL.
 *
 * A link mark that stores `attrs.fileId` comes back with `attrs.href` set to
 * the file's URL now; one whose file no longer exists loses the link mark and
 * keeps its text, the way a link to a deleted page drops. Content with no file
 * links is returned as it is, with no lookup. The page, slot and record
 * readers call this for you; it is exported for content a site reads some
 * other way.
 */
export const resolveFileLinks = async <T>(
  content: T,
  lookup: (id: string) => Promise<{ url: string } | null>,
): Promise<T> => {
  const ids = new Set<string>();
  collectMarkFileIds(content, ids);
  if (ids.size === 0) return content;
  const urls = new Map<string, string | null>(
    await Promise.all(
      [...ids].map(
        async (id) => [id, (await lookup(id))?.url ?? null] as const,
      ),
    ),
  );
  return rewriteMarks(content, urls) as T;
};
