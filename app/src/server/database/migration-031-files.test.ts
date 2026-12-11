import { describe, expect, test } from "bun:test";
import { expectQueryToReject } from "../test-utils/helpers";
import {
  createSiteTables,
  createTempDatabase,
} from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";
import { down, up } from "./migrations/031_add_files";

/**
 * 031 adds `cms_files`, the files library, and alters nothing else.
 */
describe("031_add_files", () => {
  test("a file row starts at version 1, and an empty one is refused", async () => {
    const temp = await createTempDatabase("migration-031");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);

      await sql`
        INSERT INTO cms_files (name, filename, content_type, byte_size,
          content_sha256, object_key, url)
        VALUES ('Price list', 'price-list.pdf', 'application/pdf', 10,
          ${"a".repeat(64)}, 'files/x/1/price-list.pdf', 'https://b/x.pdf')
      `;
      const [file] = (await sql`
        SELECT version, created_by FROM cms_files
      `) as { version: number; created_by: string | null }[];
      expect(file).toEqual({ version: 1, created_by: null });

      await expectQueryToReject(
        () => sql`
          INSERT INTO cms_files (name, filename, content_type, byte_size,
            content_sha256, object_key, url)
          VALUES ('Empty', 'e.pdf', 'application/pdf', 0, ${"b".repeat(64)},
            'files/y/1/e.pdf', 'https://b/e.pdf')
        `,
      );

      await down(sql);
      const [gone] = (await sql`
        SELECT to_regclass('cms_files') AS relation
      `) as { relation: string | null }[];
      expect(gone.relation).toBeNull();

      await up(sql);
      const [back] = (await sql`
        SELECT to_regclass('cms_files') AS relation
      `) as { relation: string | null }[];
      expect(back.relation).toBe("cms_files");
    } finally {
      await temp.drop();
    }
  });
});
