import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createBunRequest } from "../../test-utils/bun-request";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { createTag, listTags } from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { db } from "../../services/database";
import { createAuthenticatedSession } from "../../services/sessions";
import { tags } from "./tags";

const ORIGIN = process.env.APP_URL as string;

describe("Tags controller", () => {
  let sessionId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    const editorId = (await seedIdentity(db, "editor@example.com")).id;
    sessionId = await createAuthenticatedSession(editorId);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const get = (path: string) =>
    createBunRequest(`${ORIGIN}${path}`, {
      method: "GET",
      headers: { cookie: `cms_session=${sessionId}` },
    });

  const post = async (
    path: string,
    fields: Record<string, string>,
    params: Record<string, string> = {},
    csrfPath = path,
  ) => {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.set(key, value);
    body.set("_csrf", await createCsrfToken(sessionId, "POST", csrfPath));
    return createBunRequest(
      `${ORIGIN}${path}`,
      {
        method: "POST",
        headers: { Origin: ORIGIN, cookie: `cms_session=${sessionId}` },
        body,
      },
      params,
    );
  };

  const made = async (label: string): Promise<string> => {
    const result = await createTag({ label, slug: "" });
    if (!result.ok) throw new Error("create failed");
    return result.tag.id;
  };

  test("redirects an anonymous visitor to sign in", async () => {
    const res = await tags.index(
      createBunRequest(`${ORIGIN}/cms/tags`, { method: "GET" }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/sign-in");
  });

  test("shows the empty state, then adds a tag and lists it", async () => {
    const empty = await tags.index(get("/cms/tags"));
    expect(empty.status).toBe(200);
    expect(await empty.text()).toContain("No tags yet");

    const added = await tags.create(
      await post("/cms/tags", { label: "Planning policy", slug: "" }),
    );
    expect(added.status).toBe(303);
    expect(added.headers.get("location")).toBe("/cms/tags?added=1");

    const list = await tags.index(get("/cms/tags?added=1"));
    const html = await list.text();
    expect(html).toContain("Tag added.");
    expect(html).toContain('value="Planning policy"');
    expect(html).toContain('value="planning-policy"');
    expect(html).toContain("No records");
  });

  test("a refused add re-renders with the editor's words and the issue", async () => {
    await made("Costs");

    const refused = await tags.create(
      await post("/cms/tags", { label: "Prices", slug: "costs" }),
    );
    expect(refused.status).toBe(200);
    const html = await refused.text();
    expect(html).toContain("Another tag already uses this slug.");
    expect(html).toContain('value="Prices"');
    expect(await listTags()).toHaveLength(1);
  });

  test("renames a tag in place", async () => {
    const id = await made("Costs");

    const saved = await tags.save(
      await post(
        `/cms/tags/${id}`,
        { label: "Prices", slug: "prices" },
        { id },
      ),
    );
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/cms/tags?saved=1");
    expect((await listTags()).map((tag) => tag.slug)).toEqual(["prices"]);
  });

  test("deletes a tag", async () => {
    const id = await made("Costs");

    const deleted = await tags.remove(
      await post(`/cms/tags/${id}/delete`, {}, { id }),
    );
    expect(deleted.status).toBe(303);
    expect(deleted.headers.get("location")).toBe("/cms/tags?deleted=1");
    expect(await listTags()).toHaveLength(0);
  });

  test("refuses a CSRF token bound to another tag's form", async () => {
    const id = await made("Costs");
    const other = await made("Planning");

    const res = await tags.remove(
      await post(
        `/cms/tags/${id}/delete`,
        {},
        { id },
        `/cms/tags/${other}/delete`,
      ),
    );
    expect(res.status).toBe(403);
    expect(await listTags()).toHaveLength(2);
  });

  test("answers a malformed or unknown id with a 404", async () => {
    const bad = await tags.save(
      await post("/cms/tags/nope", { label: "A", slug: "a" }, { id: "nope" }),
    );
    expect(bad.status).toBe(404);

    const missing = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    const gone = await tags.remove(
      await post(`/cms/tags/${missing}/delete`, {}, { id: missing }),
    );
    expect(gone.status).toBe(404);
  });
});
