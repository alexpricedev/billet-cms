import { describe, expect, test } from "bun:test";
import { expectQueryToReject } from "../test-utils/helpers";
import {
  createSiteTables,
  createTempDatabase,
} from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";
import { down, up } from "./migrations/024_add_collections";

/**
 * 024 adds collections: `cms_collections` (what a deploy publishes), and
 * `cms_records` (one row per record, its content in `cms_revisions` under the
 * new `record` subject), plus a page type's typed fields.
 */
describe("024_add_collections", () => {
  test("a record's saves are revisions, and it can be published and previewed", async () => {
    const temp = await createTempDatabase("migration-024");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);

      const [record] = (await sql`
        INSERT INTO cms_records (collection, title, position)
        VALUES ('faqs', 'What is BNG?', 1)
        RETURNING id
      `) as { id: string }[];
      const [revision] = (await sql`
        INSERT INTO cms_revisions (target_type, target_id, content)
        VALUES ('record', ${record.id}, '{"question":"What is BNG?"}'::jsonb)
        RETURNING id
      `) as { id: string }[];
      await sql`
        UPDATE cms_records SET published_revision_id = ${revision.id}
        WHERE id = ${record.id}
      `;
      await sql`
        INSERT INTO cms_preview_tokens (token_hash, subject_type, subject_id, expires_at)
        VALUES ('hash', 'record', ${record.id}, now() + interval '1 hour')
      `;

      // Deleting the revision a record publishes unpublishes it, rather than
      // taking the record with it.
      await sql`DELETE FROM cms_revisions WHERE id = ${revision.id}`;
      const [after] = (await sql`
        SELECT published_revision_id FROM cms_records WHERE id = ${record.id}
      `) as { published_revision_id: string | null }[];
      expect(after.published_revision_id).toBeNull();

      await expectQueryToReject(
        () => sql`
          INSERT INTO cms_revisions (target_type, target_id, content)
          VALUES ('widget', ${record.id}, '{}'::jsonb)
        `,
      );
      await expectQueryToReject(
        () => sql`
          INSERT INTO cms_collections
            (name, label, title_field, order_direction, json_schema, fields, schema_hash)
          VALUES ('x', 'X', 't', 'up', '{}'::jsonb, '[]'::jsonb, 'h')
        `,
      );
    } finally {
      await temp.drop();
    }
  });

  test("page types carry optional typed fields", async () => {
    const temp = await createTempDatabase("migration-024-fields");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);
      const columns = (await sql`
        SELECT column_name FROM information_schema.columns
        WHERE table_name = 'cms_page_types'
          AND column_name IN ('fields', 'fields_json_schema')
        ORDER BY column_name
      `) as { column_name: string }[];
      expect(columns.map(({ column_name }) => column_name)).toEqual([
        "fields",
        "fields_json_schema",
      ]);
    } finally {
      await temp.drop();
    }
  });

  test("down removes records and narrows the subjects; up restores them", async () => {
    const temp = await createTempDatabase("migration-024-down");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);
      await sql`
        INSERT INTO cms_revisions (target_type, target_id, content)
        VALUES ('record', gen_random_uuid(), '{}'::jsonb)
      `;

      await down(sql);
      const tables = (await sql`
        SELECT to_regclass('cms_records') AS records,
               to_regclass('cms_collections') AS collections
      `) as { records: string | null; collections: string | null }[];
      expect(tables[0]).toEqual({ records: null, collections: null });
      await expectQueryToReject(
        () => sql`
          INSERT INTO cms_revisions (target_type, target_id, content)
          VALUES ('record', gen_random_uuid(), '{}'::jsonb)
        `,
      );

      await up(sql);
      await sql`
        INSERT INTO cms_revisions (target_type, target_id, content)
        VALUES ('record', gen_random_uuid(), '{}'::jsonb)
      `;
    } finally {
      await temp.drop();
    }
  });
});
