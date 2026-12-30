/**
 * The drafts-only scope, driven as an app would: registered, approved on the
 * consent screen, its code exchanged, then called over `/mcp`.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import { block, pageType, text } from "@alexpricedev/billet-cms/fields";
import { createCmsPages } from "@alexpricedev/billet-cms/server";
import { PROTOCOL_VERSION_META_KEY } from "@modelcontextprotocol/server";
import { createBunRequest } from "../test-utils/bun-request";
import { seedBlockType, seedPageType } from "../test-utils/content";
import { testDatabase } from "../test-utils/database";
import { cleanupTestData, seedIdentity } from "../test-utils/helpers";

const connection = testDatabase();

mock.module("../services/database", () => ({
  get db() {
    return connection;
  },
  closeDatabase: async () => {},
}));

import { clearRateLimitLog } from "../middleware/rate-limit";
import { mcpRoutes } from "../routes/mcp";
import { createCsrfToken } from "../services/csrf";
import { db } from "../services/database";
import { createAuthenticatedSession } from "../services/sessions";
import { registerClient } from "./oauth/clients";
import { canUseTool, TOOL_ACCESS } from "./scopes";

const ORIGIN = process.env.APP_URL as string;
const REDIRECT = "http://localhost:9999/callback";
const VERIFIER = "v".repeat(64);
const originalMcpEnabled = process.env.MCP_ENABLED;
const originalVideoUploads = process.env.VIDEO_UPLOADS_ENABLED;

type Data = Record<string, unknown>;

let clientId: string;
let identityId: string;
let session: string;

const hero = block("hero", { label: "Hero" }, { heading: text() }, () => null);

/** A new registration with the same name, which is a client of its own. */
const registerAgain = async (): Promise<void> => {
  const result = await registerClient({
    client_name: "Night job",
    redirect_uris: [REDIRECT],
  });
  if (!result.ok) throw new Error(result.description);
  clientId = result.client.clientId;
};

beforeEach(async () => {
  process.env.MCP_ENABLED = "true";
  // The video tools are listed only with uploads on, and need a scope each.
  process.env.VIDEO_UPLOADS_ENABLED = "true";
  clearRateLimitLog();
  await cleanupTestData(db);
  identityId = (await seedIdentity(db, "editor@example.com")).id;
  session = await createAuthenticatedSession(identityId);
  await registerAgain();
  await seedBlockType(db, hero);
  await seedPageType(db, pageType("landing", { allowedBlocks: [hero] }));
  await seedPageType(
    db,
    pageType("blog", { allowedBlocks: [hero], children: { order: "newest" } }),
  );
  await seedPageType(
    db,
    pageType("manual", {
      allowedBlocks: [hero],
      children: { order: "manual" },
    }),
  );
});

afterAll(async () => {
  await connection.end();
  if (originalMcpEnabled === undefined) delete process.env.MCP_ENABLED;
  else process.env.MCP_ENABLED = originalMcpEnabled;
  if (originalVideoUploads === undefined)
    delete process.env.VIDEO_UPLOADS_ENABLED;
  else process.env.VIDEO_UPLOADS_ENABLED = originalVideoUploads;
  mock.restore();
});

/** Open the consent screen for a requested scope. */
const consentPage = async (requested?: string): Promise<string> => {
  const url = new URL("/mcp/authorize", ORIGIN);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
    code_challenge_method: "S256",
    ...(requested === undefined ? {} : { scope: requested }),
  }).toString();
  const response = await mcpRoutes["/mcp/authorize"](
    createBunRequest(url.href, {
      headers: { cookie: `cms_session=${session}` },
    }),
  );
  return response.text();
};

/** Press Allow with one choice picked. */
const approve = async (html: string, scope?: string): Promise<Response> => {
  const request = html.match(/name="request" value="([^"]+)"/)?.[1] as string;
  return mcpRoutes["/mcp/authorize"](
    createBunRequest(`${ORIGIN}/mcp/authorize`, {
      method: "POST",
      headers: {
        cookie: `cms_session=${session}`,
        origin: ORIGIN,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        _csrf: await createCsrfToken(session, "POST", "/mcp/authorize"),
        request,
        decision: "approve",
        ...(scope === undefined ? {} : { scope }),
      }).toString(),
    }),
  );
};

/** The whole connection: consent, code, tokens. */
const connect = async (scope: string): Promise<Data> => {
  const approved = await approve(await consentPage("content"), scope);
  const code = new URL(
    approved.headers.get("location") as string,
  ).searchParams.get("code") as string;
  const response = await mcpRoutes["/mcp/token"](
    createBunRequest(`${ORIGIN}/mcp/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        redirect_uri: REDIRECT,
        code_verifier: VERIFIER,
      }).toString(),
    }),
  );
  return response.json();
};

const rpc = async (
  token: unknown,
  method: string,
  params: Data = {},
): Promise<{ status: number; result?: Data; error?: unknown }> => {
  const response = await mcpRoutes["/mcp"](
    createBunRequest(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const body = await response.text();
  const payload = body
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice("data: ".length);
  return { status: response.status, ...JSON.parse(payload ?? body) };
};

const call = async (token: unknown, name: string, args: Data = {}) => {
  const { result } = await rpc(token, "tools/call", { name, arguments: args });
  return {
    isError: result?.isError === true,
    data: (result?.structuredContent ?? {}) as Data,
  };
};

const toolNames = async (token: unknown): Promise<string[]> => {
  const { result } = await rpc(token, "tools/list");
  const tools = (result?.tools ?? []) as { name: string }[];
  return tools.map(({ name }) => name).sort();
};

const named = (...access: string[]) =>
  [...TOOL_ACCESS]
    .filter(([, value]) => access.includes(value))
    .map(([name]) => name)
    .sort();

describe("the consent screen", () => {
  test("offers both choices to an app that asks for full access", async () => {
    const html = await consentPage();
    expect(html).toMatch(/value="content"[^>]*checked/);
    expect(html).toContain('value="content:draft"');
    expect(html).toContain("including publishing, unpublishing and deleting");
    expect(html).toContain("change anything visitors see");
  });

  test("an app that asks for drafts only can't be given more", async () => {
    const html = await consentPage("content:draft");
    expect(html).not.toContain('value="content"');
    expect((await approve(html, "content")).status).toBe(400);
  });

  test("an approval with no choice, or an unknown one, is refused", async () => {
    const html = await consentPage();
    expect((await approve(html)).status).toBe(400);
    expect((await approve(html, "admin")).status).toBe(400);
    const [row] = await db`SELECT count(*)::int AS n FROM cms_mcp_grants`;
    expect(row.n).toBe(0);
  });
});

describe("connecting an app again", () => {
  test("starts on drafts only when that is what it has", async () => {
    expect(await consentPage()).not.toContain("It is connected now");
    await connect("content:draft");
    const html = await consentPage();
    expect(html).toMatch(/value="content:draft"[^>]*checked/);
    expect(html).not.toMatch(/value="content"[^>]*checked/);
    expect(html).toContain("It is connected now");
  });

  test("warns that a second registration leaves the first working", async () => {
    const full = (await connect("content")).access_token;
    await registerAgain();
    const html = await consentPage();
    expect(html).toContain("You have another connection with this name");
    expect(html).not.toContain("It is connected now");
    await connect("content:draft");
    expect((await rpc(full, "tools/list")).status).toBe(200);
  });
});

describe("a full-access connection", () => {
  test("has every tool, each of them classified", async () => {
    const tokens = await connect("content");
    expect(tokens.scope).toBe("content");
    expect(await toolNames(tokens.access_token)).toEqual(
      named("read", "draft", "live"),
    );
  });
});

describe("a drafts-only connection", () => {
  test("lists only the tools that read and save drafts", async () => {
    const tokens = await connect("content:draft");
    expect(tokens.scope).toBe("content:draft");
    expect(await toolNames(tokens.access_token)).toEqual(
      named("read", "draft"),
    );
  });

  test("is refused every other tool when it calls one directly", async () => {
    const { access_token } = await connect("content:draft");
    const blocked = named("live");
    expect(blocked).toContain("discard_draft");
    for (const name of blocked) {
      const { isError, data } = await call(access_token, name);
      expect({ name, isError, reason: data.reason }).toEqual({
        name,
        isError: true,
        reason: "scope",
      });
    }
    const [row] = await db`
      SELECT count(*)::int AS n FROM cms_audit
      WHERE action = 'mcp.tool' AND detail->>'reason' = 'scope'
    `;
    expect(row.n).toBe(blocked.length);
  });

  test("is refused in a shape the 2026-07-28 revision accepts", async () => {
    const { access_token } = await connect("content:draft");
    const params = { name: "publish_page", arguments: {} };
    const old = await rpc(access_token, "tools/call", params);
    expect(old.result).not.toHaveProperty("resultType");
    const versioned = await rpc(access_token, "tools/call", {
      ...params,
      _meta: { [PROTOCOL_VERSION_META_KEY]: "2026-07-28" },
    });
    expect(versioned.result).toMatchObject({
      resultType: "complete",
      isError: true,
      structuredContent: { reason: "scope" },
    });
  });

  test("saves a page draft, and the live page doesn't change", async () => {
    const full = (await connect("content")).access_token;
    const created = await call(full, "create_page", {
      pageType: "landing",
      url: "/about",
      title: "About",
    });
    const id = (created.data.page as Data).id;
    const first = await call(full, "save_page", {
      id,
      baseRevisionId: null,
      blocks: [{ type: "hero", heading: "Live" }],
    });
    await call(full, "publish_page", { id });

    const drafts = (await connect("content:draft")).access_token;
    const saved = await call(drafts, "save_page", {
      id,
      baseRevisionId: first.data.revisionId,
      settings: { title: "Drafted", url: "/moved" },
      blocks: [{ type: "hero", heading: "Drafted" }],
    });
    expect(saved.isError).toBe(false);

    const pages = createCmsPages({ sql: connection, versionPollMs: 0 });
    const live = await pages.getPage("/about");
    expect(live?.title).toBe("About");
    expect(live?.blocks[0].heading).toBe("Live");
    expect(await pages.getPage("/moved")).toBeNull();
  });

  test("can't reach the site through a page that isn't live", async () => {
    const full = (await connect("content")).access_token;
    const publish = async (url: string) => {
      const { data } = await call(full, "create_page", {
        pageType: "landing",
        url,
        title: url,
      });
      const id = (data.page as Data).id;
      const saved = await call(full, "save_page", {
        id,
        baseRevisionId: null,
        blocks: [{ type: "hero", heading: "x" }],
      });
      await call(full, "publish_page", { id });
      return { id, revisionId: saved.data.revisionId };
    };
    const about = await publish("/old");
    await call(full, "save_page", {
      id: about.id,
      baseRevisionId: about.revisionId,
      settings: { url: "/about" },
    });
    await call(full, "publish_page", { id: about.id });
    await publish("/blog/launch");

    await registerAgain();
    const drafts = (await connect("content:draft")).access_token;
    const create = (url: string, type = "landing") =>
      call(drafts, "create_page", { pageType: type, url, title: "New" });

    // The address redirects to a live page, however it is typed.
    expect((await create("old/")).data.reason).toBe("scope");
    // A type that orders its children would reorder the live page below.
    expect((await create("/blog", "blog")).data.reason).toBe("scope");

    // The home page's type orders every page listed under it.
    expect((await create("/", "blog")).data.reason).toBe("scope");
    // Ordering by hand is what the site does with no page there.
    expect((await create("/blog", "manual")).isError).toBe(false);

    const fresh = await create("/fresh");
    expect(fresh.isError).toBe(false);
    const moved = await call(drafts, "save_page", {
      id: (fresh.data.page as Data).id,
      baseRevisionId: null,
      settings: { url: "/old" },
      blocks: [{ type: "hero", heading: "x" }],
    });
    expect(moved.data.reason).toBe("scope");

    const pages = createCmsPages({ sql: connection, versionPollMs: 0 });
    expect(await pages.getRedirect("/old")).toBe("/about");

    // Off the site for now, the page still owns its old address.
    const { data } = await call(full, "unpublish_page", { id: about.id });
    await call(full, "unpublish_page", {
      id: about.id,
      confirm: true,
      publishedRevisionId: (data.page as Data).publishedRevisionId,
    });
    expect((await create("/old")).data.reason).toBe("scope");
    await call(full, "publish_page", { id: about.id });
    expect(await pages.getRedirect("/old")).toBe("/about");
  });

  test("a new choice ends the old connection rather than changing it", async () => {
    const drafts = (await connect("content:draft")).access_token;
    const full = (await connect("content")).access_token;
    expect((await rpc(drafts, "tools/list")).status).toBe(401);
    expect(await toolNames(full)).toContain("publish_page");

    const again = (await connect("content:draft")).access_token;
    expect((await rpc(full, "tools/list")).status).toBe(401);
    expect(await toolNames(again)).not.toContain("publish_page");
  });
});

describe("canUseTool", () => {
  test("refuses an unlisted tool to drafts only, and everything to an unknown scope", () => {
    expect(canUseTool(["content:draft"], "brand_new_tool")).toBe(false);
    expect(canUseTool(["content"], "brand_new_tool")).toBe(true);
    expect(canUseTool([], "get_context")).toBe(false);
    expect(canUseTool(["openid"], "get_context")).toBe(false);
  });
});
