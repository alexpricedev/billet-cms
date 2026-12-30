/**
 * The video library: MP4s an editor uploads, replaces, renames, captions and
 * deletes.
 *
 * It keeps the files library's rules (`services/files`), and for the same
 * reasons: every upload gets an object key that was never used before, content
 * stores the row's id and never its URL, the same bytes are one video, and a
 * video in use is deleted only by someone who has seen where. What differs comes
 * from what a video is:
 *
 * 1. **It is never held in memory.** Callers pass a file on the disk
 *    (`./receive`), the check reads only its index (`./mp4`), and storage uploads
 *    from the disk in parts.
 * 2. **It must play everywhere.** H.264 with AAC or no sound, read from the
 *    bytes. Anything else is refused with what to do about it, before a byte
 *    reaches the bucket.
 * 3. **It starts at once.** A file whose index is at the end is rewritten with it
 *    at the front on the way in. Nothing is converted.
 * 4. **No transaction waits on the bucket.** An upload can take a minute, so a
 *    replace claims its version first and swaps the row over afterwards.
 *
 * Captions are one WebVTT file on the row. They are part of the video, so a
 * change shows everywhere the video is used, with nothing to publish.
 */
import { randomUUID } from "node:crypto";
import {
  CAPTIONS_CONTENT_TYPE,
  MAX_FILE_NAME_LENGTH,
  VIDEO_CONTENT_TYPE,
} from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { inList } from "../../utils/sql";
import { filterUuids } from "../../utils/uuid";
import { bumpContentVersion } from "../content/publishing";
import { type ContentUsage, findContentUsage } from "../content/usage";
import { db } from "../database";
import { log } from "../logger";
import { getMediaStorage, type MediaStorage } from "../media/storage";
import { captionLanguage, checkCaptions } from "./captions";
import { DAMAGED, type Mp4Info, readMp4, writeFastStart } from "./mp4";
import type { ReceivedVideo } from "./receive";

export interface VideoCaptions {
  objectKey: string;
  url: string;
  language: string;
  label: string;
}

export interface VideoRecord extends Mp4Info {
  id: string;
  /** The display name editors see in the library and the picker. */
  name: string;
  /** The name the current bytes were uploaded as, always ending `.mp4`. */
  filename: string;
  contentType: string;
  byteSize: number;
  /** Of the bytes as they were sent, before the index was moved. */
  contentSha256: string;
  objectKey: string;
  /** The public URL of the current bytes. A replace changes it. */
  url: string;
  version: number;
  captions: VideoCaptions | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface VideoRow {
  id: string;
  name: string;
  filename: string;
  content_type: string;
  byte_size: number | string;
  content_sha256: string;
  object_key: string;
  url: string;
  version: number;
  width: number;
  height: number;
  duration_seconds: number;
  captions_key: string | null;
  captions_url: string | null;
  captions_language: string | null;
  captions_label: string | null;
  captions_version: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
}

const toVideo = (row: VideoRow): VideoRecord => ({
  id: row.id,
  name: row.name,
  filename: row.filename,
  contentType: row.content_type,
  byteSize: Number(row.byte_size),
  contentSha256: row.content_sha256,
  objectKey: row.object_key,
  url: row.url,
  version: row.version,
  width: row.width,
  height: row.height,
  durationSeconds: Number(row.duration_seconds),
  captions:
    row.captions_key &&
    row.captions_url &&
    row.captions_language &&
    row.captions_label
      ? {
          objectKey: row.captions_key,
          url: row.captions_url,
          language: row.captions_language,
          label: row.captions_label,
        }
      : null,
  createdBy: row.created_by,
  updatedBy: row.updated_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * Every column a record is read from, spelled out: a `*` in a prepared query
 * breaks an instance that is still running while a later migration adds one.
 */
const columns = () => db`
  id, name, filename, content_type, byte_size, content_sha256, object_key, url,
  version, width, height, duration_seconds, captions_key, captions_url,
  captions_language, captions_label, captions_version, created_by, updated_by,
  created_at, updated_at
`;

const MAX_FILENAME_LENGTH = 255;

/**
 * The name an upload is kept under: the last path segment of what the client
 * sent, without control characters, ending in `.mp4`. The bytes are an MP4
 * whatever the name said.
 */
export const cleanVideoFilename = (raw: string): string => {
  const base = raw.split(/[\\/]/).pop() ?? "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point.
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  const stem = clean.replace(/\.(?:mp4|m4v)$/i, "").trim() || "video";
  return `${stem.slice(0, MAX_FILENAME_LENGTH - 4).trimEnd()}.mp4`;
};

/** A display name from a filename: "Demo film.mp4" → "Demo film". */
export const videoNameFromFilename = (filename: string): string =>
  filename
    .replace(/\.mp4$/i, "")
    .trim()
    .slice(0, MAX_FILE_NAME_LENGTH) || "Untitled video";

/** The readable end of a key: only `a-z`, `0-9` and hyphens. */
const slugOf = (filename: string): string =>
  filename
    .replace(/\.mp4$/i, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "") || "video";

/** The object key for one upload of a video. New for every version. */
export const videoObjectKey = (
  id: string,
  version: number,
  filename: string,
): string => `videos/${id}/${version}/${slugOf(filename)}.mp4`;

/** The object key for one set of captions. New for every set. */
export const captionsObjectKey = (
  id: string,
  version: number,
  language: string,
): string => `videos/${id}/captions/${version}/${language}.vtt`;

export interface VideoIssue {
  field: "file" | "name" | "captions";
  message: string;
}

export type VideoRefusal = {
  ok: false;
  reason: "invalid";
  issues: VideoIssue[];
};
type NotFound = { ok: false; reason: "not-found" };

const invalid = (
  field: VideoIssue["field"],
  message: string,
): VideoRefusal => ({
  ok: false,
  reason: "invalid",
  issues: [{ field, message }],
});

const checkName = (raw: string): { name: string } | { message: string } => {
  const name = raw.trim();
  if (name === "") return { message: "Give the video a name." };
  if (name.length > MAX_FILE_NAME_LENGTH) {
    return {
      message: `Keep the name to ${MAX_FILE_NAME_LENGTH} characters or fewer.`,
    };
  }
  return { name };
};

const NOT_CONFIGURED =
  "Video uploads aren't set up yet. Ask your developer to configure the CMS bucket.";
const NOT_SAVED = "We couldn't save that video. Try again.";
const CAPTIONS_NOT_SAVED = "We couldn't save those captions. Try again.";

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Delete an object a write left behind, best-effort: a leak costs only storage. */
const deleteObject = async (
  storage: MediaStorage,
  key: string,
): Promise<void> => {
  try {
    await storage.delete(key);
  } catch (error) {
    log.warn("videos", `Could not delete ${key}: ${reasonOf(error)}`);
  }
};

const storageOf = (storage: MediaStorage | null | undefined) =>
  storage === undefined ? getMediaStorage() : storage;

const findByHash = async (
  hash: string,
  sql: SQL = db,
): Promise<VideoRecord | null> => {
  const rows = (await sql`
    SELECT ${columns()} FROM cms_videos WHERE content_sha256 = ${hash}
    ORDER BY created_at ASC, id ASC LIMIT 1
  `) as VideoRow[];
  return rows[0] ? toVideo(rows[0]) : null;
};

/**
 * Check a received file and leave it ready to store: the path of the bytes to
 * upload, which is a rewritten copy when its index was at the end.
 */
const prepare = async (
  file: ReceivedVideo,
): Promise<{ path: string; info: Mp4Info } | { message: string }> => {
  const video = await readMp4(file.path);
  if (!video.ok) return { message: video.message };
  if (video.fastStart) return { path: file.path, info: video.info };
  try {
    await writeFastStart(file.path, file.scratchPath, video);
  } catch (error) {
    // An index whose own tables run past its end can't be corrected.
    if (error instanceof RangeError) return { message: DAMAGED };
    throw error;
  }
  return { path: file.scratchPath, info: video.info };
};

export interface VideoUpload {
  file: ReceivedVideo;
  /** The name the client sent. Cleaned, never trusted for the type. */
  filename: string;
  actorId: string | null;
  /** Injected in tests; defaults to the process storage from the environment. */
  storage?: MediaStorage | null;
}

export type CreateVideoResult =
  | {
      ok: true;
      video: VideoRecord;
      /** True when the library already held these bytes and answered with them. */
      reused: boolean;
    }
  | VideoRefusal;

/**
 * Check and store one new video.
 *
 * Everything that can be refused is refused before a byte is written, so a
 * refused upload leaves nothing in the bucket.
 */
export const createVideo = async (
  input: VideoUpload & {
    /** The display name. Omitted or blank, it is made from the filename. */
    name?: string | null;
  },
): Promise<CreateVideoResult> => {
  const filename = cleanVideoFilename(input.filename);
  const named = checkName(
    input.name?.trim() || videoNameFromFilename(filename),
  );
  if ("message" in named) return invalid("name", named.message);

  // Checked again under a lock before the insert, so two of the same upload
  // racing past this still make one row.
  const hash = input.file.sha256;
  const existing = await findByHash(hash);
  if (existing) return { ok: true, video: existing, reused: true };

  const storage = storageOf(input.storage);
  if (!storage) return invalid("file", NOT_CONFIGURED);

  const id = randomUUID();
  const key = videoObjectKey(id, 1, filename);
  let written = false;
  try {
    const ready = await prepare(input.file);
    if ("message" in ready) return invalid("file", ready.message);
    const { width, height, durationSeconds } = ready.info;

    written = true;
    await storage.put(key, Bun.file(ready.path), VIDEO_CONTENT_TYPE);
    const outcome = await db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`cms_videos:${hash}`}))`;
      const raced = await findByHash(hash, tx);
      if (raced) return { video: raced, reused: true };
      const rows = (await tx`
        INSERT INTO cms_videos
          (id, name, filename, content_type, byte_size, content_sha256,
           object_key, url, width, height, duration_seconds, created_by,
           updated_by)
        VALUES (
          ${id}, ${named.name}, ${filename}, ${VIDEO_CONTENT_TYPE},
          ${input.file.size}, ${hash}, ${key}, ${storage.publicUrl(key)},
          ${width}, ${height}, ${durationSeconds}, ${input.actorId},
          ${input.actorId}
        )
        RETURNING ${columns()}
      `) as VideoRow[];
      await bumpContentVersion(tx);
      return { video: toVideo(rows[0]), reused: false };
    });
    if (outcome.reused) await deleteObject(storage, key);
    return { ok: true, ...outcome };
  } catch (error) {
    if (written) await deleteObject(storage, key);
    log.error("videos", `Could not store an upload: ${reasonOf(error)}`);
    return invalid("file", NOT_SAVED);
  }
};

export type ReplaceVideoResult =
  | {
      ok: true;
      video: VideoRecord;
      /** True when the bytes were the video's own already, so nothing changed. */
      unchanged: boolean;
    }
  | NotFound
  | VideoRefusal;

/**
 * Give a video new bytes: same id, a new version, a new key and URL. Its name
 * and captions are kept.
 *
 * The version is claimed in a statement of its own, so two replaces at once
 * write to different keys without either holding a lock while it uploads. The
 * one that finishes last is the one that stays.
 */
export const replaceVideo = async (
  id: string,
  input: VideoUpload,
): Promise<ReplaceVideoResult> => {
  const current = await getVideoById(id);
  if (!current) return { ok: false, reason: "not-found" };
  const hash = input.file.sha256;
  if (current.contentSha256 === hash) {
    return { ok: true, video: current, unchanged: true };
  }
  const storage = storageOf(input.storage);
  if (!storage) return invalid("file", NOT_CONFIGURED);

  const filename = cleanVideoFilename(input.filename);
  let written: string | null = null;
  try {
    const ready = await prepare(input.file);
    if ("message" in ready) return invalid("file", ready.message);
    const { width, height, durationSeconds } = ready.info;

    const [claimed] = (await db`
      UPDATE cms_videos SET version = version + 1 WHERE id = ${id}
      RETURNING version
    `) as { version: number }[];
    if (!claimed) return { ok: false, reason: "not-found" };

    const key = videoObjectKey(id, claimed.version, filename);
    written = key;
    await storage.put(key, Bun.file(ready.path), VIDEO_CONTENT_TYPE);
    const outcome = await db.begin(async (tx) => {
      const [previous] = (await tx`
        SELECT object_key FROM cms_videos WHERE id = ${id} FOR UPDATE
      `) as { object_key: string }[];
      if (!previous) return null;
      const rows = (await tx`
        UPDATE cms_videos
           SET filename = ${filename},
               byte_size = ${input.file.size},
               content_sha256 = ${hash},
               object_key = ${key},
               url = ${storage.publicUrl(key)},
               width = ${width},
               height = ${height},
               duration_seconds = ${durationSeconds},
               updated_by = ${input.actorId},
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ${id}
         RETURNING ${columns()}
      `) as VideoRow[];
      await bumpContentVersion(tx);
      return { video: toVideo(rows[0]), previousKey: previous.object_key };
    });
    // Deleted while the new bytes were uploading: they belong to nothing.
    await deleteObject(storage, outcome ? outcome.previousKey : key);
    return outcome
      ? { ok: true, video: outcome.video, unchanged: false }
      : { ok: false, reason: "not-found" };
  } catch (error) {
    if (written) await deleteObject(storage, written);
    log.error("videos", `Could not replace ${id}: ${reasonOf(error)}`);
    return invalid("file", NOT_SAVED);
  }
};

export type UpdateVideoResult =
  { ok: true; video: VideoRecord } | NotFound | VideoRefusal;

/** Change a video's display name. Only editors see it. */
export const renameVideo = async (
  id: string,
  rawName: string,
  actorId: string | null,
): Promise<UpdateVideoResult> => {
  const named = checkName(rawName);
  if ("message" in named) return invalid("name", named.message);
  const rows = (await db`
    UPDATE cms_videos
       SET name = ${named.name}, updated_by = ${actorId},
           updated_at = CURRENT_TIMESTAMP
     WHERE id = ${id}
     RETURNING ${columns()}
  `) as VideoRow[];
  return rows[0]
    ? { ok: true, video: toVideo(rows[0]) }
    : { ok: false, reason: "not-found" };
};

/** Give a video captions, in place of any it had. */
export const setVideoCaptions = async (
  id: string,
  input: {
    bytes: Uint8Array;
    /** A code from `CAPTION_LANGUAGES`. */
    language: string;
    actorId: string | null;
    storage?: MediaStorage | null;
  },
): Promise<UpdateVideoResult> => {
  const language = captionLanguage(input.language);
  if (!language) return invalid("captions", "Choose the captions' language.");
  const refusal = checkCaptions(input.bytes);
  if (refusal) return invalid("captions", refusal);
  const storage = storageOf(input.storage);
  if (!storage) return invalid("captions", NOT_CONFIGURED);

  let written: string | null = null;
  try {
    const outcome = await db.begin(async (tx) => {
      const [current] = (await tx`
        SELECT ${columns()} FROM cms_videos WHERE id = ${id} FOR UPDATE
      `) as VideoRow[];
      if (!current) return null;
      const version = current.captions_version + 1;
      const key = captionsObjectKey(id, version, language.code);
      written = key;
      await storage.put(key, input.bytes, CAPTIONS_CONTENT_TYPE);
      const rows = (await tx`
        UPDATE cms_videos
           SET captions_key = ${key},
               captions_url = ${storage.publicUrl(key)},
               captions_language = ${language.code},
               captions_label = ${language.label},
               captions_version = ${version},
               updated_by = ${input.actorId},
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ${id}
         RETURNING ${columns()}
      `) as VideoRow[];
      await bumpContentVersion(tx);
      return { video: toVideo(rows[0]), previousKey: current.captions_key };
    });
    if (!outcome) return { ok: false, reason: "not-found" };
    if (outcome.previousKey) await deleteObject(storage, outcome.previousKey);
    return { ok: true, video: outcome.video };
  } catch (error) {
    if (written) await deleteObject(storage, written);
    log.error(
      "videos",
      `Could not save captions for ${id}: ${reasonOf(error)}`,
    );
    return invalid("captions", CAPTIONS_NOT_SAVED);
  }
};

/** Take a video's captions off it. One with none is left as it is. */
export const removeVideoCaptions = async (
  id: string,
  actorId: string | null,
  options: { storage?: MediaStorage | null } = {},
): Promise<UpdateVideoResult> => {
  const outcome = await db.begin(async (tx) => {
    const [current] = (await tx`
      SELECT ${columns()} FROM cms_videos WHERE id = ${id} FOR UPDATE
    `) as VideoRow[];
    if (!current) return null;
    if (!current.captions_key) return { video: toVideo(current), key: null };
    const rows = (await tx`
      UPDATE cms_videos
         SET captions_key = NULL, captions_url = NULL,
             captions_language = NULL, captions_label = NULL,
             updated_by = ${actorId}, updated_at = CURRENT_TIMESTAMP
       WHERE id = ${id}
       RETURNING ${columns()}
    `) as VideoRow[];
    await bumpContentVersion(tx);
    return { video: toVideo(rows[0]), key: current.captions_key };
  });
  if (!outcome) return { ok: false, reason: "not-found" };
  const storage = storageOf(options.storage);
  if (storage && outcome.key) await deleteObject(storage, outcome.key);
  return { ok: true, video: outcome.video };
};

/** Escape the LIKE metacharacters, so a search for "100%" means that. */
const escapeLikePattern = (value: string): string =>
  value.replace(/[\\%_]/g, "\\$&");

/**
 * The library, newest first: a video just uploaded is the one being looked for.
 * `search` matches the display name or the filename, case-insensitively.
 */
export const listVideos = async (
  options: { search?: string } = {},
  sql: SQL = db,
): Promise<VideoRecord[]> => {
  const search = options.search?.trim() ?? "";
  const pattern = `%${escapeLikePattern(search)}%`;
  const rows = (await sql`
    SELECT ${columns()} FROM cms_videos
    WHERE ${search === ""} OR name ILIKE ${pattern} OR filename ILIKE ${pattern}
    ORDER BY created_at DESC, id
  `) as VideoRow[];
  return rows.map(toVideo);
};

export const getVideoById = async (
  id: string,
  sql: SQL = db,
): Promise<VideoRecord | null> =>
  (await getVideosByIds([id], sql)).get(id.toLowerCase()) ?? null;

/** The videos with these ids, keyed by id. Ids that aren't UUIDs are skipped. */
export const getVideosByIds = async (
  ids: readonly string[],
  sql: SQL = db,
): Promise<Map<string, VideoRecord>> => {
  const valid = [...new Set(filterUuids(ids))];
  if (valid.length === 0) return new Map();
  const rows = (await sql`
    SELECT ${columns()} FROM cms_videos WHERE id IN ${inList(valid)}
  `) as VideoRow[];
  return new Map(rows.map((row) => [row.id, toVideo(row)]));
};

/**
 * Everything that shows a video. An uploaded video is an object naming its
 * provider and id wherever it sits, so the path asks for both: an id alone
 * could be anything's.
 */
export const getVideoUsage = (
  videoId: string,
  sql: SQL = db,
): Promise<ContentUsage[]> =>
  findContentUsage(
    '$.** ? (@.provider == "upload" && @.id == $id)',
    videoId.toLowerCase(),
    sql,
  );

export type DeleteVideoResult =
  | { ok: true; video: VideoRecord }
  | NotFound
  | { ok: false; reason: "in-use"; usage: ContentUsage[] };

/**
 * Delete a video and its captions. While anything shows it the delete is
 * refused with the list, unless `force` says the caller has shown that list and
 * been told to go ahead, or `seenUses` covers it (see `deleteFile`). Content
 * keeps the id, and the site shows no video there.
 */
export const deleteVideo = async (
  id: string,
  options: {
    force?: boolean;
    seenUses?: number;
    storage?: MediaStorage | null;
  } = {},
): Promise<DeleteVideoResult> => {
  const outcome = await db.begin(async (tx) => {
    const [row] = (await tx`
      SELECT ${columns()} FROM cms_videos WHERE id = ${id} FOR UPDATE
    `) as VideoRow[];
    if (!row) return { kind: "not-found" as const };
    if (!options.force) {
      const usage = await getVideoUsage(id, tx);
      if (usage.length > (options.seenUses ?? 0)) {
        return { kind: "in-use" as const, usage };
      }
    }
    await tx`DELETE FROM cms_videos WHERE id = ${id}`;
    await bumpContentVersion(tx);
    return { kind: "deleted" as const, video: toVideo(row) };
  });

  if (outcome.kind === "not-found") return { ok: false, reason: "not-found" };
  if (outcome.kind === "in-use") {
    return { ok: false, reason: "in-use", usage: outcome.usage };
  }
  const { video } = outcome;
  const storage = storageOf(options.storage);
  if (storage) {
    await deleteObject(storage, video.objectKey);
    if (video.captions) await deleteObject(storage, video.captions.objectKey);
  }
  return { ok: true, video };
};
