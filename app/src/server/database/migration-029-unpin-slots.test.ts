import { describe, expect, test } from "bun:test";
import { expectQueryToReject } from "../test-utils/helpers";
import {
  createSiteTables,
  createTempDatabase,
} from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";
import { down, up } from "./migrations/029_unpin_slots";

/**
 * 029 unpins slots from pages: no page to list one under, no path to preview
 * one on, and a preview token can only be for a page.
 */
describe("029_unpin_slots", () => {
  test("slots have no page or preview path, and no preview token", async () => {
    const temp = await createTempDatabase("migration-029");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);

      const columns = (await sql`
        SELECT column_name FROM information_schema.columns
        WHERE table_name = 'cms_slots'
          AND column_name IN ('page', 'preview_path')
      `) as { column_name: string }[];
      expect(columns).toEqual([]);
      await expectQueryToReject(
        () => sql`
          INSERT INTO cms_preview_tokens (token_hash, subject_type, subject_id, expires_at)
          VALUES ('hash', 'slot', gen_random_uuid(), now() + interval '1 hour')
        `,
      );
      // A slot's saves are still revisions.
      await sql`
        INSERT INTO cms_revisions (target_type, target_id, content)
        VALUES ('slot', gen_random_uuid(), '{}'::jsonb)
      `;
    } finally {
      await temp.drop();
    }
  });

  test("up deletes outstanding slot tokens; down restores the page from the name", async () => {
    const temp = await createTempDatabase("migration-029-down");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);
      await sql`
        INSERT INTO cms_slots (name, block_name) VALUES ('emails.welcome', 'email')
      `;

      await down(sql);
      const [slot] = (await sql`
        SELECT page, preview_path FROM cms_slots WHERE name = 'emails.welcome'
      `) as { page: string; preview_path: string }[];
      expect(slot).toEqual({ page: "emails", preview_path: "/" });
      await sql`
        INSERT INTO cms_preview_tokens (token_hash, subject_type, subject_id, expires_at)
        VALUES ('hash', 'slot', gen_random_uuid(), now() + interval '1 hour')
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
