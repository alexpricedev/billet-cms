import { beforeEach, describe, expect, mock, test } from "bun:test";
import { MAX_FILE_UPLOAD_BYTES } from "@alexpricedev/billet-cms/contract";
import { block, link, richText, text } from "@alexpricedev/billet-cms/fields";
import { createMemoryStorage } from "@alexpricedev/billet-storage";
import { seedBlockType, seedMenu, seedSlot } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

import {
  publishMenu,
  publishSlot,
  saveMenuDraft,
  saveSlotDraft,
} from "../content";
import { db } from "../database";
import {
  cleanFilename,
  createFile,
  deleteFile,
  fileObjectKey,
  getFileById,
  getFileUsage,
  isPdf,
  listFiles,
  renameFile,
  replaceFile,
} from "./files";

/** A minimal file that starts the way every PDF does. */
const pdf = (body = "hello"): Uint8Array =>
  new TextEncoder().encode(`%PDF-1.7\n${body}\n%%EOF\n`);

const PNG_SIGNATURE = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);

const ctaBlock = block(
  "cta",
  { label: "Call to action" },
  { heading: text(), button: link({ required: false }), body: richText() },
  () => null,
);

const fileLinkMark = (fileId: string) => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "the report",
          marks: [{ type: "link", attrs: { fileId } }],
        },
      ],
    },
  ],
});

const upload = async (
  storage = createMemoryStorage(),
  body = "hello",
  filename = "Annual Report 2026.pdf",
) => {
  const result = await createFile({
    bytes: pdf(body),
    filename,
    actorId: null,
    storage,
  });
  if (!result.ok) throw new Error(result.issues[0].message);
  return { storage, file: result.file, reused: result.reused };
};

describe("isPdf and cleanFilename", () => {
  test("isPdf reads the signature, not the name", () => {
    expect(isPdf(pdf())).toBe(true);
    expect(isPdf(PNG_SIGNATURE)).toBe(false);
    expect(isPdf(new TextEncoder().encode("%PDF"))).toBe(false);
  });

  test("cleanFilename keeps the last segment and always ends .pdf", () => {
    expect(cleanFilename("C:\\Users\\me\\report.pdf")).toBe("report.pdf");
    expect(cleanFilename("../../etc/report")).toBe("report.pdf");
    expect(cleanFilename("Report.PDF")).toBe("Report.PDF");
    expect(cleanFilename("")).toBe("file.pdf");
    expect(cleanFilename("bad\u0000name.pdf")).toBe("badname.pdf");
  });

  test("the object key names the id, the version and a slug of the name", () => {
    expect(fileObjectKey("abc", 3, "Annual Report (Final).pdf")).toBe(
      "files/abc/3/annual-report-final.pdf",
    );
  });
});

describe("createFile", () => {
  beforeEach(async () => {
    await cleanupTestData(db);
  });

  test("stores the bytes unchanged under files/<id>/1/<slug>.pdf", async () => {
    const { storage, file } = await upload();
    expect(file.name).toBe("Annual Report 2026");
    expect(file.filename).toBe("Annual Report 2026.pdf");
    expect(file.version).toBe(1);
    expect(file.objectKey).toBe(`files/${file.id}/1/annual-report-2026.pdf`);
    expect(file.url).toBe(`https://storage.test/${file.objectKey}`);
    const stored = storage.objects.get(file.objectKey);
    expect(stored?.contentType).toBe("application/pdf");
    expect(stored?.body).toEqual(pdf());
  });

  test("takes a display name when one is given", async () => {
    const result = await createFile({
      bytes: pdf(),
      filename: "ar.pdf",
      name: "  Annual report  ",
      actorId: null,
      storage: createMemoryStorage(),
    });
    expect(result.ok && result.file.name).toBe("Annual report");
  });

  test("refuses a file that isn't a PDF, whatever it is called", async () => {
    const storage = createMemoryStorage();
    const result = await createFile({
      bytes: PNG_SIGNATURE,
      filename: "renamed.pdf",
      actorId: null,
      storage,
    });
    expect(result).toEqual({
      ok: false,
      issues: [
        {
          field: "file",
          message: "That file isn't a PDF. Only PDFs can be uploaded.",
        },
      ],
    });
    expect(storage.objects.size).toBe(0);
    expect(await listFiles()).toEqual([]);
  });

  test("refuses a file over the cap, and an empty one", async () => {
    const big = new Uint8Array(MAX_FILE_UPLOAD_BYTES + 1);
    big.set(pdf());
    const over = await createFile({
      bytes: big,
      filename: "big.pdf",
      actorId: null,
      storage: createMemoryStorage(),
    });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.issues[0].message).toContain("larger than 25 MB");

    const empty = await createFile({
      bytes: new Uint8Array(),
      filename: "empty.pdf",
      actorId: null,
      storage: createMemoryStorage(),
    });
    expect(empty.ok).toBe(false);
  });

  test("identical bytes answer with the existing file and write nothing", async () => {
    const { storage, file } = await upload();
    const again = await createFile({
      bytes: pdf(),
      filename: "copy.pdf",
      actorId: null,
      storage,
    });
    expect(again.ok && again.reused).toBe(true);
    expect(again.ok && again.file.id).toBe(file.id);
    expect(storage.objects.size).toBe(1);
    expect(await listFiles()).toHaveLength(1);
  });

  test("says so when no bucket is configured", async () => {
    const result = await createFile({
      bytes: pdf(),
      filename: "a.pdf",
      actorId: null,
      storage: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0].message).toContain("aren't set up");
  });

  test("every write moves content_version, so site readers re-read", async () => {
    const before = (await db`
      SELECT content_version FROM cms_meta WHERE id = 1
    `) as { content_version: number }[];
    await upload();
    const after = (await db`
      SELECT content_version FROM cms_meta WHERE id = 1
    `) as { content_version: number }[];
    expect(Number(after[0].content_version)).toBe(
      Number(before[0].content_version) + 1,
    );
  });
});

describe("replaceFile", () => {
  beforeEach(async () => {
    await cleanupTestData(db);
  });

  test("keeps the id and name, moves to a new key, and drops the old object", async () => {
    const { storage, file } = await upload();
    const result = await replaceFile(file.id, {
      bytes: pdf("second edition"),
      filename: "annual-report-v2.pdf",
      actorId: null,
      storage,
    });
    if (!result.ok) throw new Error("replace failed");
    expect(result.unchanged).toBe(false);
    expect(result.file.id).toBe(file.id);
    expect(result.file.name).toBe(file.name);
    expect(result.file.version).toBe(2);
    expect(result.file.filename).toBe("annual-report-v2.pdf");
    expect(result.file.objectKey).toBe(
      `files/${file.id}/2/annual-report-v2.pdf`,
    );
    expect(result.file.url).not.toBe(file.url);
    expect(storage.objects.has(file.objectKey)).toBe(false);
    expect(storage.objects.get(result.file.objectKey)?.body).toEqual(
      pdf("second edition"),
    );
    expect((await getFileById(file.id))?.url).toBe(result.file.url);
  });

  test("the bytes it already holds change nothing", async () => {
    const { storage, file } = await upload();
    const result = await replaceFile(file.id, {
      bytes: pdf(),
      filename: "other.pdf",
      actorId: null,
      storage,
    });
    expect(result.ok && result.unchanged).toBe(true);
    expect((await getFileById(file.id))?.version).toBe(1);
  });

  test("refuses a non-PDF and an unknown id", async () => {
    const { storage, file } = await upload();
    const refused = await replaceFile(file.id, {
      bytes: PNG_SIGNATURE,
      filename: "x.pdf",
      actorId: null,
      storage,
    });
    expect(refused).toMatchObject({ ok: false, reason: "invalid" });
    expect((await getFileById(file.id))?.version).toBe(1);

    const missing = await replaceFile("33333333-3333-4333-8333-333333333333", {
      bytes: pdf("new"),
      filename: "x.pdf",
      actorId: null,
      storage,
    });
    expect(missing).toEqual({ ok: false, reason: "not-found" });
  });
});

describe("renameFile and listFiles", () => {
  beforeEach(async () => {
    await cleanupTestData(db);
  });

  test("renames without touching the address", async () => {
    const { file } = await upload();
    const result = await renameFile(file.id, "Report", null);
    expect(result.ok && result.file.name).toBe("Report");
    expect(result.ok && result.file.url).toBe(file.url);
    expect(await renameFile(file.id, "   ", null)).toMatchObject({
      ok: false,
      reason: "invalid",
    });
  });

  test("lists by name and searches name and filename", async () => {
    const storage = createMemoryStorage();
    await upload(storage, "one", "zebra.pdf");
    await upload(storage, "two", "Apple price list.pdf");
    expect((await listFiles()).map((file) => file.name)).toEqual([
      "Apple price list",
      "zebra",
    ]);
    expect(
      (await listFiles({ search: "PRICE" })).map((file) => file.name),
    ).toEqual(["Apple price list"]);
    expect(await listFiles({ search: "100%" })).toEqual([]);
  });
});

describe("getFileUsage and deleteFile", () => {
  beforeEach(async () => {
    await cleanupTestData(db);
  });

  test("names the slots and menus linking to a file, published or draft", async () => {
    const { storage, file } = await upload();
    await seedBlockType(db, ctaBlock);
    const slotId = await seedSlot(db, { name: "home.cta", blockName: "cta" });
    const menuId = await seedMenu(db, { name: "footer", label: "Footer" });

    expect(await getFileUsage(file.id)).toEqual([]);

    const saved = await saveSlotDraft({
      slotId,
      content: {
        heading: "Read it",
        button: { type: "file", fileId: file.id, label: "Download" },
        body: fileLinkMark(file.id),
      },
      baseRevisionId: null,
      actorId: null,
    });
    expect(saved.ok).toBe(true);
    // A draft-only link counts: publishing it would link to nothing.
    expect(await getFileUsage(file.id)).toMatchObject([
      { kind: "slot", id: slotId, published: false, draft: true },
    ]);
    expect((await publishSlot({ slotId })).ok).toBe(true);

    const menu = await saveMenuDraft({
      menuId,
      content: { items: [{ link: { type: "file", fileId: file.id } }] },
      baseRevisionId: null,
      actorId: null,
    });
    expect(menu.ok).toBe(true);
    expect((await publishMenu({ menuId })).ok).toBe(true);

    const usage = await getFileUsage(file.id);
    expect(usage).toHaveLength(2);
    expect(usage).toContainEqual(
      expect.objectContaining({
        kind: "slot",
        id: slotId,
        published: true,
        draft: false,
      }),
    );
    expect(usage).toContainEqual(
      expect.objectContaining({ kind: "menu", id: menuId, published: true }),
    );

    // Refused while linked; forced, the row and the object go.
    const refused = await deleteFile(file.id, { storage });
    expect(refused).toMatchObject({ ok: false, reason: "in-use" });
    expect(await getFileById(file.id)).not.toBeNull();

    // A confirm that showed one use doesn't cover two.
    expect(await deleteFile(file.id, { seenUses: 1, storage })).toMatchObject({
      ok: false,
      reason: "in-use",
    });

    const forced = await deleteFile(file.id, { seenUses: 2, storage });
    expect(forced.ok).toBe(true);
    expect(await getFileById(file.id)).toBeNull();
    expect(storage.objects.has(file.objectKey)).toBe(false);
  });

  test("an unused file deletes without force; an unknown id is not-found", async () => {
    const { storage, file } = await upload();
    expect((await deleteFile(file.id, { storage })).ok).toBe(true);
    expect(await deleteFile(file.id, { storage })).toEqual({
      ok: false,
      reason: "not-found",
    });
  });
});
