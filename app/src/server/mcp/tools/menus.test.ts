import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { seedMenu } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { getLatestRevision, getMenuById } from "../../services/content";
import { db } from "../../services/database";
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
  extra: { actor, grantId: "test-grant" },
};

interface ToolResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

/** Call one tool and return its JSON-RPC answer. */
const callTool = async (
  name: string,
  args: Record<string, unknown>,
): Promise<{ result?: ToolResult; error?: unknown }> => {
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
  return JSON.parse(payload ?? body) as { result?: ToolResult };
};

/** A call's structured answer, failing the test if there was none. */
const structured = async (
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: Record<string, unknown> }> => {
  const { result } = await callTool(name, args);
  if (!result) throw new Error(`${name} returned no result`);
  return {
    isError: result.isError === true,
    data: result.structuredContent ?? {},
  };
};

const PAGE = "30000000-0000-4000-8000-000000000001";

describe("the menu tools", () => {
  let headerId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    // The actor saves as itself, so it has to be an identity the view knows.
    await db`
      INSERT INTO users (id, email, role)
      VALUES (${actor.id}, ${actor.email}, 'admin')
    `;
    headerId = await seedMenu(db, {
      name: "header",
      label: "Header",
      depth: 2,
      max: 3,
    });
    await seedMenu(db, { name: "footer", depth: 1, position: 1 });
    await db`
      INSERT INTO cms_pages (id, page_type, url, title)
      VALUES (${PAGE}, 'landing', '/about', 'About us')
    `;
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const save = (items: unknown[], baseRevisionId: string | null = null) =>
    structured("save_menu", { menu: "header", baseRevisionId, items });

  test("list_menus names each menu with its limits and state", async () => {
    const { data } = await structured("list_menus", {});

    expect(data.menus).toEqual([
      {
        id: headerId,
        name: "header",
        label: "Header",
        depth: 2,
        max: 3,
        descriptions: false,
        state: "never",
        removed: false,
      },
      expect.objectContaining({ name: "footer", depth: 1, max: null }),
    ]);
  });

  test("get_context includes the menus", async () => {
    const { data } = await structured("get_context", {});

    expect(data.menus).toEqual([
      expect.objectContaining({ name: "header", depth: 2, max: 3 }),
      expect.objectContaining({ name: "footer" }),
    ]);
  });

  test("save_menu saves a draft that get_menu reads back, and publish_menu makes it live", async () => {
    const saved = await save([
      { label: "Studio", children: [{ link: { type: "page", pageId: PAGE } }] },
    ]);
    expect(saved.isError).toBe(false);
    const revisionId = saved.data.revisionId as string;

    const read = await structured("get_menu", { menu: "header" });
    expect(read.data.menu).toMatchObject({
      name: "header",
      depth: 2,
      max: 3,
      state: "never",
      baseRevisionId: revisionId,
    });
    expect(read.data.draft).toEqual([
      { label: "Studio", children: [{ link: { type: "page", pageId: PAGE } }] },
    ]);
    expect(read.data.published).toBeNull();

    // The draft was written as the connection's identity.
    expect((await getLatestRevision("menu", headerId))?.createdBy).toBe(
      actor.id,
    );

    const published = await structured("publish_menu", { menu: "header" });
    expect(published.isError).toBe(false);
    expect(published.data).toMatchObject({ revisionId, changed: true });
    expect((await getMenuById(headerId))?.publishedRevisionId).toBe(revisionId);

    const live = await structured("get_menu", { menu: "header" });
    expect(live.data.published).toEqual(live.data.draft);
  });

  test("list_revisions lists a menu's revisions, the live one marked", async () => {
    const first = await save([{ link: { type: "page", pageId: PAGE } }]);
    await structured("publish_menu", { menu: "header" });
    const second = await save(
      [{ link: { type: "url", url: "https://example.com" }, label: "Shop" }],
      first.data.revisionId as string,
    );

    const listed = await structured("list_revisions", {
      target: "menu",
      handle: "header",
    });
    expect(listed.isError).toBe(false);
    expect(listed.data.revisions).toMatchObject([
      { id: second.data.revisionId, isLatest: true, isPublished: false },
      { id: first.data.revisionId, isLatest: false, isPublished: true },
    ]);
  });

  test("save_menu refuses a URL link without text", async () => {
    const { isError, data } = await save([
      { link: { type: "url", url: "/blog" } },
    ]);

    expect(isError).toBe(true);
    expect(data.reason).toBe("invalid");
    expect(data.issues).toEqual([
      { path: "items.0.label", message: "A link to a URL needs a label" },
    ]);
  });

  test("save_menu takes a description only on a menu whose items have one", async () => {
    const items = [
      {
        label: "About",
        description: "Who we are",
        link: { type: "page", pageId: PAGE },
      },
    ];

    const refused = await save(items);
    expect(refused.isError).toBe(true);
    expect(refused.data.issues).toEqual([
      {
        path: "items.0.description",
        message: "This menu's items don't have descriptions",
      },
    ]);

    await db`UPDATE cms_menus SET descriptions = true WHERE id = ${headerId}`;
    const saved = await save(items);
    expect(saved.isError).toBe(false);

    const read = await structured("get_menu", { menu: "header" });
    expect(read.data.menu).toMatchObject({ descriptions: true });
    expect(read.data.draft).toEqual(items);
  });

  test("save_menu refuses a tree deeper than the menu or over its cap", async () => {
    const deep = await save([
      { label: "A", children: [{ label: "B", children: [{ label: "C" }] }] },
    ]);
    expect(deep.isError).toBe(true);
    expect(deep.data.issues).toEqual([
      {
        path: "items.0.children.0.children",
        message: "This menu goes 2 levels deep at most",
      },
    ]);

    const big = await save([
      { label: "1" },
      { label: "2", children: [{ label: "3" }, { label: "4" }] },
    ]);
    expect(big.isError).toBe(true);
    expect(big.data.issues).toEqual([
      {
        path: "items",
        message: "This menu holds 3 items at most, counting every level",
      },
    ]);
    expect(await getLatestRevision("menu", headerId)).toBeNull();
  });

  test("save_menu refuses a stale base revision, and a retry writes nothing", async () => {
    const first = await save([{ label: "A" }]);
    const firstId = first.data.revisionId as string;

    const retried = await save([{ label: " A " }], firstId);
    expect(retried.data).toMatchObject({
      revisionId: firstId,
      unchanged: true,
    });

    const second = await save([{ label: "B" }], firstId);
    expect(second.isError).toBe(false);

    const stale = await save([{ label: "C" }], firstId);
    expect(stale.isError).toBe(true);
    expect(stale.data.reason).toBe("conflict");
  });

  test("the tools name an unknown menu, and publish says when there is no draft", async () => {
    const missing = await structured("get_menu", { menu: "sidebar" });
    expect(missing.isError).toBe(true);
    expect(missing.data.reason).toBe("not-found");

    const empty = await structured("publish_menu", { menu: "header" });
    expect(empty.isError).toBe(true);
    expect(empty.data.reason).toBe("no-draft");
  });

  test("discard_draft goes back to the live menu, and says when there is nothing to go back to", async () => {
    const live = [{ label: "Live", link: { type: "url", url: "/live" } }];

    await save(live);
    const unpublished = await structured("discard_draft", { menu: "header" });
    expect(unpublished.isError).toBe(true);
    expect(unpublished.data.reason).toBe("never-published");

    await structured("publish_menu", { menu: "header" });
    const base = (
      (await structured("get_menu", { menu: "header" })).data.menu as {
        baseRevisionId: string;
      }
    ).baseRevisionId;
    await save([{ label: "Draft", link: { type: "url", url: "/d" } }], base);

    const discarded = await structured("discard_draft", { menu: "header" });
    expect(discarded.isError).toBe(false);
    const read = await structured("get_menu", { menu: "header" });
    expect(read.data.menu).toMatchObject({
      state: "live",
      baseRevisionId: discarded.data.revisionId,
    });
    expect(read.data.draft).toEqual(live);

    const again = await structured("discard_draft", { menu: "header" });
    expect(again.data.reason).toBe("no-draft");

    const both = await structured("discard_draft", {
      menu: "header",
      slot: "home.hero",
    });
    expect(both.isError).toBe(true);
  });

  test("get_preview_url still previews pages only", async () => {
    const { result, error } = await callTool("get_preview_url", {
      target: "menu",
      handle: "header",
    });

    expect(error !== undefined || result?.isError === true).toBe(true);
    expect(await db`SELECT id FROM cms_preview_tokens`).toHaveLength(0);
  });
});
