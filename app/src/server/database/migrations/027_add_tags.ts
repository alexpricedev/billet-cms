/**
 * Tags: one set of labels the editors keep in the CMS, shared by every
 * collection.
 *
 * Unlike a collection or a `select()`'s choices, a tag is content, not a
 * definition: an editor adds one on the Tags screen and it is usable at once,
 * with no deploy. A `tag()` field stores tag ids, so renaming a tag's label or
 * slug touches no revision, and the site filters records by a tag's slug
 * (`listRecords(…, { where: { tags: "planning" } })`). Deleting a tag deletes
 * the row and nothing else: an id still stored in a revision matches no tag and
 * drops out of every filter, as a deleted record drops out of a ref.
 *
 * The slug's uniqueness is a separately named index ending in `_idx`, for the
 * reason 017 gives. Contract version 0.16.0 goes with this migration.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`
    CREATE TABLE cms_tags (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slug VARCHAR(60) NOT NULL,
      label VARCHAR(60) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await db`CREATE UNIQUE INDEX cms_tags_slug_idx ON cms_tags(slug)`;
};

export const down = async (db: SQL): Promise<void> => {
  await db`DROP TABLE IF EXISTS cms_tags`;
};
