import { describe, expect, test } from "bun:test";
import { expectQueryToReject } from "../test-utils/helpers";
import {
  createSiteTables,
  createTempDatabase,
} from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";
import { down, up } from "./migrations/030_add_menus";

/**
 * 030 adds `cms_menus` and lets a revision belong to a menu.
 */
describe("030_add_menus", () => {
  test("a menu row points at a menu revision, and a name is unique", async () => {
    const temp = await createTempDatabase("migration-030");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);

      const [revision] = (await sql`
        INSERT INTO cms_revisions (target_type, target_id, content)
        VALUES ('menu', gen_random_uuid(), '{"items":[]}'::jsonb)
        RETURNING id
      `) as { id: string }[];
      await sql`
        INSERT INTO cms_menus (name, label, depth, max_items, published_revision_id)
        VALUES ('header', 'Top menu', 2, 8, ${revision.id})
      `;
      const [menu] = (await sql`
        SELECT label, help, depth, max_items, position, removed_at
        FROM cms_menus WHERE name = 'header'
      `) as Record<string, unknown>[];
      expect(menu).toEqual({
        label: "Top menu",
        help: null,
        depth: 2,
        max_items: 8,
        position: 0,
        removed_at: null,
      });

      await expectQueryToReject(
        () => sql`
          INSERT INTO cms_menus (name, depth) VALUES ('header', 1)
        `,
      );
      // The CHECK still refuses a target nothing reads.
      await expectQueryToReject(
        () => sql`
          INSERT INTO cms_revisions (target_type, target_id, content)
          VALUES ('widget', gen_random_uuid(), '{}'::jsonb)
        `,
      );

      // Deleting the revision a menu published leaves the menu, unpublished.
      await sql`DELETE FROM cms_revisions WHERE id = ${revision.id}`;
      const [after] = (await sql`
        SELECT published_revision_id FROM cms_menus WHERE name = 'header'
      `) as { published_revision_id: string | null }[];
      expect(after.published_revision_id).toBeNull();
    } finally {
      await temp.drop();
    }
  });

  test("down deletes menu revisions and the table; up restores both", async () => {
    const temp = await createTempDatabase("migration-030-down");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);
      await sql`
        INSERT INTO cms_revisions (target_type, target_id, content)
        VALUES ('menu', gen_random_uuid(), '{"items":[]}'::jsonb),
               ('slot', gen_random_uuid(), '{}'::jsonb)
      `;

      await down(sql);
      const [table] = (await sql`
        SELECT to_regclass('cms_menus') AS relation
      `) as { relation: string | null }[];
      expect(table.relation).toBeNull();
      const kinds = (await sql`
        SELECT target_type FROM cms_revisions
      `) as { target_type: string }[];
      expect(kinds).toEqual([{ target_type: "slot" }]);
      await expectQueryToReject(
        () => sql`
          INSERT INTO cms_revisions (target_type, target_id, content)
          VALUES ('menu', gen_random_uuid(), '{}'::jsonb)
        `,
      );

      await up(sql);
      await sql`
        INSERT INTO cms_revisions (target_type, target_id, content)
        VALUES ('menu', gen_random_uuid(), '{"items":[]}'::jsonb)
      `;
      await sql`INSERT INTO cms_menus (name, depth) VALUES ('footer', 2)`;
    } finally {
      await temp.drop();
    }
  });
});
