/**
 * `cms_revisions.connector`: the connected app a save came through.
 *
 * An app writes as the person who connected it, so `created_by` alone reads as
 * if that person had typed the words. `connector` is the app's name as the Apps
 * page shows it, and `NULL` when somebody saved in the CMS. It is a copy, not a
 * grant id, so history still reads after the app is gone.
 *
 * Saves from before this column are matched to the audit log, which has always
 * recorded an app's tool calls: the same person, a tool that saves that kind of
 * content, and a row written within ten seconds after the save. Each call
 * claims only the nearest revision before it. A save with no match stays `NULL`.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`ALTER TABLE cms_revisions ADD COLUMN connector TEXT NULL`;

  await db`
    UPDATE cms_revisions r
    SET connector = matched.connector
    FROM (
      SELECT DISTINCT ON (saved.id)
             saved.id, COALESCE(c.client_name, 'Unnamed MCP client') AS connector
      FROM cms_audit a
      JOIN cms_mcp_grants g ON g.id::text = a.detail->>'grantId'
      JOIN cms_mcp_clients c ON c.client_id = g.client_id
      JOIN LATERAL (
        SELECT id FROM cms_revisions
        WHERE created_by = a.actor_id
          AND created_at <= a.created_at
          AND created_at > a.created_at - INTERVAL '10 seconds'
          AND (a.detail->>'tool', target_type) IN (
            ('save_page', 'page'),
            ('save_slot', 'slot'), ('save_menu', 'menu'),
            ('save_record', 'record')
          )
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      ) saved ON true
      WHERE a.action = 'mcp.tool' AND a.detail->>'ok' = 'true'
      ORDER BY saved.id, a.created_at
    ) matched
    WHERE r.id = matched.id
  `;
};

export const down = async (db: SQL): Promise<void> => {
  await db`ALTER TABLE cms_revisions DROP COLUMN IF EXISTS connector`;
};
