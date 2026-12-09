/**
 * `cms_media.content_sha256`: the SHA-256 of the bytes as they were uploaded.
 *
 * The MCP `upload_media` tool is re-run by loader scripts that stop at the rate
 * limit and resume, so uploading the same file twice has to answer with the
 * upload that already exists rather than store a second copy. The hash is of
 * the bytes the caller sent, before EXIF rotation and metadata stripping, so a
 * script can tell an identical file from its own copy without knowing what the
 * CMS does to it.
 *
 * Every upload records it, the web form's included, so a script finds an image
 * an editor uploaded by hand. It is not unique: an editor may upload the same
 * file twice on purpose, and only the MCP path reuses a match (under an
 * advisory lock keyed on the hash, so two identical uploads racing still make
 * one row). Rows written before this migration have NULL and are never
 * matched; the bucket would have to be re-read to backfill them.
 *
 * A separately named index ending in `_idx`, for the reason 017 gives.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`
    ALTER TABLE cms_media
      ADD COLUMN content_sha256 TEXT NULL
  `;
  await db`
    CREATE INDEX cms_media_content_sha256_idx
    ON cms_media(content_sha256)
  `;
};

export const down = async (db: SQL): Promise<void> => {
  await db`DROP INDEX IF EXISTS cms_media_content_sha256_idx`;
  await db`ALTER TABLE cms_media DROP COLUMN IF EXISTS content_sha256`;
};
