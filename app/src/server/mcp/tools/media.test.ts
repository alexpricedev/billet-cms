import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { collection, image, text } from "@alexpricedev/billet-cms/fields";
import {
  createCmsMedia,
  renderCmsImage,
} from "@alexpricedev/billet-cms/server";
import { createMemoryStorage } from "@alexpricedev/billet-storage";
import type { AuthInfo } from "@modelcontextprotocol/server";
import sharp from "sharp";
import { seedCollection } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";
import { gifBytes, makePng, svgBytes } from "../../test-utils/images";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { db } from "../../services/database";
import {
  getMediaById,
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

const clients = collection("clients", {
  fields: { name: text({ max: 80 }), logo: image() },
});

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

const base64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString("base64");

const mediaCount = async (): Promise<number> => {
  const rows = (await db`SELECT count(*)::int AS n FROM cms_media`) as {
    n: number;
  }[];
  return rows[0].n;
};

describe("the media tools", () => {
  let storage: ReturnType<typeof createMemoryStorage>;

  beforeEach(async () => {
    await cleanupTestData(db);
    await seedCollection(db, clients);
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

  test("a script uploads a logo, re-runs, and publishes a record using it", async () => {
    const png = await makePng(1200, 600);

    // 1. Upload a PNG and get its mediaId.
    const first = await callTool("upload_media", {
      data: base64(png),
      filename: "acme.png",
      alt: "Acme logo",
    });
    expect(first.isError).toBeUndefined();
    const uploaded = content(first);
    const mediaId = uploaded.mediaId as string;
    expect(uploaded).toMatchObject({
      ok: true,
      alt: "Acme logo",
      width: 1200,
      height: 600,
      contentType: "image/png",
    });
    expect(uploaded.unchanged).toBeUndefined();
    const objects = storage.objects.size;
    expect(objects).toBeGreaterThan(1);

    // 2. The same bytes again: the same id, and nothing written.
    const again = await callTool("upload_media", {
      data: base64(png),
      filename: "acme-copy.png",
      alt: "A different alt",
    });
    expect(again.isError).toBeUndefined();
    expect(content(again)).toMatchObject({
      mediaId,
      alt: "Acme logo",
      unchanged: true,
    });
    expect(await mediaCount()).toBe(1);
    expect(storage.objects.size).toBe(objects);

    // 3. Save a record whose image field uses it, then 4. publish it.
    const saved = await callTool("save_record", {
      collection: "clients",
      content: { name: "Acme", logo: { mediaId, alt: "Acme" } },
    });
    expect(saved.isError).toBeUndefined();
    const published = await callTool("publish_record", {
      id: content(saved).id,
    });
    expect(published.isError).toBeUndefined();

    // The site's reader renders the row the tool stored.
    const media = await createCmsMedia({ sql: db }).getMedia(mediaId);
    if (!media) throw new Error("the site could not read the upload");
    expect(renderCmsImage(media, { alt: "Acme" })).toContain("<img");
  });

  // The MCP SDK refuses a body over 4 MiB unless `createMcpHandler` is given a
  // larger `maxRequestBodySize`, so this is what proves the option is honoured:
  // without it the call below is a 413 and every image over about 3 MB is
  // refused in production. Random pixels keep the PNG from compressing, so its
  // base64 is past the SDK's default on its own.
  test("accepts an upload whose request body is over the SDK's 4 MiB default", async () => {
    const width = 1400;
    const height = 1000;
    const noise = new Uint8Array(width * height * 3);
    crypto.getRandomValues(noise.subarray(0, 65536));
    for (let offset = 65536; offset < noise.length; offset += 65536) {
      crypto.getRandomValues(noise.subarray(offset, offset + 65536));
    }
    const png = new Uint8Array(
      await sharp(noise, { raw: { width, height, channels: 3 } })
        .png({ compressionLevel: 0 })
        .toBuffer(),
    );
    const args = { data: base64(png), filename: "noise.png", alt: "Noise" };
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "upload_media", arguments: args },
    });
    expect(body.length).toBeGreaterThan(4 * 1024 * 1024);

    const result = await callTool("upload_media", args);
    expect(result.isError).toBeUndefined();
    expect(content(result)).toMatchObject({ width, height });
  });

  test("stores a focal point with a new upload", async () => {
    const result = await callTool("upload_media", {
      data: base64(await makePng(800, 800)),
      filename: "portrait.png",
      alt: "A portrait",
      focal: { x: 0.25, y: 0.1 },
    });
    expect(result.isError).toBeUndefined();
    const stored = await getMediaById(content(result).mediaId as string);
    expect(stored?.focalX).toBeCloseTo(0.25);
    expect(stored?.focalY).toBeCloseTo(0.1);
  });

  test("accepts a data URL and line-wrapped base64", async () => {
    const encoded = base64(await makePng(400, 200));
    const wrapped = encoded.replace(/(.{76})/g, "$1\n");
    const result = await callTool("upload_media", {
      data: `data:image/png;base64,${wrapped}`,
      filename: "wrapped.png",
      alt: "Wrapped",
    });
    expect(result.isError).toBeUndefined();
  });

  test("refuses what the web upload refuses, in the same words", async () => {
    const svg = await callTool("upload_media", {
      data: base64(svgBytes()),
      filename: "logo.svg",
      alt: "Logo",
    });
    expect(svg.isError).toBe(true);
    expect(content(svg).issues).toEqual([
      {
        path: "data",
        message: "SVG uploads aren't supported. Use a JPEG, PNG or WebP image.",
      },
    ]);

    const gif = await callTool("upload_media", {
      data: base64(gifBytes()),
      filename: "spinner.gif",
      alt: "Spinner",
    });
    expect(gif.isError).toBe(true);
    expect(gif.content?.[0].text).toContain("GIF uploads aren't supported");

    const blank = await callTool("upload_media", {
      data: base64(await makePng(400, 200)),
      filename: "blank.png",
      alt: "   ",
    });
    expect(blank.isError).toBe(true);
    expect(content(blank).issues).toEqual([
      { path: "alt", message: "Enter alt text." },
    ]);

    expect(await mediaCount()).toBe(0);
    expect(storage.objects.size).toBe(0);
  });

  test("refuses data that isn't base64", async () => {
    const result = await callTool("upload_media", {
      data: "not base64!",
      filename: "x.png",
      alt: "X",
    });
    expect(result.isError).toBe(true);
    expect(content(result)).toMatchObject({ reason: "invalid" });
  });

  test("update_media changes alt text and focal point", async () => {
    const uploaded = await callTool("upload_media", {
      data: base64(await makePng(400, 200)),
      filename: "x.png",
      alt: "Old",
    });
    const mediaId = content(uploaded).mediaId as string;

    const updated = await callTool("update_media", {
      mediaId,
      alt: "New",
      focal: { x: 0, y: 1 },
    });
    expect(updated.isError).toBeUndefined();
    expect(content(updated)).toMatchObject({
      mediaId,
      alt: "New",
      focal: { x: 0, y: 1 },
    });

    const missing = await callTool("update_media", {
      mediaId: "00000000-0000-4000-8000-00000000ffff",
      alt: "New",
    });
    expect(content(missing)).toMatchObject({ reason: "not-found" });

    const nothing = await callTool("update_media", { mediaId });
    expect(content(nothing)).toMatchObject({ reason: "invalid" });
  });
});
