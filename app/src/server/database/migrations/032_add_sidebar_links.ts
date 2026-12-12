/**
 * Sidebar links: the site's own screens a site's `sidebarLinks` declare, which
 * the CMS lists in its sidebar's Site group under View site.
 *
 * `cms_sidebar_links` holds one row per link, in declaration order
 * (`position`): its label, its site path and its icon. A link has no content
 * and nothing points at it, so a publish that changes the list replaces every
 * row rather than marking one removed, and the table carries no id and no
 * `removed_at`. An empty table is a site that declares none. Contract version
 * 0.21.0 goes with this migration.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`
    CREATE TABLE cms_sidebar_links (
      position INTEGER PRIMARY KEY CHECK (position >= 0),
      label TEXT NOT NULL CHECK (label <> ''),
      href TEXT NOT NULL CHECK (href LIKE '/%' AND href NOT LIKE '//%'),
      icon TEXT NOT NULL
    )
  `;
};

export const down = async (db: SQL): Promise<void> => {
  await db`DROP TABLE IF EXISTS cms_sidebar_links`;
};
