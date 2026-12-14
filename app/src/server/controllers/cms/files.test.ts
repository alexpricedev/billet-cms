import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { block, link, text } from "@alexpricedev/billet-cms/fields";
import { createMemoryStorage } from "@alexpricedev/billet-storage";
import { createBunRequest } from "../../test-utils/bun-request";
import { seedBlockType, seedSlot } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { saveSlotDraft } from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { db } from "../../services/database";
import { getFileById, listFiles } from "../../services/files";
import { setMediaStorageForTest } from "../../services/media";
import { createAuthenticatedSession } from "../../services/sessions";
import { files } from "./files";

const ORIGIN = process.env.APP_URL as string;

const pdf = (body = "hello"): Blob =>
  new Blob([`%PDF-1.7\n${body}\n%%EOF\n`], { type: "application/pdf" });

describe("Files controller", () => {
  let sessionId: string;
  let storage: ReturnType<typeof createMemoryStorage>;

  beforeEach(async () => {
    await cleanupTestData(db);
    const editorId = (await seedIdentity(db, "editor@example.com")).id;
    sessionId = await createAuthenticatedSession(editorId);
    storage = createMemoryStorage({ publicBaseUrl: "https://media.test" });
    setMediaStorageForTest(storage);
  });

  afterEach(() => {
    setMediaStorageForTest(undefined);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const get = (path: string, params: Record<string, string> = {}) =>
    createBunRequest(
      `${ORIGIN}${path}`,
      { method: "GET", headers: { cookie: `cms_session=${sessionId}` } },
      params,
    );

  const post = async (
    path: string,
    fields: Record<string, string | [Blob, string]>,
    params: Record<string, string> = {},
  ) => {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      if (typeof value === "string") body.set(key, value);
      else body.set(key, value[0], value[1]);
    }
    body.set("_csrf", await createCsrfToken(sessionId, "POST", path));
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

  const uploaded = async (body = "hello", filename = "Price list.pdf") => {
    const res = await files.upload(
      await post("/cms/files", { file: [pdf(body), filename], name: "" }),
    );
    expect(res.status).toBe(303);
    const id = /\/cms\/files\/([0-9a-f-]{36})/.exec(
      res.headers.get("location") ?? "",
    )?.[1];
    if (!id) throw new Error("no file id in redirect");
    return { id, location: res.headers.get("location") };
  };

  test("redirects an anonymous visitor to sign in", async () => {
    const res = await files.index(
      createBunRequest(`${ORIGIN}/cms/files`, { method: "GET" }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/sign-in");
  });

  test("uploads with a plain form, opens the file, and lists it", async () => {
    const empty = await files.index(get("/cms/files"));
    expect(await empty.text()).toContain("No files yet");

    const { id, location } = await uploaded();
    expect(location).toBe(`/cms/files/${id}?uploaded=1`);

    const detail = await (
      await files.show(get(`/cms/files/${id}?uploaded=1`, { id }))
    ).text();
    expect(detail).toContain("File uploaded.");
    expect(detail).toContain("Price list");
    expect(detail).toContain(`https://media.test/files/${id}/1/price-list.pdf`);
    expect(detail).toContain("Nothing links to it.");

    const list = await (await files.index(get("/cms/files"))).text();
    expect(list).toContain(`href="/cms/files/${id}"`);
    // The chip splits the stem from the extension; its title is the whole name.
    expect(list).toContain('title="Price list.pdf"');
  });

  test("a renamed non-PDF is refused beside the field and nothing is stored", async () => {
    const res = await files.upload(
      await post("/cms/files", {
        file: [new Blob(["GIF89a not a pdf"]), "fake.pdf"],
        name: "Fake",
      }),
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("That file isn't a PDF. Only PDFs can be uploaded.");
    expect(html).toContain('value="Fake"');
    expect(await listFiles()).toEqual([]);
    expect(storage.objects.size).toBe(0);
  });

  test("the same bytes again open the existing file", async () => {
    const first = await uploaded();
    const res = await files.upload(
      await post("/cms/files", { file: [pdf(), "again.pdf"], name: "" }),
    );
    expect(res.headers.get("location")).toBe(`/cms/files/${first.id}?reused=1`);
  });

  test("rename and replace keep the id; replace moves the address", async () => {
    const { id } = await uploaded();
    const before = await getFileById(id);

    const renamed = await files.rename(
      await post(`/cms/files/${id}`, { name: "Prices 2026" }, { id }),
    );
    expect(renamed.headers.get("location")).toBe(`/cms/files/${id}?renamed=1`);

    const replaced = await files.replace(
      await post(
        `/cms/files/${id}/replace`,
        { file: [pdf("v2"), "prices-2026.pdf"] },
        { id },
      ),
    );
    expect(replaced.headers.get("location")).toBe(
      `/cms/files/${id}?replaced=1`,
    );
    const after = await getFileById(id);
    expect(after?.name).toBe("Prices 2026");
    expect(after?.version).toBe(2);
    expect(after?.url).not.toBe(before?.url);

    const same = await files.replace(
      await post(
        `/cms/files/${id}/replace`,
        { file: [pdf("v2"), "again.pdf"] },
        { id },
      ),
    );
    expect(same.headers.get("location")).toBe(`/cms/files/${id}?unchanged=1`);

    const notPdf = await files.replace(
      await post(
        `/cms/files/${id}/replace`,
        { file: [new Blob(["plain text"]), "x.pdf"] },
        { id },
      ),
    );
    expect(await notPdf.text()).toContain("That file isn't a PDF.");
  });

  test("delete lists what links to the file and needs the confirm to cover it", async () => {
    const { id } = await uploaded();
    await seedBlockType(
      db,
      block(
        "cta",
        { label: "CTA" },
        { heading: text(), button: link({ required: false }) },
        () => null,
      ),
    );
    const slotId = await seedSlot(db, {
      name: "home.cta",
      label: "Home call to action",
      blockName: "cta",
    });
    const saved = await saveSlotDraft({
      slotId,
      content: {
        heading: "Prices",
        button: { type: "file", fileId: id, label: "Download" },
      },
      baseRevisionId: null,
      actorId: null,
    });
    expect(saved.ok).toBe(true);

    const confirm = await (
      await files.confirmDelete(get(`/cms/files/${id}/delete`, { id }))
    ).text();
    expect(confirm).toContain("Linked from 1 slot");
    expect(confirm).toContain(`href="/cms/slots/${slotId}"`);
    expect(confirm).toContain("Delete anyway");
    expect(confirm).toContain('name="uses" value="1"');

    // A post that saw no uses is sent back to the confirm with the list.
    const stale = await files.destroy(
      await post(`/cms/files/${id}/delete`, { uses: "0" }, { id }),
    );
    expect(stale.status).toBe(200);
    expect(await stale.text()).toContain("Something started linking");
    expect(await getFileById(id)).not.toBeNull();

    const deleted = await files.destroy(
      await post(`/cms/files/${id}/delete`, { uses: "1" }, { id }),
    );
    expect(deleted.headers.get("location")).toBe("/cms/files?deleted=1");
    expect(await getFileById(id)).toBeNull();
    expect(storage.objects.size).toBe(0);
  });

  test("an unknown or malformed id is a 404", async () => {
    const missing = "33333333-3333-4333-8333-333333333333";
    expect(
      (await files.show(get(`/cms/files/${missing}`, { id: missing }))).status,
    ).toBe(404);
    expect(
      (await files.show(get("/cms/files/nope", { id: "nope" }))).status,
    ).toBe(404);
  });
});
