import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { MenuItem } from "@alexpricedev/billet-cms/fields";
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
  getLatestRevision,
  getMenuById,
  listMenuHistory,
  listMenuStates,
  listMenus,
  publishMenu,
  restoreMenuRevision,
  saveMenuDraft,
} from "./index";

const contentVersion = async (): Promise<number> => {
  const rows = (await db`
    SELECT content_version FROM cms_meta WHERE id = 1
  `) as { content_version: string }[];
  return Number(rows[0].content_version);
};

const seedPage = async (url: string, title: string): Promise<string> => {
  const rows = (await db`
    INSERT INTO cms_pages (page_type, url, title)
    VALUES ('landing', ${url}, ${title})
    RETURNING id
  `) as { id: string }[];
  return rows[0].id;
};

describe("menus", () => {
  let menuId: string;
  let editorId: string;
  let aboutId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    menuId = await seedMenu(db, { name: "header", depth: 2, max: 4 });
    editorId = (await seedIdentity(db, "editor@example.com")).id;
    aboutId = await seedPage("/about", "About us");
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const latestId = async () =>
    (await getLatestRevision("menu", menuId))?.id ?? null;

  const draft = async (items: MenuItem[]) => {
    const result = await saveMenuDraft({
      menuId,
      content: { items },
      baseRevisionId: await latestId(),
      actorId: editorId,
    });
    if (!result.ok) throw new Error(`draft failed: ${JSON.stringify(result)}`);
    return result.revision;
  };

  describe("listing", () => {
    test("lists menus in the site's order with whether each is live", async () => {
      const footerId = await seedMenu(db, { name: "footer", position: -1 });
      await draft([{ label: "Home", link: { type: "url", url: "/" } }]);

      const menus = await listMenus();
      expect(menus.map((menu) => menu.name)).toEqual(["footer", "header"]);
      expect(menus[1]).toMatchObject({ depth: 2, maxItems: 4 });

      const states = await listMenuStates();
      expect(states.get(footerId)).toEqual({ kind: "never" });
      expect(states.get(menuId)).toEqual({ kind: "never" });

      await publishMenu({ menuId });
      expect((await listMenuStates()).get(menuId)).toEqual({ kind: "live" });

      await draft([{ label: "Start", link: { type: "url", url: "/" } }]);
      expect((await listMenuStates()).get(menuId)?.kind).toBe("draft");
    });
  });

  describe("saving a draft", () => {
    test("saves a tree, trimming labels and dropping blank ones", async () => {
      const revision = await draft([
        {
          label: "  Studio ",
          children: [{ label: " ", link: { type: "page", pageId: aboutId } }],
        },
      ]);

      expect(revision.targetType).toBe("menu");
      expect(revision.createdBy).toBe(editorId);
      expect(revision.content).toEqual({
        items: [
          {
            label: "Studio",
            children: [{ link: { type: "page", pageId: aboutId } }],
          },
        ],
      });
    });

    test("refuses a URL link without words, with the schema's message at its path", async () => {
      const result = await saveMenuDraft({
        menuId,
        content: { items: [{ link: { type: "url", url: "/blog" } }] },
        baseRevisionId: null,
        actorId: editorId,
      });

      expect(result).toEqual({
        ok: false,
        reason: "invalid",
        issues: [
          { path: "items.0.label", message: "A link to a URL needs a label" },
        ],
      });
      expect(await latestId()).toBeNull();
    });

    test("refuses a tree deeper than the menu, or bigger than its cap", async () => {
      const deep = await saveMenuDraft({
        menuId,
        content: {
          items: [
            {
              label: "A",
              children: [{ label: "B", children: [{ label: "C" }] }],
            },
          ],
        },
        baseRevisionId: null,
        actorId: editorId,
      });
      expect(!deep.ok && deep.reason === "invalid" && deep.issues).toEqual([
        {
          path: "items.0.children.0.children",
          message: "This menu goes 2 levels deep at most",
        },
      ]);

      const big = await saveMenuDraft({
        menuId,
        content: {
          items: ["1", "2", "3", "4", "5"].map((label) => ({ label })),
        },
        baseRevisionId: null,
        actorId: editorId,
      });
      expect(!big.ok && big.reason === "invalid" && big.issues).toEqual([
        {
          path: "items",
          message: "This menu holds 4 items at most, counting every level",
        },
      ]);
    });

    test("names a bad URL and an unchosen page the way a link field does", async () => {
      const result = await saveMenuDraft({
        menuId,
        content: {
          items: [
            { label: "Blog", link: { type: "url", url: "blog" } },
            { link: { type: "page", pageId: "" } },
          ],
        },
        baseRevisionId: null,
        actorId: editorId,
      });

      expect(
        !result.ok && result.reason === "invalid" && result.issues,
      ).toEqual([
        {
          path: "items.0.link.url",
          message: "Enter a full URL, starting with https://",
        },
        { path: "items.1.link.pageId", message: "Choose a page." },
      ]);
    });

    test("refuses a save based on anything but the newest revision", async () => {
      const first = await draft([{ label: "A" }]);
      await draft([{ label: "B" }]);

      const result = await saveMenuDraft({
        menuId,
        content: { items: [{ label: "C" }] },
        baseRevisionId: first.id,
        actorId: editorId,
      });

      expect(result.ok).toBe(false);
      if (result.ok || result.reason !== "conflict") return;
      expect(result.newer.revisionId).toBe((await latestId()) as string);
      expect(result.newer.authorEmail).toBe("editor@example.com");
    });

    test("refuses to write to a menu the site no longer declares", async () => {
      const goneId = await seedMenu(db, { name: "old", removed: true });

      await expect(
        saveMenuDraft({
          menuId: goneId,
          content: { items: [] },
          baseRevisionId: null,
          actorId: editorId,
        }),
      ).rejects.toThrow("no longer declared");
    });
  });

  describe("publishing", () => {
    test("publishes the newest draft and bumps the content version", async () => {
      const revision = await draft([{ label: "Live" }]);
      const before = await contentVersion();

      const result = await publishMenu({ menuId });

      expect(result).toEqual({
        ok: true,
        revisionId: revision.id,
        contentVersion: before + 1,
        changed: true,
      });
      expect((await getMenuById(menuId))?.publishedRevisionId).toBe(
        revision.id,
      );
    });

    test("re-publishing the live revision changes nothing", async () => {
      await draft([{ label: "Live" }]);
      await publishMenu({ menuId });
      const before = await contentVersion();

      const again = await publishMenu({ menuId });

      expect(again.ok && again.changed).toBe(false);
      expect(await contentVersion()).toBe(before);
    });

    test("says there is nothing to publish, and refuses a stale one", async () => {
      expect(await publishMenu({ menuId })).toEqual({
        ok: false,
        reason: "no-draft",
      });

      const seen = await draft([{ label: "Seen" }]);
      const newer = await draft([{ label: "Newer" }]);
      expect(
        await publishMenu({
          menuId,
          revisionId: seen.id,
          requireLatest: true,
        }),
      ).toEqual({ ok: false, reason: "stale", latestRevisionId: newer.id });
    });

    test("refuses a draft a deploy has made too deep since it was saved", async () => {
      await draft([{ label: "A", children: [{ label: "B" }] }]);
      await db`UPDATE cms_menus SET depth = 1 WHERE id = ${menuId}`;

      const result = await publishMenu({ menuId });

      expect(result).toEqual({
        ok: false,
        reason: "invalid",
        issues: [
          {
            path: "items.0.children",
            message: "This menu has one level: its items cannot hold others",
          },
        ],
      });
      expect((await getMenuById(menuId))?.publishedRevisionId).toBeNull();
    });
  });

  describe("history and restore", () => {
    test("lists revisions newest first, marking the live one and the draft", async () => {
      const live = await draft([
        { link: { type: "page", pageId: aboutId } },
        { label: "Contact", link: { type: "url", url: "/contact" } },
      ]);
      await publishMenu({ menuId });
      const newest = await draft([{ label: "Work" }]);

      const menu = await getMenuById(menuId);
      if (!menu) throw new Error("menu missing");
      const page = await listMenuHistory(menu);

      expect(page.hasOlder).toBe(false);
      expect(page.revisions.map((revision) => revision.id)).toEqual([
        newest.id,
        live.id,
      ]);
      expect(page.revisions[0]).toMatchObject({
        isDraft: true,
        isPublished: false,
        excerpt: "Work",
        authorEmail: "editor@example.com",
      });
      // A page link with no words of its own reads as the page's title.
      expect(page.revisions[1]).toMatchObject({
        isPublished: true,
        excerpt: "About us · Contact",
      });
    });

    test("restores an old revision as a new draft, leaving the live one", async () => {
      const old = await draft([{ label: "Old" }]);
      await publishMenu({ menuId });
      await draft([{ label: "New" }]);

      const result = await restoreMenuRevision({
        menuId,
        revisionId: old.id,
        actorId: editorId,
      });

      expect(result.ok).toBe(true);
      const latest = await getLatestRevision("menu", menuId);
      expect(latest?.content).toEqual({ items: [{ label: "Old" }] });
      expect(latest?.id).not.toBe(old.id);
      expect((await getMenuById(menuId))?.publishedRevisionId).toBe(old.id);

      const menu = await getMenuById(menuId);
      if (!menu) throw new Error("menu missing");
      const history = await listMenuHistory(menu);
      expect(history.revisions[0].restoredFromAt).toEqual(old.createdAt);
    });

    test("won't restore another target's revision", async () => {
      const otherId = await seedMenu(db, { name: "footer" });
      const theirs = await saveMenuDraft({
        menuId: otherId,
        content: { items: [{ label: "Theirs" }] },
        baseRevisionId: null,
        actorId: editorId,
      });
      if (!theirs.ok) throw new Error("seed failed");

      expect(
        await restoreMenuRevision({
          menuId,
          revisionId: theirs.revision.id,
          actorId: editorId,
        }),
      ).toEqual({ ok: false, reason: "not-found" });
    });
  });
});
