/**
 * Menu item descriptions: a line of words an editor writes for an item, which
 * the site draws beside its label.
 *
 * `cms_menus.descriptions` is whether the site's `menu()` declared them, so
 * the editor offers the box only on a menu that draws one. The words
 * themselves are `description` on an item in the menu's revision. Every
 * existing menu reads as `false` until the site's next publish says otherwise.
 * Contract version 0.23.0 goes with this migration.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`
    ALTER TABLE cms_menus
      ADD COLUMN descriptions BOOLEAN NOT NULL DEFAULT false
  `;
};

export const down = async (db: SQL): Promise<void> => {
  await db`ALTER TABLE cms_menus DROP COLUMN IF EXISTS descriptions`;
};
