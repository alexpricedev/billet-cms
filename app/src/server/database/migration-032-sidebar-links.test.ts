import { describe, expect, test } from "bun:test";
import { expectQueryToReject } from "../test-utils/helpers";
import {
  createSiteTables,
  createTempDatabase,
} from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";
import { down, up } from "./migrations/032_add_sidebar_links";

/**
 * 032 adds `cms_sidebar_links`, what a site's `sidebarLinks` publish, and
 * alters nothing else.
 */
describe("032_add_sidebar_links", () => {
  test("holds a site path per position, and refuses one that leaves the site", async () => {
    const temp = await createTempDatabase("migration-032");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);

      await sql`
        INSERT INTO cms_sidebar_links (position, label, href, icon)
        VALUES (0, 'Editors', '/admin/editors', 'users')
      `;
      const rows = await sql`SELECT label, href, icon FROM cms_sidebar_links`;
      expect(rows).toEqual([
        { label: "Editors", href: "/admin/editors", icon: "users" },
      ]);

      for (const href of ["https://evil.example", "//evil.example"]) {
        await expectQueryToReject(
          () => sql`
            INSERT INTO cms_sidebar_links (position, label, href, icon)
            VALUES (1, 'Away', ${href}, 'link')
          `,
        );
      }

      await down(sql);
      const [gone] = (await sql`
        SELECT to_regclass('cms_sidebar_links') AS relation
      `) as { relation: string | null }[];
      expect(gone.relation).toBeNull();

      await up(sql);
      const [back] = (await sql`
        SELECT to_regclass('cms_sidebar_links') AS relation
      `) as { relation: string | null }[];
      expect(back.relation).toBe("cms_sidebar_links");
    } finally {
      await temp.drop();
    }
  });
});
