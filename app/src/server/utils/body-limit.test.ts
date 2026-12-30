import { afterAll, describe, expect, test } from "bun:test";
import type { BunRequest } from "bun";
import { limitBodies } from "./body-limit";

const LIMIT = 1000;
let calls = 0;

// A real server, because what matters is what Bun attaches to a request and how
// a chunked body arrives, which a constructed Request doesn't show.
const server: Bun.Server<undefined> = Bun.serve({
  port: 0,
  maxRequestBodySize: 1_000_000,
  routes: {
    ...limitBodies(
      {
        "/small/:id": async (req: BunRequest) => {
          calls += 1;
          const { id } = req.params as { id: string };
          const text = req.headers.get("content-type")?.includes("multipart")
            ? String((await req.clone().formData()).get("word"))
            : await req.text();
          return Response.json({ id, text, ip: !!server.requestIP(req) });
        },
      },
      LIMIT,
    ),
    "/large": async (req) => new Response(String((await req.bytes()).length)),
  },
});

afterAll(() => server.stop(true));

const chunked = (size: number): ReadableStream<Uint8Array> => {
  let left = size;
  return new ReadableStream({
    pull(controller) {
      if (left <= 0) return controller.close();
      controller.enqueue(new TextEncoder().encode("x".repeat(100)));
      left -= 100;
    },
  });
};

const post = (path: string, body: BodyInit) =>
  Bun.fetch(`${server.url.origin}${path}`, { method: "POST", body });

describe("limitBodies", () => {
  test("a body within the limit reaches the route, with its params and address", async () => {
    expect(await (await post("/small/7", "hello")).json()).toEqual({
      id: "7",
      text: "hello",
      ip: true,
    });
  });

  test("a declared or chunked body over it is refused before the route runs", async () => {
    calls = 0;
    const refused = await post("/small/7", "x".repeat(LIMIT + 1));
    expect(refused.status).toBe(413);
    expect(refused.headers.get("content-security-policy")).toContain("default");
    expect((await post("/small/7", chunked(5000))).status).toBe(413);
    expect(calls).toBe(0);
  });

  test("a chunked body within it can still be read, as text or a form", async () => {
    expect(await (await post("/small/7", chunked(300))).json()).toEqual({
      id: "7",
      text: "x".repeat(300),
      ip: true,
    });
    const form = new FormData();
    form.set("word", "hello");
    const encoded = new Response(form);
    const res = await Bun.fetch(`${server.url.origin}/small/8`, {
      method: "POST",
      headers: { "Content-Type": encoded.headers.get("content-type") ?? "" },
      body: encoded.body,
    });
    expect(await res.json()).toMatchObject({ id: "8", text: "hello" });
  });

  test("a route mounted outside it takes the larger body", async () => {
    expect(await (await post("/large", "x".repeat(5000))).text()).toBe("5000");
  });
});
