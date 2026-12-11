import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { createMemoryStorage } from "@alexpricedev/billet-storage";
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

import { db } from "../../services/database";
import { getFileById } from "../../services/files";
import {
  resetMediaStorageForTest,
  setMediaStorageForTest,
} from "../../services/media";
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

type ToolResult = {
  isError?: boolean;
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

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

const pdf = (body = "hello"): string =>
  Buffer.from(`%PDF-1.7\n${body}\n%%EOF\n`).toString("base64");

describe("the file tools", () => {
  let storage: ReturnType<typeof createMemoryStorage>;

  beforeEach(async () => {
    await cleanupTestData(db);
    storage = createMemoryStorage();
    setMediaStorageForTest(storage);
  });

  afterEach(() => {
    resetMediaStorageForTest();
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  test("a script uploads, re-runs, links from a menu, replaces, renames", async () => {
    const first = await callTool("upload_file", {
      data: pdf(),
      filename: "price-list.pdf",
      name: "Price list",
    });
    expect(first.isError).toBeUndefined();
    const fileId = content(first).fileId as string;
    expect(content(first)).toMatchObject({
      ok: true,
      name: "Price list",
      filename: "price-list.pdf",
      url: `https://storage.test/files/${fileId}/1/price-list.pdf`,
    });

    // A re-run with the same bytes writes nothing.
    const again = await callTool("upload_file", {
      data: pdf(),
      filename: "price-list.pdf",
    });
    expect(content(again)).toMatchObject({ fileId, unchanged: true });

    const listed = await callTool("list_files", { query: "price" });
    expect(content(listed)).toMatchObject({ total: 1 });

    // A menu links to it by id.
    await seedMenu(db, { name: "footer" });
    const saved = await callTool("save_menu", {
      menu: "footer",
      baseRevisionId: null,
      items: [{ link: { type: "file", fileId } }],
    });
    expect(saved.isError).toBeUndefined();

    const read = await callTool("get_file", { fileId });
    expect(content(read).usedBy).toEqual([
      expect.objectContaining({ kind: "menu", draft: true, published: false }),
    ]);

    const replaced = await callTool("replace_file", {
      fileId,
      data: pdf("v2"),
      filename: "price-list-2026.pdf",
    });
    expect(content(replaced)).toMatchObject({
      fileId,
      name: "Price list",
      url: `https://storage.test/files/${fileId}/2/price-list-2026.pdf`,
    });

    const renamed = await callTool("rename_file", {
      fileId,
      name: "Prices 2026",
    });
    expect(content(renamed)).toMatchObject({ fileId, name: "Prices 2026" });
  });

  test("refuses bad base64 and a file that isn't a PDF", async () => {
    const garbage = await callTool("upload_file", {
      data: "not base64!",
      filename: "x.pdf",
    });
    expect(garbage.isError).toBe(true);
    expect(content(garbage)).toMatchObject({ reason: "invalid" });

    const png = await callTool("upload_file", {
      data: Buffer.from("\x89PNG\r\n\x1a\n0000").toString("base64"),
      filename: "renamed.pdf",
    });
    expect(png.isError).toBe(true);
    expect(png.content?.[0].text).toContain("isn't a PDF");
    expect(content(png)).toMatchObject({
      reason: "invalid",
      issues: [{ path: "data" }],
    });
    expect(storage.objects.size).toBe(0);
  });

  test("delete_file refuses while linked and goes with force", async () => {
    const uploaded = await callTool("upload_file", {
      data: pdf(),
      filename: "a.pdf",
    });
    const fileId = content(uploaded).fileId as string;
    await seedMenu(db, { name: "footer" });
    await callTool("save_menu", {
      menu: "footer",
      baseRevisionId: null,
      items: [{ label: "Download", link: { type: "file", fileId } }],
    });

    const refused = await callTool("delete_file", { fileId });
    expect(refused.isError).toBe(true);
    expect(content(refused)).toMatchObject({
      reason: "in-use",
      usedBy: [expect.objectContaining({ kind: "menu" })],
    });
    expect(await getFileById(fileId)).not.toBeNull();

    const forced = await callTool("delete_file", { fileId, force: true });
    expect(content(forced)).toEqual({ ok: true, deleted: fileId });
    expect(await getFileById(fileId)).toBeNull();

    const gone = await callTool("get_file", { fileId });
    expect(content(gone)).toMatchObject({ reason: "not-found" });
  });
});
