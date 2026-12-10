import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { collection, tag, text } from "@alexpricedev/billet-cms/fields";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { seedCollection } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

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

const faqs = collection("faqs", {
  fields: {
    question: text({ max: 200 }),
    tags: tag({ many: true, required: false }),
  },
});

type ToolResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};

/** Call one tool and return its result. */
const callTool = async (
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> => {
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
  const parsed = JSON.parse(payload ?? body) as { result?: ToolResult };
  if (!parsed.result) throw new Error(`${name} returned no result: ${body}`);
  return parsed.result;
};

const content = (result: ToolResult) =>
  result.structuredContent as Record<string, unknown>;

const contentVersion = async (): Promise<number> => {
  const rows = (await db`
    SELECT content_version FROM cms_meta WHERE id = 1
  `) as { content_version: string }[];
  return Number(rows[0].content_version);
};

describe("MCP tag tools", () => {
  beforeEach(async () => {
    await cleanupTestData(db);
    await seedCollection(db, faqs);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  test("save_tag adds by slug, and a re-run changes nothing", async () => {
    const added = await callTool("save_tag", {
      slug: "planning",
      label: "Planning",
    });
    expect(added.isError).toBeUndefined();
    expect(content(added)).toMatchObject({ created: true, changed: true });
    const id = (content(added).tag as { id: string }).id;

    const before = await contentVersion();
    const again = await callTool("save_tag", {
      slug: "planning",
      label: "Planning",
    });
    expect(content(again)).toMatchObject({
      created: false,
      changed: false,
      tag: { id, slug: "planning" },
    });
    // Nothing changed, so the site's cache is left alone.
    expect(await contentVersion()).toBe(before);

    const relabelled = await callTool("save_tag", {
      slug: "planning",
      label: "Planning policy",
    });
    expect(content(relabelled)).toMatchObject({
      created: false,
      changed: true,
      tag: { id, label: "Planning policy" },
    });
  });

  test("save_tag with an id renames the slug, and refuses a bad one", async () => {
    const added = await callTool("save_tag", { slug: "costs", label: "Costs" });
    const id = (content(added).tag as { id: string }).id;

    const renamed = await callTool("save_tag", {
      id,
      slug: "prices",
      label: "Prices",
    });
    expect(content(renamed)).toMatchObject({ tag: { id, slug: "prices" } });

    const refused = await callTool("save_tag", {
      slug: "Not A Slug",
      label: "Bad",
    });
    expect(refused.isError).toBe(true);
    expect(content(refused)).toMatchObject({ reason: "invalid" });
  });

  test("list_tags gives the ids a record's tag field takes", async () => {
    await callTool("save_tag", { slug: "costs", label: "Costs" });
    const listed = await callTool("list_tags", {});
    const tags = content(listed).tags as { id: string; slug: string }[];
    expect(tags.map((tag) => tag.slug)).toEqual(["costs"]);

    const saved = await callTool("save_record", {
      collection: "faqs",
      content: { question: "How much?", tags: [tags[0].id] },
    });
    expect(saved.isError).toBeUndefined();

    const refused = await callTool("save_record", {
      collection: "faqs",
      content: {
        question: "Why?",
        tags: ["3f2504e0-4f89-41d3-9a0c-0305e82c3301"],
      },
    });
    expect(refused.isError).toBe(true);
  });

  test("delete_tag removes a tag, and answers an unknown id", async () => {
    const added = await callTool("save_tag", { slug: "costs", label: "Costs" });
    const id = (content(added).tag as { id: string }).id;

    expect((await callTool("delete_tag", { id })).isError).toBeUndefined();
    const again = await callTool("delete_tag", { id });
    expect(again.isError).toBe(true);
    expect(content(again)).toMatchObject({ reason: "not-found" });
  });
});
