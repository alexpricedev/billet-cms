import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { block, pageType, text } from "@alexpricedev/billet-cms/fields";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { seedBlockType, seedPageType } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import {
  asPageContent,
  createPage,
  createRevision,
  getLatestRevision,
  getPageById,
  updatePageSettings,
} from "../../services/content";
import { db } from "../../services/database";
import { jsonbValue } from "../../utils/sql";
import { mcpHandler } from "../index";

const actor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "priya@example.com",
  role: "admin",
};

const authInfo: AuthInfo = {
  token: "test",
  clientId: "dev",
  scopes: ["content"],
  extra: { actor, grantId: "test-grant", connector: "Claude" },
};

const hero = block(
  "hero",
  { label: "Hero" },
  { heading: text({ max: 80 }) },
  () => null,
);
const landing = pageType("landing", { allowedBlocks: [hero] });
const prose = block("prose", { label: "Prose" }, { body: text() }, () => null);
const pageHead = block(
  "pageHead",
  { label: "Page head" },
  { heading: text() },
  () => null,
);
const legacy = block(
  "legacy",
  { label: "Legacy" },
  { body: text() },
  () => null,
);
const contentPage = pageType("content", {
  allowedBlocks: [pageHead, prose],
});
const reportPage = pageType("report", {
  allowedBlocks: [hero, prose],
  limits: { hero: { max: 1, position: "top" } },
});

/** Call one tool and return its JSON-RPC result. */
const callTool = async (
  name: string,
  args: Record<string, unknown>,
): Promise<{ result?: Record<string, unknown> }> => {
  const response = await mcpHandler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    { authInfo },
  );
  const body = await response.text();
  const payload = body
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice("data: ".length);
  return JSON.parse(payload ?? body) as { result?: Record<string, unknown> };
};

describe("save_page", () => {
  beforeEach(async () => {
    await cleanupTestData(db);
    await seedBlockType(db, hero);
    await seedPageType(db, landing);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  test("marks the revision with the connected app's name", async () => {
    const created = await createPage({
      pageType: "landing",
      url: "/about",
      title: "About us",
    });
    if (!created.ok) throw new Error("create failed");
    const { result } = await callTool("save_page", {
      id: created.page.id,
      baseRevisionId: null,
      blocks: [{ type: "hero", heading: "Hi" }],
    });
    expect(result?.isError).not.toBe(true);

    const rows = (await db`
      SELECT connector FROM cms_revisions WHERE target_id = ${created.page.id}
    `) as { connector: string | null }[];
    expect(rows.at(-1)).toEqual({ connector: "Claude" });
  });

  // `cms_pages.url` going back in as the default would read as "revert the
  // move" to the save, silently throwing away an address queued for Publish.
  test("keeps a pending draft URL when the call omits settings", async () => {
    const created = await createPage({
      pageType: "landing",
      url: "/about",
      title: "About us",
    });
    if (!created.ok) throw new Error("create failed");
    const revision = await createRevision({
      targetType: "page",
      targetId: created.page.id,
      content: { blocks: [{ type: "hero", heading: "Hi" }] },
      createdBy: null,
    });
    await db`
      UPDATE cms_pages SET published_revision_id = ${revision.id}
      WHERE id = ${created.page.id}
    `;
    const drafted = await updatePageSettings({
      pageId: created.page.id,
      pageType: "landing",
      url: "/studio",
      title: "About us",
    });
    expect(drafted.ok).toBe(true);

    const latest = await getLatestRevision("page", created.page.id);
    const { result } = await callTool("save_page", {
      id: created.page.id,
      baseRevisionId: latest?.id ?? null,
      blocks: [{ type: "hero", heading: "Changed" }],
    });

    expect(result?.isError).toBeUndefined();
    if (!result) throw new Error("save_page returned no result");
    const page = (
      result.structuredContent as {
        page: { url: string; draftUrl: string | null };
      }
    ).page;
    expect(page.url).toBe("/about");
    expect(page.draftUrl).toBe("/studio");

    const stored = await getPageById(created.page.id);
    expect(stored?.url).toBe("/about");
    expect(stored?.draftUrl).toBe("/studio");
  });

  // A drafted title lives in the revision, so a later save that omits settings
  // has to start from it rather than from the page's live one.
  test("drafts a live page's title, and keeps it when a later call omits settings", async () => {
    const created = await createPage({
      pageType: "landing",
      url: "/about",
      title: "About us",
    });
    if (!created.ok) throw new Error("create failed");
    const { id } = created.page;
    const save = async (args: Record<string, unknown>) => {
      const latest = await getLatestRevision("page", id);
      const { result } = await callTool("save_page", {
        id,
        baseRevisionId: latest?.id ?? null,
        ...args,
      });
      expect(result?.isError).toBeUndefined();
      return result?.structuredContent;
    };
    await save({ blocks: [] });
    await callTool("publish_page", { id });

    await save({ settings: { title: "Our studio" } });
    await save({ blocks: [{ type: "hero", heading: "Changed" }] });
    expect(
      await save({ blocks: [{ type: "hero", heading: "Changed" }] }),
    ).toMatchObject({ unchanged: true });
    expect((await getPageById(id))?.title).toBe("About us");

    const read = await callTool("get_page", { id });
    expect(read.result?.structuredContent).toMatchObject({
      page: { title: "Our studio", live: { title: "About us" } },
    });

    const published = await callTool("publish_page", { id });
    expect(published.result?.structuredContent).toMatchObject({
      page: { title: "Our studio" },
    });
    expect((await getPageById(id))?.title).toBe("Our studio");
  });

  // A social image is a media id, taken from list_media. The tool names a
  // missing upload itself rather than letting the foreign key turn a bad id
  // into a 500, and the write layer refuses it a second time either way.
  test("saves a social image id that names an upload, and refuses one that doesn't", async () => {
    const created = await createPage({
      pageType: "landing",
      url: "/about",
      title: "About us",
    });
    if (!created.ok) throw new Error("create failed");
    const revision = await createRevision({
      targetType: "page",
      targetId: created.page.id,
      content: { blocks: [] },
      createdBy: null,
    });

    const mediaRows = (await db`
      INSERT INTO cms_media
        (object_key, content_type, byte_size, width, height, alt, variants)
      VALUES ('media/social/original.webp', 'image/webp', 10, 1200, 630,
              'Social image', ${jsonbValue([])})
      RETURNING id
    `) as { id: string }[];
    const mediaId = mediaRows[0].id;

    const good = await callTool("save_page", {
      id: created.page.id,
      baseRevisionId: revision.id,
      settings: { socialImageId: mediaId },
      blocks: [],
    });
    expect(good.result?.isError).toBeUndefined();
    expect((await getPageById(created.page.id))?.socialImageId).toBe(mediaId);

    const latest = await getLatestRevision("page", created.page.id);
    const bad = await callTool("save_page", {
      id: created.page.id,
      baseRevisionId: latest?.id ?? null,
      settings: { socialImageId: "00000000-0000-4000-8000-000000000099" },
      blocks: [],
    });
    expect(bad.result?.isError).toBe(true);
    expect(JSON.stringify(bad.result)).toContain("No media");
  });

  // A loader making a site's pages creates each one, then saves its blocks
  // from no revision at all, then publishes.
  test("create_page makes an empty page that save_page and publish_page fill", async () => {
    const { result } = await callTool("create_page", {
      pageType: "landing",
      url: "/about",
      title: "About us",
      seoDescription: "Who we are.",
    });
    expect(result?.isError).toBeUndefined();
    if (!result) throw new Error("create_page returned no result");
    const { page } = result.structuredContent as {
      page: { id: string; url: string };
    };
    expect(page.url).toBe("/about");
    const stored = await getPageById(page.id);
    expect(stored?.seoDescription).toBe("Who we are.");
    expect(stored?.publishedRevisionId).toBeNull();

    const saved = await callTool("save_page", {
      id: page.id,
      baseRevisionId: null,
      blocks: [{ type: "hero", heading: "Hi" }],
    });
    expect(saved.result?.isError).toBeUndefined();
    if (!saved.result) throw new Error("save_page returned no result");
    const { revisionId } = saved.result.structuredContent as {
      revisionId: string;
    };
    const published = await callTool("publish_page", {
      id: page.id,
      revisionId,
    });
    expect(published.result?.isError).toBeUndefined();
    expect((await getPageById(page.id))?.publishedRevisionId).toBe(revisionId);
  });

  test("create_page refuses a taken URL and a page type the site never published", async () => {
    await createPage({ pageType: "landing", url: "/about", title: "About" });

    const taken = await callTool("create_page", {
      pageType: "landing",
      url: "/about",
      title: "Another",
    });
    expect(taken.result?.isError).toBe(true);
    expect(JSON.stringify(taken.result)).toContain("/about");

    const unknown = await callTool("create_page", {
      pageType: "nope",
      url: "/new",
      title: "New",
    });
    expect(unknown.result?.isError).toBe(true);
    expect(JSON.stringify(unknown.result)).toContain(
      '\\"nope\\" is not published',
    );
  });

  // An agent sees the tree the Pages screen shows, and reorders it the same way.
  test("list_pages gives the tree's order and parents, and move_page reorders siblings", async () => {
    for (const [url, title] of [
      ["/", "Home"],
      ["/zebra", "Zebra"],
      ["/apple", "Apple"],
      ["/apple/pie", "Pie"],
    ])
      await createPage({ pageType: "landing", url, title });

    const list = async (args: Record<string, unknown> = {}) => {
      const { result } = await callTool("list_pages", args);
      if (!result) throw new Error("list_pages returned no result");
      return (
        result.structuredContent as {
          pages: { url: string; parent: string | null }[];
        }
      ).pages;
    };

    expect(await list()).toEqual([
      expect.objectContaining({ url: "/", parent: null }),
      expect.objectContaining({ url: "/apple", parent: null }),
      expect.objectContaining({ url: "/apple/pie", parent: "/apple" }),
      expect.objectContaining({ url: "/zebra", parent: null }),
    ]);
    expect((await list({ under: "/apple" })).map((p) => p.url)).toEqual([
      "/apple/pie",
    ]);

    const moved = await callTool("move_page", {
      url: "/zebra",
      direction: "up",
    });
    expect(moved.result?.isError).toBeUndefined();
    expect((await list()).map((p) => p.url)).toEqual([
      "/",
      "/zebra",
      "/apple",
      "/apple/pie",
    ]);

    const first = await callTool("move_page", {
      url: "/zebra",
      direction: "up",
    });
    expect(first.result?.isError).toBe(true);
    expect(JSON.stringify(first.result)).toContain("already first");
  });

  // Changing a page's type: the old type's blocks are carried back unless the
  // call names their base-revision indexes in removedBlockIndexes.
  const seedTypeChange = async () => {
    await seedBlockType(db, prose);
    await seedBlockType(db, pageHead);
    await seedPageType(db, contentPage);
    await seedPageType(db, reportPage);
    const created = await createPage({
      pageType: "content",
      url: "/bng-pricing-report",
      title: "Pricing report",
    });
    if (!created.ok) throw new Error("create failed");
    const base = await createRevision({
      targetType: "page",
      targetId: created.page.id,
      content: {
        blocks: [
          { type: "pageHead", heading: "Pricing report" },
          { type: "prose", body: "Words" },
        ],
      },
      createdBy: null,
    });
    return { pageId: created.page.id, base };
  };

  test("drops base-revision blocks named in removedBlockIndexes on a type change", async () => {
    const { pageId, base } = await seedTypeChange();

    const saved = await callTool("save_page", {
      id: pageId,
      baseRevisionId: base.id,
      settings: { pageType: "report" },
      blocks: [
        { type: "hero", heading: "Hi" },
        { type: "prose", body: "Words" },
      ],
      removedBlockIndexes: [0],
    });
    expect(saved.result?.isError).toBeUndefined();
    if (!saved.result) throw new Error("save_page returned no result");
    const { revisionId } = saved.result.structuredContent as {
      revisionId: string;
    };

    const latest = await getLatestRevision("page", pageId);
    expect(latest?.id).toBe(revisionId);
    expect(asPageContent(latest?.content ?? {}).blocks).toEqual([
      { type: "hero", heading: "Hi" },
      { type: "prose", body: "Words" },
    ]);

    const published = await callTool("publish_page", {
      id: pageId,
      revisionId,
    });
    expect(published.result?.isError).toBeUndefined();
    expect((await getPageById(pageId))?.publishedRevisionId).toBe(revisionId);
  });

  test("carries not-allowed blocks back when removedBlockIndexes is omitted", async () => {
    const { pageId, base } = await seedTypeChange();

    const saved = await callTool("save_page", {
      id: pageId,
      baseRevisionId: base.id,
      settings: { pageType: "report" },
      blocks: [
        { type: "hero", heading: "Hi" },
        { type: "prose", body: "Words" },
      ],
    });
    expect(saved.result?.isError).toBeUndefined();
    if (!saved.result) throw new Error("save_page returned no result");
    const { revisionId } = saved.result.structuredContent as {
      revisionId: string;
    };

    const latest = await getLatestRevision("page", pageId);
    expect(asPageContent(latest?.content ?? {}).blocks).toEqual([
      { type: "pageHead", heading: "Pricing report" },
      { type: "hero", heading: "Hi" },
      { type: "prose", body: "Words" },
    ]);

    const published = await callTool("publish_page", {
      id: pageId,
      revisionId,
    });
    expect(published.result?.isError).toBe(true);
    expect(JSON.stringify(published.result)).toContain("has to be first");
  });

  test("ignores removedBlockIndexes that name an allowed block or are out of range", async () => {
    const { pageId, base } = await seedTypeChange();

    const saved = await callTool("save_page", {
      id: pageId,
      baseRevisionId: base.id,
      settings: { pageType: "report" },
      blocks: [
        { type: "hero", heading: "Hi" },
        { type: "prose", body: "Words" },
      ],
      removedBlockIndexes: [1, 99],
    });
    expect(saved.result?.isError).toBeUndefined();

    const latest = await getLatestRevision("page", pageId);
    expect(asPageContent(latest?.content ?? {}).blocks).toEqual([
      { type: "pageHead", heading: "Pricing report" },
      { type: "hero", heading: "Hi" },
      { type: "prose", body: "Words" },
    ]);
  });

  test("refuses removedBlockIndexes when blocks are omitted", async () => {
    const { pageId, base } = await seedTypeChange();

    const saved = await callTool("save_page", {
      id: pageId,
      baseRevisionId: base.id,
      settings: { pageType: "report" },
      removedBlockIndexes: [0],
    });
    expect(saved.result?.isError).toBe(true);
    expect(JSON.stringify(saved.result)).toContain(
      "removedBlockIndexes only applies with blocks",
    );
    expect(await getLatestRevision("page", pageId)).toMatchObject({
      id: base.id,
    });
  });

  test("drops a block whose type was removed with removedBlockIndexes", async () => {
    await seedBlockType(db, legacy);
    const created = await createPage({
      pageType: "landing",
      url: "/legacy-page",
      title: "Legacy page",
    });
    if (!created.ok) throw new Error("create failed");
    const base = await createRevision({
      targetType: "page",
      targetId: created.page.id,
      content: {
        blocks: [
          { type: "legacy", body: "Old" },
          { type: "hero", heading: "Hi" },
        ],
      },
      createdBy: null,
    });
    await db`
      UPDATE cms_block_types SET removed_at = now() WHERE name = 'legacy'
    `;

    const saved = await callTool("save_page", {
      id: created.page.id,
      baseRevisionId: base.id,
      blocks: [{ type: "hero", heading: "Hi" }],
      removedBlockIndexes: [0],
    });
    expect(saved.result?.isError).toBeUndefined();
    if (!saved.result) throw new Error("save_page returned no result");
    const { revisionId } = saved.result.structuredContent as {
      revisionId: string;
    };

    const latest = await getLatestRevision("page", created.page.id);
    expect(asPageContent(latest?.content ?? {}).blocks).toEqual([
      { type: "hero", heading: "Hi" },
    ]);

    const published = await callTool("publish_page", {
      id: created.page.id,
      revisionId,
    });
    expect(published.result?.isError).toBeUndefined();
    expect((await getPageById(created.page.id))?.publishedRevisionId).toBe(
      revisionId,
    );
  });

  // A slot belongs to no page, so there is no site path to open its draft on.
  test("get_preview_url refuses a slot", async () => {
    const { result } = await callTool("get_preview_url", {
      target: "slot",
      handle: "site.footer",
    });

    expect(result?.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("Slots have no preview");
    expect(await db`SELECT id FROM cms_preview_tokens`).toHaveLength(0);
  });
});
