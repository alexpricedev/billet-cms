/**
 * Two body limits on one server.
 *
 * `Bun.serve` has a single `maxRequestBodySize`, and it has to fit a video. Every
 * other route keeps the much smaller limit it always had, which this applies
 * before the route runs: `limitBodies` wraps the whole route table, and the video
 * upload routes are the only ones mounted outside it (`main.ts`). A route added
 * later gets the small limit by default.
 *
 * Nearly every request says how long its body is, and HTTP holds the sender to
 * it, so the check is one header. A chunked request doesn't say, so its body is
 * read here up to the limit and handed on from memory, which is what the route
 * was about to do with it anyway.
 */
import type { BunRequest } from "bun";
import { MAX_REQUEST_BODY_BYTES } from "./request-body";
import { withSecurityHeaders } from "./security-headers";

type RouteHandler = (req: BunRequest) => Response | Promise<Response>;

const tooLarge = (): Response =>
  withSecurityHeaders(
    new Response("That request is too large.", {
      status: 413,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }),
  );

/** The body's bytes, or `null` once there are more than `limit` of them. */
const readUpTo = async (
  body: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    // Leaving the loop cancels the stream, so the rest is never read.
    if (size > limit) return null;
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
};

const BODY_READERS = [
  "arrayBuffer",
  "blob",
  "bytes",
  "clone",
  "formData",
  "json",
  "text",
] as const;

/**
 * Give `req` back a body that has been read. The request itself is kept rather
 * than copied, because a copy loses what Bun attaches to it: the route's params
 * and the client's address.
 */
const restoreBody = (req: Request, bytes: Uint8Array<ArrayBuffer>): void => {
  const replay = new Request(req.url, {
    method: req.method,
    headers: req.headers,
    body: bytes,
  });
  for (const name of BODY_READERS) {
    Object.defineProperty(req, name, {
      configurable: true,
      value: replay[name].bind(replay),
    });
  }
  for (const name of ["body", "bodyUsed"] as const) {
    Object.defineProperty(req, name, {
      configurable: true,
      get: () => replay[name],
    });
  }
};

/** A 413 for a body over `limit`, or `null` when the request may go on. */
export const refuseLargeBody = async (
  req: Request,
  limit = MAX_REQUEST_BODY_BYTES,
): Promise<Response | null> => {
  const declared = req.headers.get("content-length");
  if (declared !== null) return Number(declared) > limit ? tooLarge() : null;
  if (!req.headers.has("transfer-encoding") || !req.body) return null;
  const bytes = await readUpTo(req.body, limit);
  if (!bytes) return tooLarge();
  restoreBody(req, bytes);
  return null;
};

/** Hold every handler in a route map to `limit`. */
export const limitBodies = <T extends Record<string, RouteHandler>>(
  routes: T,
  limit = MAX_REQUEST_BODY_BYTES,
): T => {
  const limited: Record<string, RouteHandler> = {};
  for (const [path, handler] of Object.entries(routes)) {
    limited[path] = async (req) =>
      (await refuseLargeBody(req, limit)) ?? handler(req);
  }
  return limited as T;
};
