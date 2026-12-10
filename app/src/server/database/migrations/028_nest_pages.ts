/**
 * Pages nest by URL, and editors set their order.
 *
 * `cms_page_types.children` holds a page type's rules for the pages under it
 * (`{ allowed, order }`, see `PageChildren` in the contract), or NULL when it
 * declares none. `cms_pages.position` is the order editors set with Move up and
 * Move down among a page's siblings; NULL sorts after the numbered pages, by
 * title, so a new page needs no number until someone moves it.
 * `cms_slots.position` is the slot's place in the site's config, so the CMS
 * lists slots in the order the site declares them rather than by name.
 *
 * Contract version 0.17.0 goes with this migration.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`ALTER TABLE cms_page_types ADD COLUMN children JSONB`;
  await db`ALTER TABLE cms_pages ADD COLUMN position INTEGER`;
  await db`ALTER TABLE cms_slots ADD COLUMN position INTEGER NOT NULL DEFAULT 0`;
};

export const down = async (db: SQL): Promise<void> => {
  await db`ALTER TABLE cms_slots DROP COLUMN IF EXISTS position`;
  await db`ALTER TABLE cms_pages DROP COLUMN IF EXISTS position`;
  await db`ALTER TABLE cms_page_types DROP COLUMN IF EXISTS children`;
};
