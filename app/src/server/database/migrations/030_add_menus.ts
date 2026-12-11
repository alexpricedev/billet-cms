/**
 * Menus: the named link trees a site declares with `menu()` and editors build.
 *
 * `cms_menus` holds what a deploy publishes for each one — its label and help,
 * how deep the tree may go (`depth`) and the most items it may hold
 * (`max_items`, null for no cap) — in declaration order (`position`), the way
 * `cms_slots` holds a slot. A menu a deploy stops declaring is marked
 * `removed_at`, never deleted, so its revisions keep a row to belong to.
 *
 * The content is a revision (`target_type = 'menu'`), drafted and published
 * like a slot's, and `published_revision_id` is the one the site reads. A menu
 * has no preview: it shows on every page, so no one page is the place for its
 * draft. Contract version 0.19.0 goes with this migration.
 *
 * `down` drops the table before deleting the menu revisions (the pointer
 * references them), then narrows the CHECK back.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`
    CREATE TABLE cms_menus (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(255) NOT NULL UNIQUE,
      label TEXT NULL,
      help TEXT NULL,
      depth INTEGER NOT NULL,
      max_items INTEGER NULL,
      position INTEGER NOT NULL DEFAULT 0,
      removed_at TIMESTAMPTZ NULL,
      published_revision_id UUID NULL
        REFERENCES cms_revisions(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await db`
    CREATE INDEX cms_menus_published_revision_id_idx
    ON cms_menus(published_revision_id)
  `;

  await db`
    ALTER TABLE cms_revisions
    DROP CONSTRAINT cms_revisions_target_type_check
  `;
  await db`
    ALTER TABLE cms_revisions
    ADD CONSTRAINT cms_revisions_target_type_check
    CHECK (target_type IN ('page', 'slot', 'record', 'menu'))
  `;
};

export const down = async (db: SQL): Promise<void> => {
  await db`DROP TABLE IF EXISTS cms_menus`;
  await db`DELETE FROM cms_revisions WHERE target_type = 'menu'`;
  await db`
    ALTER TABLE cms_revisions
    DROP CONSTRAINT cms_revisions_target_type_check
  `;
  await db`
    ALTER TABLE cms_revisions
    ADD CONSTRAINT cms_revisions_target_type_check
    CHECK (target_type IN ('page', 'slot', 'record'))
  `;
};
