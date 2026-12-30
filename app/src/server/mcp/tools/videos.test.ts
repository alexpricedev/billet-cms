import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { block, video } from "@alexpricedev/billet-cms/fields";
import { createMemoryStorage } from "@alexpricedev/billet-storage";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { seedBlockType, seedSlot } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";
import { seedVideo } from "../../test-utils/videos";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { db } from "../../services/database";
import {
  resetMediaStorageForTest,
  setMediaStorageForTest,
} from "../../services/media";
import { mcpHandler } from "../index";

const authInfo: AuthInfo = {
  token: "test",
  clientId: "dev",
  scopes: ["content"],
  extra: {
    actor: {
      id: "00000000-0000-4000-8000-000000000001",
      email: "priya@example.com",
      role: "admin",
    },
    grantId: "test-grant",
  },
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

const original = process.env.VIDEO_UPLOADS_ENABLED;
beforeEach(() => {
  process.env.VIDEO_UPLOADS_ENABLED = "true";
});
afterEach(() => {
  if (original === undefined) delete process.env.VIDEO_UPLOADS_ENABLED;
  else process.env.VIDEO_UPLOADS_ENABLED = original;
});

describe("the video tools", () => {
  let storage: ReturnType<typeof createMemoryStorage>;

  beforeEach(async () => {
    await cleanupTestData(db);
    storage = createMemoryStorage();
    setMediaStorageForTest(storage);
    await seedBlockType(
      db,
      block(
        "promo",
        { label: "Promo" },
        { film: video({ upload: true }) },
        () => null,
      ),
    );
    await seedBlockType(
      db,
      block("plain", { label: "Plain" }, { film: video() }, () => null),
    );
    await seedSlot(db, { name: "home.promo", blockName: "promo" });
    await seedSlot(db, { name: "home.plain", blockName: "plain" });
  });

  afterEach(() => {
    resetMediaStorageForTest();
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const save = (slot: string, id: string) =>
    callTool("save_slot", {
      slot,
      baseRevisionId: null,
      content: { film: { provider: "upload", id, title: "How it works" } },
    });

  test("finds a video, sets it on a field, and says where it is used", async () => {
    const { id } = await seedVideo(storage);

    const listed = await callTool("list_videos", { query: "demo" });
    expect(listed.structuredContent).toMatchObject({
      total: 1,
      videos: [{ id, name: "Demo film", captions: null }],
    });

    expect((await save("home.promo", id)).isError).toBeUndefined();

    const read = await callTool("get_video", { id });
    expect(read.structuredContent?.usedBy).toEqual([
      expect.objectContaining({ kind: "slot", draft: true, published: false }),
    ]);
  });

  test("aren't there while uploads are off", async () => {
    process.env.VIDEO_UPLOADS_ENABLED = "false";
    await expect(callTool("list_videos", {})).rejects.toThrow("list_videos");
  });

  test("refuses a video that isn't in the library", async () => {
    const id = "00000000-0000-4000-8000-0000000000ff";
    expect((await save("home.promo", id)).isError).toBe(true);
    expect((await callTool("get_video", { id })).isError).toBe(true);
  });

  test("refuses an upload in a field that takes links only", async () => {
    const { id } = await seedVideo(storage);
    expect((await save("home.plain", id)).isError).toBe(true);
  });
});
