/**
 * Collections: records many pages share (FAQs, people, events, listings).
 *
 * `cms_collections` holds what a deploy publishes for each `collection()` the
 * site declares — the JSON Schema and field metadata the record form is built
 * from, the text field that names a record, the default order and the path
 * Preview opens — the same way `cms_block_types` holds a block. A collection a
 * deploy stops declaring is marked `removed_at`, never deleted, so its records
 * keep a definition to point at.
 *
 * `cms_records` is one row per record. Its content lives in `cms_revisions`
 * (`target_type = 'record'`) like a slot's, and `published_revision_id` is the
 * revision the site reads; a record with none is a draft the site never sees.
 * `position` is the editors' manual order within the collection. `title` is a
 * copy of the title field from the newest saved revision, so the record list,
 * its search and every ref picker read one column instead of each record's
 * newest revision. Deleting a record deletes the row and its revisions: a ref
 * that still names it resolves to nothing and drops out of the page.
 *
 * `cms_page_types` gains the page type's own typed fields (`fields`, the
 * metadata, and `fields_json_schema`): a page's revision carries their values
 * under `fields` beside `blocks`.
 *
 * The two subject CHECKs widen to take `'record'`, so a record's saves are
 * revisions and a record can be previewed. Contract version 0.14.0 goes with
 * this migration. (026 takes record preview and `preview_path` back out.)
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`
    CREATE TABLE cms_collections (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(255) NOT NULL UNIQUE,
      label TEXT NOT NULL,
      help TEXT NULL,
      title_field VARCHAR(255) NOT NULL,
      order_field VARCHAR(255) NULL,
      order_direction VARCHAR(4) NOT NULL DEFAULT 'asc'
        CHECK (order_direction IN ('asc', 'desc')),
      preview_path TEXT NOT NULL DEFAULT '/',
      json_schema JSONB NOT NULL,
      fields JSONB NOT NULL,
      schema_hash VARCHAR(64) NOT NULL,
      removed_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;

  await db`
    CREATE TABLE cms_records (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      collection VARCHAR(255) NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL,
      published_revision_id UUID NULL
        REFERENCES cms_revisions(id) ON DELETE SET NULL,
      created_by UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;

  // Every list of records is one collection in position order: the editor's
  // list, the site's manual order and the next position a new record takes.
  await db`
    CREATE INDEX cms_records_collection_position_idx
    ON cms_records(collection, position)
  `;
  await db`
    CREATE INDEX cms_records_published_revision_id_idx
    ON cms_records(published_revision_id)
  `;

  await db`ALTER TABLE cms_page_types ADD COLUMN fields JSONB NULL`;
  await db`ALTER TABLE cms_page_types ADD COLUMN fields_json_schema JSONB NULL`;

  await db`
    ALTER TABLE cms_revisions
    DROP CONSTRAINT cms_revisions_target_type_check
  `;
  await db`
    ALTER TABLE cms_revisions
    ADD CONSTRAINT cms_revisions_target_type_check
    CHECK (target_type IN ('page', 'slot', 'record'))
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

export const down = async (db: SQL): Promise<void> => {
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
  await db`DROP TABLE IF EXISTS cms_records`;
  await db`DELETE FROM cms_revisions WHERE target_type = 'record'`;
  await db`
    ALTER TABLE cms_revisions
    DROP CONSTRAINT cms_revisions_target_type_check
  `;
  await db`
    ALTER TABLE cms_revisions
    ADD CONSTRAINT cms_revisions_target_type_check
    CHECK (target_type IN ('page', 'slot'))
  `;
  await db`ALTER TABLE cms_page_types DROP COLUMN IF EXISTS fields_json_schema`;
  await db`ALTER TABLE cms_page_types DROP COLUMN IF EXISTS fields`;
  await db`DROP TABLE IF EXISTS cms_collections`;
};
