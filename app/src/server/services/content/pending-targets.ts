/**
 * Which pages, slots, menus and records have a draft waiting for Publish.
 *
 * Kept apart from `pending-drafts.ts`, which reads what each draft changes,
 * because the sidebar's count is read on every signed-in request and needs only
 * this one query.
 *
 * A target is waiting when its newest revision is not the one the site shows.
 * A page also waits when only its address changed, because that change is stored
 * in `draft_url` and leaves the revision pointer alone. Two things never wait:
 * a target with no saved revision (there is nothing to publish), and one the
 * site no longer declares (it refuses edits and Publish). For a page that is
 * its type: gone from both the live page and the draft.
 */
import { db } from "../database";
import { log } from "../logger";
import type { RevisionTargetType } from "./revisions";

export interface PendingTarget {
  kind: RevisionTargetType;
  id: string;
  /** The newest revision, which Publish would make live. */
  latestRevisionId: string;
  /** The revision the site shows, or `null` when it shows none. */
  publishedRevisionId: string | null;
  /** When the draft was saved. */
  since: Date;
}

interface PendingTargetRow {
  kind: RevisionTargetType;
  id: string;
  latest_id: string;
  published_id: string | null;
  since: Date;
}

export const listPendingTargets = async (): Promise<PendingTarget[]> => {
  const rows = (await db`
    SELECT t.kind, t.id, latest.id AS latest_id, t.published_id,
           CASE WHEN latest.id = t.published_id THEN t.updated_at
                ELSE latest.created_at END AS since
    FROM (
      SELECT 'page' AS kind, id, page_type, published_revision_id AS published_id,
             draft_url IS NOT NULL AS moving, updated_at
      FROM cms_pages
      UNION ALL
      SELECT 'slot', id, NULL, published_revision_id, false, updated_at
      FROM cms_slots WHERE removed_at IS NULL
      UNION ALL
      SELECT 'menu', id, NULL, published_revision_id, false, updated_at
      FROM cms_menus WHERE removed_at IS NULL
      UNION ALL
      SELECT 'record', r.id, NULL, r.published_revision_id, false, r.updated_at
      FROM cms_records r
      JOIN cms_collections c ON c.name = r.collection AND c.removed_at IS NULL
    ) t
    JOIN LATERAL (
      SELECT id, created_at, content
      FROM cms_revisions
      WHERE target_type = t.kind AND target_id = t.id
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    ) latest ON true
    WHERE (latest.id IS DISTINCT FROM t.published_id OR t.moving)
      AND (t.page_type IS NULL OR EXISTS (
        SELECT 1 FROM cms_page_types type
        WHERE type.removed_at IS NULL
          AND type.name IN (t.page_type, latest.content->'settings'->>'pageType')
      ))
  `) as PendingTargetRow[];
  return rows.map((row) => ({
    kind: row.kind,
    id: row.id,
    latestRevisionId: row.latest_id,
    publishedRevisionId: row.published_id,
    since: row.since,
  }));
};

/**
 * How many drafts are waiting, for the sidebar. A failed read is logged and
 * answers `undefined`, which leaves the number off: it must not cost an editor
 * their session.
 */
export const countPendingDrafts = async (): Promise<number | undefined> => {
  try {
    return (await listPendingTargets()).length;
  } catch (error) {
    log.warn(
      "drafts",
      `Could not count the drafts waiting: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return undefined;
  }
};
