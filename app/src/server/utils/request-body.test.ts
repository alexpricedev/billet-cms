import { afterEach, describe, expect, test } from "bun:test";
import {
  MAX_FILE_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
} from "@alexpricedev/billet-cms/contract";
import {
  base64Length,
  MAX_MCP_REQUEST_BODY_BYTES,
  MAX_REQUEST_BODY_BYTES,
} from "./request-body";

const servers: ReturnType<typeof Bun.serve>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

describe("MAX_REQUEST_BODY_BYTES", () => {
  test("sits above the upload cap so multipart framing fits", () => {
    expect(MAX_REQUEST_BODY_BYTES).toBeGreaterThan(MAX_UPLOAD_BYTES);
  });

  test("fits an MCP upload_media call carrying a file at the upload cap", () => {
    const data = Buffer.alloc(MAX_UPLOAD_BYTES).toString("base64");
    expect(data.length).toBe(base64Length(MAX_UPLOAD_BYTES));
    const call = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "upload_media",
        arguments: { data, filename: "x".repeat(255), alt: "a".repeat(1000) },
      },
    });
    expect(call.length).toBeLessThanOrEqual(MAX_MCP_REQUEST_BODY_BYTES);
    expect(MAX_MCP_REQUEST_BODY_BYTES).toBeLessThanOrEqual(
      MAX_REQUEST_BODY_BYTES,
    );
  });

  test("fits an MCP upload_file call carrying a PDF at the file cap", () => {
    const data = Buffer.alloc(MAX_FILE_UPLOAD_BYTES).toString("base64");
    const call = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "upload_file",
        arguments: {
          data,
          filename: "x".repeat(255),
          name: "n".repeat(200),
        },
      },
    });
    expect(call.length).toBeLessThanOrEqual(MAX_MCP_REQUEST_BODY_BYTES);
    expect(MAX_REQUEST_BODY_BYTES).toBeGreaterThan(MAX_FILE_UPLOAD_BYTES);
  });

  // `main.ts` hands this to `Bun.serve` as `maxRequestBodySize`. The unit
  // suite never boots the server, so the behaviour is reproduced here against a
  // server configured the same way: a body at the ceiling is read, and one
  // past it is refused with a 413 before the handler ever runs.
  test("a server using it refuses an oversized request", async () => {
    const server = Bun.serve({
      port: 0,
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
      async fetch(req) {
        await req.arrayBuffer();
        return new Response("ok");
      },
    });
    servers.push(server);
    const url = `http://localhost:${server.port}/`;

    const atLimit = await Bun.fetch(url, {
      method: "POST",
      body: new Uint8Array(MAX_REQUEST_BODY_BYTES),
    });
    expect(atLimit.status).toBe(200);

    const overLimit = await Bun.fetch(url, {
      method: "POST",
      body: new Uint8Array(MAX_REQUEST_BODY_BYTES + 1),
    });
    expect(overLimit.status).toBe(413);
  });
});
