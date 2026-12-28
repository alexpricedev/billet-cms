import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { seedMenu } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

import { db } from "../database";
import {
  type CollectionRecord,
  createRevision,
  discardMenuDraft,
  discardPageDraft,
  discardRecordDraft,
  getLatestRevision,
  getMenuById,
  listMenuHistory,
  type RevisionTargetType,
} from "./index";

const contentVersion = async (): Promise<number> => {
  const rows = (await db`
    SELECT content_version FROM cms_meta WHERE id = 1
  `) as { content_version: string }[];
  return Number(rows[0].content_version);
};

describe("discarding a draft", () => {
  let editorId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    editorId = (await seedIdentity(db, "editor@example.com")).id;
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  /** A revision, made live when asked, the way a save and a publish leave it. */
  const revise = async (
    targetType: RevisionTargetType,
    table: string,
    targetId: string,
    content: Record<string, unknown>,
    live = false,
  ): Promise<string> => {
    const revision = await createRevision({
      targetType,
      targetId,
      content,
      createdBy: editorId,
    });
    if (live) {
      await db.unsafe(
        `UPDATE ${table} SET published_revision_id = $1 WHERE id = $2`,
        [revision.id, targetId],
      );
    }
    return revision.id;
  };

  const link = (label: string) => ({
    label,
    link: { type: "url", url: "/x" },
  });

  test("goes back to the live content, keeps the draft in history and leaves the site alone", async () => {
    const menuId = await seedMenu(db, { name: "header" });
    const liveId = await revise(
      "menu",
      "cms_menus",
      menuId,
      { items: [link("Live")] },
      true,
    );
    const draftId = await revise("menu", "cms_menus", menuId, {
      items: [link("Draft")],
    });
    const before = await contentVersion();

    const result = await discardMenuDraft({ menuId, actorId: editorId });
    if (!result.ok) throw new Error("expected the discard to land");

    // The newest revision is a copy of the live one, and it is what is live.
    const latest = await getLatestRevision("menu", menuId);
    const menu = await getMenuById(menuId);
    expect(latest?.id).toBe(result.revision.id);
    expect(latest?.content).toEqual({ items: [link("Live")] });
    expect(menu?.publishedRevisionId).toBe(result.revision.id);
    expect(await contentVersion()).toBe(before);

    // Nothing was deleted: the draft is still there to restore.
    if (!menu) throw new Error("missing menu");
    const history = await listMenuHistory(menu);
    expect(history.revisions.map((revision) => revision.id)).toEqual([
      result.revision.id,
      draftId,
      liveId,
    ]);
    expect(history.revisions[0].restoredFromAt).not.toBeNull();

    // Once discarded there is nothing left to discard.
    expect(await discardMenuDraft({ menuId, actorId: editorId })).toEqual({
      ok: false,
      reason: "no-draft",
    });
  });

  test("refuses a draft newer than the one the editor was shown", async () => {
    const menuId = await seedMenu(db, { name: "header" });
    const save = (label: string, live = false) =>
      revise("menu", "cms_menus", menuId, { items: [link(label)] }, live);
    await save("Live", true);
    const shown = await save("Shown");
    const newer = await save("Newer");

    const discard = (expectedRevisionId: string) =>
      discardMenuDraft({ menuId, actorId: editorId, expectedRevisionId });
    expect(await discard(shown)).toEqual({ ok: false, reason: "stale" });
    expect((await getLatestRevision("menu", menuId))?.id).toBe(newer);
    expect((await discard(newer)).ok).toBe(true);
  });

  test("refuses when nothing is live, leaving the draft as it is", async () => {
    const menuId = await seedMenu(db, { name: "header" });
    const draftId = await revise("menu", "cms_menus", menuId, {
      items: [link("Draft")],
    });

    expect(await discardMenuDraft({ menuId, actorId: editorId })).toEqual({
      ok: false,
      reason: "never-published",
    });
    expect((await getLatestRevision("menu", menuId))?.id).toBe(draftId);
  });

  test("a page also drops its queued address, with or without a content draft", async () => {
    const [page] = (await db`
      INSERT INTO cms_pages (page_type, url, title, draft_url)
      VALUES ('landing', '/about', 'About', '/about-us')
      RETURNING id
    `) as { id: string }[];
    const liveId = await revise(
      "page",
      "cms_pages",
      page.id,
      { blocks: [] },
      true,
    );
    const draftUrl = async () =>
      (
        (await db`SELECT draft_url FROM cms_pages WHERE id = ${page.id}`) as {
          draft_url: string | null;
        }[]
      )[0].draft_url;

    // Only the address is pending: no copy is needed to be back on live.
    const addressOnly = await discardPageDraft({
      pageId: page.id,
      actorId: editorId,
    });
    expect(addressOnly.ok && addressOnly.revision.id).toBe(liveId);
    expect(await draftUrl()).toBeNull();

    await db`UPDATE cms_pages SET draft_url = '/about-us' WHERE id = ${page.id}`;
    await revise("page", "cms_pages", page.id, {
      blocks: [{ type: "text", content: {} }],
    });
    const both = await discardPageDraft({ pageId: page.id, actorId: editorId });
    expect(both.ok).toBe(true);
    expect((await getLatestRevision("page", page.id))?.content).toEqual({
      blocks: [],
    });
    expect(await draftUrl()).toBeNull();
  });

  test("a record's title in the list goes back with its fields", async () => {
    const [record] = (await db`
      INSERT INTO cms_records (collection, title, position)
      VALUES ('people', 'Draft name', 1)
      RETURNING id
    `) as { id: string }[];
    await revise(
      "record",
      "cms_records",
      record.id,
      { name: "Live name" },
      true,
    );
    await revise("record", "cms_records", record.id, { name: "Draft name" });

    const result = await discardRecordDraft({
      collection: { name: "people", titleField: "name" } as CollectionRecord,
      recordId: record.id,
      actorId: editorId,
    });

    expect(result.ok).toBe(true);
    const [row] = (await db`
      SELECT title FROM cms_records WHERE id = ${record.id}
    `) as { title: string }[];
    expect(row.title).toBe("Live name");
  });
});
