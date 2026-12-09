import { describe, expect, test } from "bun:test";
import { expectQueryToReject } from "../test-utils/helpers";
import {
  createSiteTables,
  createTempDatabase,
} from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";
import { down, up } from "./migrations/026_drop_record_preview";

/**
 * 026 takes record preview out: a collection names no page, and a preview
 * token can only be for a page or a slot.
 */
describe("026_drop_record_preview", () => {
  test("collections have no preview path and records no preview token", async () => {
    const temp = await createTempDatabase("migration-026");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);

      const columns = (await sql`
        SELECT column_name FROM information_schema.columns
        WHERE table_name = 'cms_collections' AND column_name = 'preview_path'
      `) as { column_name: string }[];
      expect(columns).toEqual([]);
      await expectQueryToReject(
        () => sql`
          INSERT INTO cms_preview_tokens (token_hash, subject_type, subject_id, expires_at)
          VALUES ('hash', 'record', gen_random_uuid(), now() + interval '1 hour')
        `,
      );
      // A record's saves are still revisions.
      await sql`
        INSERT INTO cms_revisions (target_type, target_id, content)
        VALUES ('record', gen_random_uuid(), '{}'::jsonb)
      `;
    } finally {
      await temp.drop();
    }
  });

  test("up deletes outstanding record tokens; down restores the column at the root", async () => {
    const temp = await createTempDatabase("migration-026-down");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);
      await sql`
        INSERT INTO cms_collections
          (name, label, title_field, json_schema, fields, schema_hash)
        VALUES ('faqs', 'FAQs', 'question', '{}'::jsonb, '[]'::jsonb, 'h')
      `;

      await down(sql);
      const [faqs] = (await sql`
        SELECT preview_path FROM cms_collections WHERE name = 'faqs'
      `) as { preview_path: string }[];
      expect(faqs.preview_path).toBe("/");
      await sql`
        INSERT INTO cms_preview_tokens (token_hash, subject_type, subject_id, expires_at)
        VALUES ('hash', 'record', gen_random_uuid(), now() + interval '1 hour')
      `;

      await up(sql);
      const tokens = (await sql`
        SELECT subject_type FROM cms_preview_tokens
      `) as { subject_type: string }[];
      expect(tokens).toEqual([]);
    } finally {
      await temp.drop();
    }
  });
});
