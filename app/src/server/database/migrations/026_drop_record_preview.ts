/**
 * Records stop previewing: `cms_collections.preview_path` goes, and `record`
 * is no longer a preview subject.
 *
 * 024 gave every collection a site path for its records' Preview button. A
 * collection is data, not a view: the same records are rendered by many pages
 * in many ways, so no one path is the place to check a record, and the path a
 * site picked was usually a guess (the root, or a page that shows some of its
 * records). A record is checked in context through the page or slot that
 * shows it. Contract version 0.15.0 goes with this migration.
 *
 * Outstanding record tokens are deleted before the CHECK narrows; they live
 * thirty minutes, so nothing an editor is holding is worth keeping. A record's
 * saves stay revisions (`target_type = 'record'`): drafting and publishing
 * are unchanged. `down` restores the column at its old default, so every
 * collection previews at the site root until a deploy publishes again.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`DELETE FROM cms_preview_tokens WHERE subject_type = 'record'`;
  await db`
    ALTER TABLE cms_preview_tokens
    DROP CONSTRAINT cms_preview_tokens_subject_type_check
  `;
  await db`
    ALTER TABLE cms_preview_tokens
    ADD CONSTRAINT cms_preview_tokens_subject_type_check
    CHECK (subject_type IN ('page', 'slot'))
  `;
  await db`ALTER TABLE cms_collections DROP COLUMN IF EXISTS preview_path`;
};

export const down = async (db: SQL): Promise<void> => {
  await db`
    ALTER TABLE cms_collections
    ADD COLUMN IF NOT EXISTS preview_path TEXT NOT NULL DEFAULT '/'
  `;
  await db`
    ALTER TABLE cms_preview_tokens
    DROP CONSTRAINT cms_preview_tokens_subject_type_check
  `;
  await db`
    ALTER TABLE cms_preview_tokens
    ADD CONSTRAINT cms_preview_tokens_subject_type_check
    CHECK (subject_type IN ('page', 'slot', 'record'))
  `;
};
