/**
 * Discarding a draft: going back to what is live.
 *
 * A draft is every revision newer than the published one, so there is nothing
 * to delete without rewriting history. Instead the published revision is
 * copied into a fresh one, as a restore does, and the published pointer moves
 * to the copy in the same transaction. The newest revision is then the live
 * one, so the editor opens on what the site shows and has nothing to publish,
 * and the revisions that were discarded stay in History, where one can be
 * restored.
 *
 * The site's content does not change — the copy holds the same words — so
 * `content_version` is left alone unless the caller's own step needs it.
 */
import type { SQL } from "bun";
import { db } from "../database";
import {
  createRevision,
  getLatestRevision,
  getRevisionById,
  type RevisionRecord,
  type RevisionTargetType,
} from "./revisions";

export type DiscardDraftResult =
  | { ok: true; revision: RevisionRecord }
  /** Nothing is live, so there is nothing to go back to. */
  | { ok: false; reason: "never-published" }
  /** The newest revision is already the live one. */
  | { ok: false; reason: "no-draft" }
  /** Someone saved after the revision the caller named. */
  | { ok: false; reason: "stale" };

const TABLES: Record<RevisionTargetType, string> = {
  page: "cms_pages",
  slot: "cms_slots",
  record: "cms_records",
  menu: "cms_menus",
};

export interface DiscardDraftInput {
  targetType: RevisionTargetType;
  targetId: string;
  /** The identity discarding, for the copy's `created_by`. */
  actorId: string | null;
  /**
   * The draft the editor was shown. A newer one is refused as stale; compared
   * under the row lock, so a save landing at the same moment isn't thrown away.
   */
  expectedRevisionId?: string;
  /**
   * What else the target keeps outside its revisions and has to put back (a
   * page's queued address, a record's title), run under the same row lock
   * with the published revision.
   */
  also?: (tx: SQL, published: RevisionRecord) => Promise<void>;
  /**
   * A draft the target keeps outside its revisions (a page's queued address)
   * while the newest revision is already live: drop it and answer true.
   */
  pending?: (tx: SQL) => Promise<boolean>;
}

/**
 * Discard a target's draft. The row is locked first, so a save or a publish
 * landing at the same moment either comes before, and is discarded with the
 * rest, or after, and is a new draft on top of the copy.
 */
export const discardDraft = async (
  input: DiscardDraftInput,
): Promise<DiscardDraftResult> =>
  await db.begin(async (tx) => {
    const table = TABLES[input.targetType];
    const locked = (await tx.unsafe(
      `SELECT published_revision_id FROM ${table} WHERE id = $1 FOR UPDATE`,
      [input.targetId],
    )) as { published_revision_id: string | null }[];
    if (locked.length === 0) {
      throw new Error(`${input.targetType} ${input.targetId} not found`);
    }

    const latest = await getLatestRevision(
      input.targetType,
      input.targetId,
      tx,
    );
    const expected = input.expectedRevisionId;
    if (expected && latest?.id !== expected) {
      return { ok: false as const, reason: "stale" as const };
    }

    const publishedId = locked[0].published_revision_id;
    const published = publishedId
      ? await getRevisionById(publishedId, tx)
      : null;
    if (!published) {
      return { ok: false as const, reason: "never-published" as const };
    }

    if (latest?.id === published.id) {
      return (await input.pending?.(tx))
        ? { ok: true as const, revision: published }
        : { ok: false as const, reason: "no-draft" as const };
    }

    const revision = await createRevision(
      {
        targetType: input.targetType,
        targetId: input.targetId,
        content: published.content,
        createdBy: input.actorId,
        restoredFrom: published.id,
      },
      tx,
    );
    await tx.unsafe(
      `UPDATE ${table}
       SET published_revision_id = $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2`,
      [revision.id, input.targetId],
    );
    await input.also?.(tx, published);

    return { ok: true as const, revision };
  });

/** Discard a slot's or a menu's draft: nothing of theirs lives outside revisions. */
export const discardSlotDraft = (input: {
  slotId: string;
  actorId: string | null;
  expectedRevisionId?: string;
}): Promise<DiscardDraftResult> =>
  discardDraft({
    targetType: "slot",
    targetId: input.slotId,
    actorId: input.actorId,
    expectedRevisionId: input.expectedRevisionId,
  });

export const discardMenuDraft = (input: {
  menuId: string;
  actorId: string | null;
  expectedRevisionId?: string;
}): Promise<DiscardDraftResult> =>
  discardDraft({
    targetType: "menu",
    targetId: input.menuId,
    actorId: input.actorId,
    expectedRevisionId: input.expectedRevisionId,
  });

/**
 * Discard a page's draft: its blocks and fields go back to the live revision,
 * and an address change queued for the next publish is dropped with them. The
 * title and the other settings go back too: the page row still holds the live
 * ones, and the draft's were in the revision this replaces.
 */
export const discardPageDraft = (input: {
  pageId: string;
  actorId: string | null;
  expectedRevisionId?: string;
}): Promise<DiscardDraftResult> => {
  const dropDraftUrl = async (tx: SQL): Promise<boolean> => {
    const rows = await tx`
      UPDATE cms_pages SET draft_url = NULL
      WHERE id = ${input.pageId} AND draft_url IS NOT NULL
      RETURNING id
    `;
    return rows.length > 0;
  };
  return discardDraft({
    targetType: "page",
    targetId: input.pageId,
    actorId: input.actorId,
    expectedRevisionId: input.expectedRevisionId,
    also: async (tx) => {
      await dropDraftUrl(tx);
    },
    pending: dropDraftUrl,
  });
};
