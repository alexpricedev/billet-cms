/**
 * `cms_videos`, the video library: the MP4s editors upload for `video()` fields
 * that allow it.
 *
 * A table of its own rather than more rows in `cms_files`. A file is a PDF a
 * link opens, and its picker, its reader and the site's `listFiles` all assume
 * that; a video is played, needs its size and length, and may have captions.
 * Keeping them apart leaves every one of those untouched and keeps videos out
 * of the PDF picker.
 *
 * It follows `cms_files` otherwise. `object_key` and `url` name the current
 * bytes, a replace writes new bytes under a new key with `version` incremented,
 * and content stores only the row's `id`. `content_sha256` is the file as it was
 * sent, before the CMS moved its index to the front, so sending the same file
 * again finds this row.
 *
 * Captions are one optional WebVTT file, held on the row because a video has at
 * most one set. The four columns are set together or not at all, and
 * `captions_version` counts every set the video has had, so each gets a key that
 * was never used before.
 *
 * `created_by`/`updated_by` are loose references to identities, as elsewhere.
 * Contract version 0.24.0 goes with this migration.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`
    CREATE TABLE cms_videos (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(200) NOT NULL,
      filename VARCHAR(255) NOT NULL,
      content_type VARCHAR(100) NOT NULL,
      byte_size BIGINT NOT NULL CHECK (byte_size > 0),
      content_sha256 CHAR(64) NOT NULL,
      object_key TEXT NOT NULL,
      url TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      width INTEGER NOT NULL CHECK (width > 0),
      height INTEGER NOT NULL CHECK (height > 0),
      duration_seconds DOUBLE PRECISION NOT NULL CHECK (duration_seconds > 0),
      captions_key TEXT NULL,
      captions_url TEXT NULL,
      captions_language VARCHAR(35) NULL,
      captions_label VARCHAR(100) NULL,
      captions_version INTEGER NOT NULL DEFAULT 0 CHECK (captions_version >= 0),
      created_by UUID NULL,
      updated_by UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT cms_videos_captions_check CHECK (
        num_nulls(captions_key, captions_url, captions_language, captions_label)
          IN (0, 4)
      )
    )
  `;
  await db`
    CREATE INDEX cms_videos_content_sha256_idx ON cms_videos(content_sha256)
  `;
};

export const down = async (db: SQL): Promise<void> => {
  await db`DROP TABLE IF EXISTS cms_videos`;
};
