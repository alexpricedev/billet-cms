/**
 * Slots belong to no page: `cms_slots.page` and `cms_slots.preview_path` go,
 * and `slot` is no longer a preview subject.
 *
 * A slot was listed under the page its name started with and previewed on one
 * site path. Neither held: a slot is content the site reads wherever it needs
 * it (a footer on every page, an email, an error message), so no one page is
 * its home and no one path shows its draft. The CMS lists slots on their own,
 * as Shared content, in the order the site declares them (`position`).
 * Contract version 0.18.0 goes with this migration.
 *
 * Outstanding slot tokens are deleted before the CHECK narrows; they live
 * thirty minutes. A slot's saves stay revisions (`target_type = 'slot'`):
 * drafting and publishing are unchanged. `down` restores both columns, the
 * page from the name's first segment as `slot()` used to derive it, and every
 * preview at the site root until a deploy publishes again.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`DELETE FROM cms_preview_tokens WHERE subject_type = 'slot'`;
  await db`
    ALTER TABLE cms_preview_tokens
    DROP CONSTRAINT cms_preview_tokens_subject_type_check
  `;
  await db`
    ALTER TABLE cms_preview_tokens
    ADD CONSTRAINT cms_preview_tokens_subject_type_check
    CHECK (subject_type IN ('page'))
  `;
  await db`ALTER TABLE cms_slots DROP COLUMN IF EXISTS page`;
  await db`ALTER TABLE cms_slots DROP COLUMN IF EXISTS preview_path`;
};

export const down = async (db: SQL): Promise<void> => {
  await db`
    ALTER TABLE cms_slots
    ADD COLUMN IF NOT EXISTS preview_path TEXT NOT NULL DEFAULT '/'
  `;
  await db`ALTER TABLE cms_slots ADD COLUMN IF NOT EXISTS page VARCHAR(255)`;
  await db`UPDATE cms_slots SET page = split_part(name, '.', 1)`;
  await db`ALTER TABLE cms_slots ALTER COLUMN page SET NOT NULL`;
  await db`CREATE INDEX IF NOT EXISTS cms_slots_page_idx ON cms_slots(page)`;
  await db`
    ALTER TABLE cms_preview_tokens
    DROP CONSTRAINT cms_preview_tokens_subject_type_check
  `;
  await db`
    ALTER TABLE cms_preview_tokens
    ADD CONSTRAINT cms_preview_tokens_subject_type_check
    CHECK (subject_type IN ('page', 'slot'))
  `;
};
