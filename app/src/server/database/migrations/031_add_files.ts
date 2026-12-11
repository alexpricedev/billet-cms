/**
 * `cms_files`, the files library: the PDFs editors upload and link to.
 *
 * A table of its own rather than more rows in `cms_media`. An image row is
 * built around what a file does not have — dimensions, alt text, a focal point
 * and a rendition ladder, all `NOT NULL` — and the media library's queries,
 * picker, usage check and delete all assume a picture. Keeping files apart
 * leaves every one of them untouched.
 *
 * One row per file. `name` is the display name an editor gives it; `filename`
 * is the name its current bytes were uploaded as. `object_key` and `url` name
 * those bytes in the bucket, and both are stored rather than derived, as an
 * image's are, so the site needs no bucket configuration and an export carries
 * working URLs. A link stores only the row's `id`, so a replace — new bytes
 * under a new key, `version` incremented — moves every link to the new URL:
 * the bucket serves a key with year-long immutable caching, so the old key is
 * never overwritten. `content_sha256` is the bytes as sent, so an upload of a
 * file the library already holds answers with that file.
 *
 * `created_by`/`updated_by` are loose references to identities — no foreign
 * key, because the view's rows belong to the site. Contract version 0.20.0
 * goes with this migration.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`
    CREATE TABLE cms_files (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(200) NOT NULL,
      filename VARCHAR(255) NOT NULL,
      content_type VARCHAR(100) NOT NULL,
      byte_size BIGINT NOT NULL CHECK (byte_size > 0),
      content_sha256 CHAR(64) NOT NULL,
      object_key TEXT NOT NULL,
      url TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      created_by UUID NULL,
      updated_by UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await db`CREATE INDEX cms_files_content_sha256_idx ON cms_files(content_sha256)`;
  await db`CREATE INDEX cms_files_filename_idx ON cms_files(lower(filename))`;
};

export const down = async (db: SQL): Promise<void> => {
  await db`DROP TABLE IF EXISTS cms_files`;
};
