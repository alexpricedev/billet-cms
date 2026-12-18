import { describe, expect, test } from "bun:test";
import {
  createSiteTables,
  createTempDatabase,
} from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";
import { down, up } from "./migrations/033_add_menu_descriptions";

/**
 * 033 adds `cms_menus.descriptions`, whether a site's `menu()` declared them,
 * and alters nothing else.
 */
describe("033_add_menu_descriptions", () => {
  test("a menu has no descriptions until a publish says so", async () => {
    const temp = await createTempDatabase("migration-033");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);

      await sql`INSERT INTO cms_menus (name, depth) VALUES ('header', 2)`;
      const read = async () =>
        (await sql`SELECT descriptions FROM cms_menus`) as {
          descriptions: boolean;
        }[];
      expect(await read()).toEqual([{ descriptions: false }]);

      const hasColumn = async (): Promise<boolean> => {
        const rows = await sql`
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'cms_menus' AND column_name = 'descriptions'
        `;
        return rows.length > 0;
      };
      await down(sql);
      expect(await hasColumn()).toBe(false);

      await up(sql);
      expect(await read()).toEqual([{ descriptions: false }]);
    } finally {
      await temp.drop();
    }
  });
});
