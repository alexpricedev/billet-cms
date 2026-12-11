/**
 * The files library: PDFs an editor uploads, replaces, renames, links to and
 * deletes.
 *
 * This is the one place an upload becomes a `cms_files` row, and the rules it
 * owns are these:
 *
 * 1. **Nothing is trusted before it is read.** The bytes must start with the
 *    PDF signature (`%PDF-`); the browser's type and the file's extension are
 *    never consulted, so an image renamed `report.pdf` is refused. The file is
 *    capped at `MAX_FILE_UPLOAD_BYTES` and stored exactly as sent.
 * 2. **Every upload gets a key of its own.** The bucket is served with
 *    year-long immutable caching, so a key is never written twice: the key is
 *    `files/<id>/<version>/<readable-name>.pdf`, and a replace increments the
 *    version. The URL ends in the file's own name, so a download is called
 *    what the editor called it.
 * 3. **A link names the file, not the URL.** Content stores the row's id, and
 *    the site resolves it to `url` when it reads, so a replace moves every
 *    link and a delete drops them all. Every write bumps `content_version` so
 *    the site re-reads within about a second.
 * 4. **The same bytes are one file.** An upload whose bytes the library already
 *    holds answers with that file (`reused`), keyed on `content_sha256` under an
 *    advisory lock, so a loader re-run or a second drop of the same report
 *    makes no second row: unlike an image, a file has no alt text or crop that
 *    could make a second copy mean something different.
 *
 * Deleting a file that content links to is allowed, but never silently: the
 * caller gets the usages first (`deleteFile` refuses without `force`), and the
 * links drop off the site the way a link to a deleted page does.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  FILE_CONTENT_TYPE,
  MAX_FILE_NAME_LENGTH,
  MAX_FILE_UPLOAD_BYTES,
} from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { inList } from "../../utils/sql";
import { filterUuids } from "../../utils/uuid";
import { bumpContentVersion } from "../content/publishing";
import { db } from "../database";
import { log } from "../logger";
import { getMediaStorage, type MediaStorage } from "../media/storage";

export interface FileRecord {
  id: string;
  /** The display name editors see and a link reads as by default. */
  name: string;
  /** The name the current bytes were uploaded as, always ending `.pdf`. */
  filename: string;
  contentType: string;
  byteSize: number;
  contentSha256: string;
  objectKey: string;
  /** The public URL of the current bytes. A replace changes it. */
  url: string;
  /** 1 for the first upload, incremented by every replace. */
  version: number;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface FileRow {
  id: string;
  name: string;
  filename: string;
  content_type: string;
  byte_size: number | string;
  content_sha256: string;
  object_key: string;
  url: string;
  version: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
}

const toFile = (row: FileRow): FileRecord => ({
  id: row.id,
  name: row.name,
  filename: row.filename,
  contentType: row.content_type,
  byteSize: Number(row.byte_size),
  contentSha256: row.content_sha256,
  objectKey: row.object_key,
  url: row.url,
  version: row.version,
  createdBy: row.created_by,
  updatedBy: row.updated_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** The PDF signature every stored file starts with. */
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

/** True when the bytes are a PDF: they start with `%PDF-`. */
export const isPdf = (bytes: Uint8Array): boolean =>
  bytes.length >= PDF_SIGNATURE.length &&
  PDF_SIGNATURE.every((byte, index) => bytes[index] === byte);

/** The SHA-256 of a file's bytes, hex, for `content_sha256`. */
export const fileContentHash = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The longest stored filename, matching the column. */
const MAX_FILENAME_LENGTH = 255;

/**
 * The name an upload is kept under: the last path segment of what the client
 * sent, without control characters, ending in `.pdf`.
 *
 * Browsers send a bare name, but a script can send anything, so a path is cut
 * to its last segment. The extension is added when it is missing because the
 * bytes are a PDF whatever the name said, and the name becomes the end of the
 * URL a visitor downloads.
 */
export const cleanFilename = (raw: string): string => {
  const base = raw.split(/[\\/]/).pop() ?? "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point.
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  const named = clean === "" || clean === ".pdf" ? "file.pdf" : clean;
  const withExtension = /\.pdf$/i.test(named) ? named : `${named}.pdf`;
  if (withExtension.length <= MAX_FILENAME_LENGTH) return withExtension;
  return `${withExtension.slice(0, MAX_FILENAME_LENGTH - 4).trimEnd()}.pdf`;
};

/** A display name from a filename: "Annual Report 2025.pdf" → "Annual Report 2025". */
export const nameFromFilename = (filename: string): string =>
  filename
    .replace(/\.pdf$/i, "")
    .trim()
    .slice(0, MAX_FILE_NAME_LENGTH) || "Untitled file";

/**
 * The readable last segment of a file's key: "Annual Report (2025).pdf" →
 * "annual-report-2025.pdf". Only `a-z`, `0-9` and hyphens, so the URL needs no
 * escaping and means the same in every bucket.
 */
export const fileKeyName = (filename: string): string => {
  const slug = filename
    .replace(/\.pdf$/i, "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
  return `${slug || "file"}.pdf`;
};

/** The object key for one upload of a file. New for every version. */
export const fileObjectKey = (
  id: string,
  version: number,
  filename: string,
): string => `files/${id}/${version}/${fileKeyName(filename)}`;

export interface FileIssue {
  field: "file" | "name";
  message: string;
}

const MB = 1024 * 1024;

/** The refusal for bytes the library can't take, or `null` when they're fine. */
const checkBytes = (bytes: Uint8Array): string | null => {
  if (bytes.length === 0) return "Choose a PDF to upload.";
  if (bytes.length > MAX_FILE_UPLOAD_BYTES) {
    return `That file is larger than ${Math.round(MAX_FILE_UPLOAD_BYTES / MB)} MB.`;
  }
  if (!isPdf(bytes)) return "That file isn't a PDF. Only PDFs can be uploaded.";
  return null;
};

/** The trimmed display name, or the refusal for it. */
const checkName = (
  raw: string,
): { ok: true; name: string } | { ok: false; message: string } => {
  const name = raw.trim();
  if (name === "") return { ok: false, message: "Give the file a name." };
  if (name.length > MAX_FILE_NAME_LENGTH) {
    return {
      ok: false,
      message: `Keep the name to ${MAX_FILE_NAME_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, name };
};

const NOT_CONFIGURED =
  "File uploads aren't set up yet. Ask your developer to configure the CMS bucket.";

/** Delete one object a write left behind, best-effort: a leak costs only storage. */
const deleteObject = async (
  storage: MediaStorage,
  key: string,
): Promise<void> => {
  try {
    await storage.delete(key);
  } catch (error) {
    log.warn(
      "files",
      `Could not delete ${key}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const findFileByHash = async (
  hash: string,
  sql: SQL = db,
): Promise<FileRecord | null> => {
  const rows = (await sql`
    SELECT id, name, filename, content_type, byte_size, content_sha256,
      object_key, url, version, created_by, updated_by, created_at,
      updated_at
    FROM cms_files
    WHERE content_sha256 = ${hash}
    ORDER BY created_at ASC, id ASC
    LIMIT 1
  `) as FileRow[];
  return rows[0] ? toFile(rows[0]) : null;
};

export type CreateFileResult =
  | {
      ok: true;
      file: FileRecord;
      /** True when the library already held these bytes and answered with them. */
      reused: boolean;
    }
  | { ok: false; issues: FileIssue[] };

export interface CreateFileInput {
  bytes: Uint8Array;
  /** The name the client sent. Cleaned, never trusted for the type. */
  filename: string;
  /** The display name. Omitted or blank, it is made from the filename. */
  name?: string | null;
  actorId: string | null;
  /** Injected in tests; defaults to the process storage from the environment. */
  storage?: MediaStorage | null;
}

/**
 * Validate and store one new file.
 *
 * Everything that can be checked is checked before a byte is written, so a
 * refused upload leaves no orphan object behind.
 */
export const createFile = async (
  input: CreateFileInput,
): Promise<CreateFileResult> => {
  const filename = cleanFilename(input.filename);
  const named = checkName(input.name?.trim() || nameFromFilename(filename));
  if (!named.ok) {
    return { ok: false, issues: [{ field: "name", message: named.message }] };
  }
  const refusal = checkBytes(input.bytes);
  if (refusal)
    return { ok: false, issues: [{ field: "file", message: refusal }] };

  // A match was checked when it was stored, so it is answered before anything
  // is written. The check is repeated under a lock before the insert, so two
  // identical uploads racing past this one still make one row.
  const hash = fileContentHash(input.bytes);
  const existing = await findFileByHash(hash);
  if (existing) return { ok: true, file: existing, reused: true };

  const storage =
    input.storage === undefined ? getMediaStorage() : input.storage;
  if (!storage) {
    return { ok: false, issues: [{ field: "file", message: NOT_CONFIGURED }] };
  }

  const id = randomUUID();
  const key = fileObjectKey(id, 1, filename);
  try {
    await storage.put(key, input.bytes, FILE_CONTENT_TYPE);
    const outcome = await db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`cms_files:${hash}`}))`;
      const raced = await findFileByHash(hash, tx);
      if (raced) return { file: raced, reused: true };
      const rows = (await tx`
        INSERT INTO cms_files
          (id, name, filename, content_type, byte_size, content_sha256,
           object_key, url, version, created_by, updated_by)
        VALUES (
          ${id}, ${named.name}, ${filename}, ${FILE_CONTENT_TYPE},
          ${input.bytes.length}, ${hash}, ${key}, ${storage.publicUrl(key)},
          1, ${input.actorId}, ${input.actorId}
        )
        RETURNING id, name, filename, content_type, byte_size, content_sha256,
             object_key, url, version, created_by, updated_by, created_at,
             updated_at
      `) as FileRow[];
      await bumpContentVersion(tx);
      return { file: toFile(rows[0]), reused: false };
    });
    // Another upload of the same bytes won the lock: the object written above
    // belongs to no row.
    if (outcome.reused) await deleteObject(storage, key);
    return { ok: true, ...outcome };
  } catch (error) {
    await deleteObject(storage, key);
    log.error(
      "files",
      `Could not store an upload: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      ok: false,
      issues: [
        { field: "file", message: "We couldn't save that file. Try again." },
      ],
    };
  }
};

export type ReplaceFileResult =
  | {
      ok: true;
      file: FileRecord;
      /** True when the bytes were the file's own already, so nothing changed. */
      unchanged: boolean;
    }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "invalid"; issues: FileIssue[] };

export interface ReplaceFileInput {
  bytes: Uint8Array;
  filename: string;
  actorId: string | null;
  storage?: MediaStorage | null;
}

/**
 * Give a file new bytes: same id, a new version, a new key and URL.
 *
 * Every link names the id, so every link follows. The row is locked for the
 * whole write, so two replaces can't both take the same version and write one
 * key twice. The file keeps its display name; its `filename` becomes the new
 * upload's. The previous object is deleted after the commit, best-effort —
 * nothing the CMS stores points at it any more.
 */
export const replaceFile = async (
  id: string,
  input: ReplaceFileInput,
): Promise<ReplaceFileResult> => {
  const refusal = checkBytes(input.bytes);
  if (refusal) {
    return {
      ok: false,
      reason: "invalid",
      issues: [{ field: "file", message: refusal }],
    };
  }
  const storage =
    input.storage === undefined ? getMediaStorage() : input.storage;
  if (!storage) {
    return {
      ok: false,
      reason: "invalid",
      issues: [{ field: "file", message: NOT_CONFIGURED }],
    };
  }

  const filename = cleanFilename(input.filename);
  const hash = fileContentHash(input.bytes);
  let written: string | null = null;
  try {
    const outcome = await db.begin(async (tx) => {
      const rows = (await tx`
        SELECT id, name, filename, content_type, byte_size, content_sha256,
          object_key, url, version, created_by, updated_by, created_at,
          updated_at
        FROM cms_files WHERE id = ${id} FOR UPDATE
      `) as FileRow[];
      if (!rows[0]) return { kind: "not-found" as const };
      const current = toFile(rows[0]);
      if (current.contentSha256 === hash) {
        return { kind: "unchanged" as const, file: current };
      }

      const version = current.version + 1;
      const key = fileObjectKey(id, version, filename);
      written = key;
      await storage.put(key, input.bytes, FILE_CONTENT_TYPE);
      const updated = (await tx`
        UPDATE cms_files
           SET filename = ${filename},
               byte_size = ${input.bytes.length},
               content_sha256 = ${hash},
               object_key = ${key},
               url = ${storage.publicUrl(key)},
               version = ${version},
               updated_by = ${input.actorId},
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ${id}
         RETURNING id, name, filename, content_type, byte_size, content_sha256,
             object_key, url, version, created_by, updated_by, created_at,
             updated_at
      `) as FileRow[];
      await bumpContentVersion(tx);
      return {
        kind: "replaced" as const,
        file: toFile(updated[0]),
        previousKey: current.objectKey,
      };
    });

    if (outcome.kind === "not-found") return { ok: false, reason: "not-found" };
    if (outcome.kind === "unchanged") {
      return { ok: true, file: outcome.file, unchanged: true };
    }
    await deleteObject(storage, outcome.previousKey);
    return { ok: true, file: outcome.file, unchanged: false };
  } catch (error) {
    if (written) await deleteObject(storage, written);
    log.error(
      "files",
      `Could not replace ${id}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      ok: false,
      reason: "invalid",
      issues: [
        { field: "file", message: "We couldn't save that file. Try again." },
      ],
    };
  }
};

export type RenameFileResult =
  | { ok: true; file: FileRecord }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "invalid"; issues: FileIssue[] };

/** Change a file's display name. Its URL and every link stay as they are. */
export const renameFile = async (
  id: string,
  rawName: string,
  actorId: string | null,
): Promise<RenameFileResult> => {
  const named = checkName(rawName);
  if (!named.ok) {
    return {
      ok: false,
      reason: "invalid",
      issues: [{ field: "name", message: named.message }],
    };
  }
  return db.begin(async (tx) => {
    const rows = (await tx`
      UPDATE cms_files
         SET name = ${named.name}, updated_by = ${actorId},
             updated_at = CURRENT_TIMESTAMP
       WHERE id = ${id}
       RETURNING id, name, filename, content_type, byte_size, content_sha256,
             object_key, url, version, created_by, updated_by, created_at,
             updated_at
    `) as FileRow[];
    if (!rows[0]) return { ok: false as const, reason: "not-found" as const };
    await bumpContentVersion(tx);
    return { ok: true as const, file: toFile(rows[0]) };
  });
};

/** Escape the LIKE metacharacters, so a search for "100%" means that. */
const escapeLikePattern = (value: string): string =>
  value.replace(/[\\%_]/g, "\\$&");

/**
 * The library, by display name. `search` matches the display name or the
 * filename, case-insensitively; blank matches everything.
 */
export const listFiles = async (
  options: { search?: string } = {},
  sql: SQL = db,
): Promise<FileRecord[]> => {
  const search = options.search?.trim() ?? "";
  const pattern = `%${escapeLikePattern(search)}%`;
  const rows = (await sql`
    SELECT id, name, filename, content_type, byte_size, content_sha256,
      object_key, url, version, created_by, updated_by, created_at,
      updated_at
    FROM cms_files
    WHERE ${search === ""} OR name ILIKE ${pattern} OR filename ILIKE ${pattern}
    ORDER BY lower(name), created_at, id
  `) as FileRow[];
  return rows.map(toFile);
};

export const getFileById = async (
  id: string,
  sql: SQL = db,
): Promise<FileRecord | null> => {
  if (filterUuids([id]).length === 0) return null;
  const rows = (await sql`
    SELECT id, name, filename, content_type, byte_size, content_sha256,
      object_key, url, version, created_by, updated_by, created_at,
      updated_at
    FROM cms_files WHERE id = ${id}
  `) as FileRow[];
  return rows[0] ? toFile(rows[0]) : null;
};

/** The files with these ids, keyed by id. Ids that aren't UUIDs are skipped. */
export const getFilesByIds = async (
  ids: readonly string[],
  sql: SQL = db,
): Promise<Map<string, FileRecord>> => {
  const valid = [...new Set(filterUuids(ids))];
  if (valid.length === 0) return new Map();
  const rows = (await sql`
    SELECT id, name, filename, content_type, byte_size, content_sha256,
      object_key, url, version, created_by, updated_by, created_at,
      updated_at
    FROM cms_files WHERE id IN ${inList(valid)}
  `) as FileRow[];
  return new Map(rows.map((row) => [row.id, toFile(row)]));
};

/** What a file picker offers: enough to name each file and link to it. */
export interface FileOption {
  id: string;
  name: string;
  filename: string;
}

/** Every file, for the link pickers, by display name. */
export const listFileOptions = async (sql: SQL = db): Promise<FileOption[]> =>
  (await listFiles({}, sql)).map(({ id, name, filename }) => ({
    id,
    name,
    filename,
  }));

export interface FileUsage {
  kind: "page" | "slot" | "record" | "menu";
  id: string;
  /** A page's title, a slot's or menu's label (or name), a record's title. */
  label: string;
  /** A page's URL, a slot's or menu's name, or a record's collection. */
  detail: string;
  /** The live content links to the file. */
  published: boolean;
  /** The newest draft, not yet published, links to the file. */
  draft: boolean;
}

interface UsageRow {
  kind: FileUsage["kind"];
  id: string;
  label: string;
  detail: string;
  in_published: boolean;
  in_draft: boolean;
}

/**
 * Everything that links to a file: the pages, slots, records and menus whose
 * published content, or newest unpublished draft, names it.
 *
 * There is no usage index to keep in step: a file link is a `fileId` wherever
 * it sits — a link field's value, a rich text mark's attrs, a menu item's link
 * — so one `jsonb_path_exists` over the stored revisions finds every kind.
 * Drafts count here, unlike for images, because deleting a file is allowed:
 * this is the warning, and a draft about to be published deserves one too.
 */
export const getFileUsage = async (
  fileId: string,
  sql: SQL = db,
): Promise<FileUsage[]> => {
  const rows = (await sql`
    WITH targets AS (
      SELECT 'page' AS kind, p.id, p.title AS label, p.url AS detail,
             p.published_revision_id AS published_id
      FROM cms_pages p
      UNION ALL
      SELECT 'slot', s.id, COALESCE(s.label, s.name), s.name,
             s.published_revision_id
      FROM cms_slots s
      UNION ALL
      SELECT 'record', rec.id, rec.title, rec.collection,
             rec.published_revision_id
      FROM cms_records rec
      UNION ALL
      SELECT 'menu', m.id, COALESCE(m.label, m.name), m.name,
             m.published_revision_id
      FROM cms_menus m
    ),
    checked AS (
      SELECT t.kind, t.id, t.label, t.detail,
             EXISTS (
               SELECT 1 FROM cms_revisions r
               WHERE r.id = t.published_id
                 AND jsonb_path_exists(r.content, '$.**.fileId ? (@ == $fileId)',
                       jsonb_build_object('fileId', ${fileId}::text))
             ) AS in_published,
             EXISTS (
               SELECT 1 FROM (
                 SELECT r.id, r.content FROM cms_revisions r
                 WHERE r.target_type = t.kind AND r.target_id = t.id
                 ORDER BY r.created_at DESC, r.id DESC
                 LIMIT 1
               ) latest
               WHERE latest.id IS DISTINCT FROM t.published_id
                 AND jsonb_path_exists(latest.content,
                       '$.**.fileId ? (@ == $fileId)',
                       jsonb_build_object('fileId', ${fileId}::text))
             ) AS in_draft
      FROM targets t
    )
    SELECT kind, id, label, detail, in_published, in_draft
    FROM checked
    WHERE in_published OR in_draft
    ORDER BY kind, lower(label), id
  `) as UsageRow[];
  return rows.map((row) => ({
    kind: row.kind,
    id: row.id,
    label: row.label,
    detail: row.detail,
    published: row.in_published,
    draft: row.in_draft,
  }));
};

export type DeleteFileResult =
  | { ok: true; file: FileRecord }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "in-use"; usage: FileUsage[] };

/**
 * Delete a file. While anything links to it the delete is refused with the
 * usages, unless `force` says the caller has shown them and been told to go
 * ahead. `seenUses` is the web confirm's narrower version: the delete goes
 * ahead over at most that many uses (the list the editor was shown), and a use
 * that appeared since is refused like any other. The links stay in the
 * content and resolve to nothing on the site.
 *
 * The row goes first and the object after the commit, best-effort: a leaked
 * object costs storage, while an object deleted before its row would leave the
 * site linking to a missing file if the row delete then failed.
 */
export const deleteFile = async (
  id: string,
  options: {
    force?: boolean;
    seenUses?: number;
    storage?: MediaStorage | null;
  } = {},
): Promise<DeleteFileResult> => {
  const outcome = await db.begin(async (tx) => {
    const rows = (await tx`
      SELECT id, name, filename, content_type, byte_size, content_sha256,
        object_key, url, version, created_by, updated_by, created_at,
        updated_at
      FROM cms_files WHERE id = ${id} FOR UPDATE
    `) as FileRow[];
    if (!rows[0]) return { kind: "not-found" as const };
    if (!options.force) {
      const usage = await getFileUsage(id, tx);
      if (usage.length > (options.seenUses ?? 0)) {
        return { kind: "in-use" as const, usage };
      }
    }
    await tx`DELETE FROM cms_files WHERE id = ${id}`;
    await bumpContentVersion(tx);
    return { kind: "deleted" as const, file: toFile(rows[0]) };
  });

  if (outcome.kind === "not-found") return { ok: false, reason: "not-found" };
  if (outcome.kind === "in-use") {
    return { ok: false, reason: "in-use", usage: outcome.usage };
  }
  const storage =
    options.storage === undefined ? getMediaStorage() : options.storage;
  if (storage) await deleteObject(storage, outcome.file.objectKey);
  return { ok: true, file: outcome.file };
};
