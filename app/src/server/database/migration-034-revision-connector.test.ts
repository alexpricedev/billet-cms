import { describe, expect, test } from "bun:test";
import {
  createSiteTables,
  createTempDatabase,
} from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";
import { down, up } from "./migrations/034_add_revision_connector";

const PERSON = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

/**
 * 034 adds `cms_revisions.connector` and fills it, for saves already made, from
 * the audit log's record of each app's tool calls.
 */
describe("034_add_revision_connector", () => {
  test("marks the saves the audit log shows an app made, and no others", async () => {
    const temp = await createTempDatabase("migration-034");
    try {
      const sql = temp.open();
      await createSiteTables(sql);
      await runMigrations(sql);
      await down(sql);

      await sql`
        INSERT INTO cms_mcp_clients (client_id, client_name, redirect_uris)
        VALUES ('c1', 'Claude', ARRAY['http://localhost/callback'])
      `;
      const [grant] = (await sql`
        INSERT INTO cms_mcp_grants (client_id, identity_id)
        VALUES ('c1', ${PERSON}) RETURNING id
      `) as { id: string }[];

      const at = (seconds: number) =>
        new Date(Date.UTC(2026, 11, 28, 14, 0, seconds));
      const save = async (type: string, person: string, seconds: number) => {
        const [row] = (await sql`
          INSERT INTO cms_revisions
            (target_type, target_id, content, created_by, created_at)
          VALUES (${type}, gen_random_uuid(), '{}', ${person}, ${at(seconds)})
          RETURNING id
        `) as { id: string }[];
        return row.id;
      };
      const called = (tool: string, seconds: number, ok = true) => sql`
        INSERT INTO cms_audit (action, actor_id, detail, created_at)
        VALUES ('mcp.tool', ${PERSON},
          jsonb_build_object('tool', ${tool}::text, 'ok', ${ok}::boolean,
                             'grantId', ${grant.id}::text),
          ${at(seconds)})
      `;

      const byHandJustBefore = await save("page", PERSON, 0);
      const byApp = await save("page", PERSON, 2);
      const byOther = await save("page", OTHER, 2);
      const otherKind = await save("slot", PERSON, 2);
      await called("save_page", 3);
      const readOnly = await save("page", PERSON, 20);
      await called("get_page", 21);
      const refused = await save("page", PERSON, 30);
      await called("save_page", 31, false);
      const longBefore = await save("page", PERSON, 40);
      await called("save_page", 55);
      const record = await save("record", PERSON, 58);
      await called("save_record", 59);

      await up(sql);
      const rows = (await sql`
        SELECT id FROM cms_revisions WHERE connector = 'Claude'
      `) as { id: string }[];
      expect(rows.map((row) => row.id).sort()).toEqual([byApp, record].sort());
      const [{ count }] = (await sql`
        SELECT count(*)::int AS count FROM cms_revisions
        WHERE connector IS NULL AND id IN (
          ${byHandJustBefore}, ${byOther}, ${otherKind}, ${readOnly},
          ${refused}, ${longBefore}
        )
      `) as { count: number }[];
      expect(count).toBe(6);
    } finally {
      await temp.drop();
    }
  });
});
