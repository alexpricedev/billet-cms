import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import {
  block,
  type LinkValue,
  link,
  type RichTextDocument,
  richText,
  text,
} from "@alexpricedev/billet-cms/fields";
import {
  createCmsFiles,
  createCmsPages,
  createContentReader,
  getFileByName,
  renderRichText,
} from "@alexpricedev/billet-cms/server";
import { createMemoryStorage } from "@alexpricedev/billet-storage";
import { seedBlockType, seedMenu, seedSlot } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";

/**
 * The site's side of a file link, against real tables: the CMS writes files
 * and content through its services, and the package's readers — a site's own
 * code — read them back. What this proves is that a link stored by id follows
 * a replace and drops with a delete, in a link field, a rich text document and
 * a menu alike.
 */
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
import { setMediaStorageForTest } from "../media";
import { createFile, deleteFile, renameFile, replaceFile } from "./files";

const pdf = (body: string): Uint8Array =>
  new TextEncoder().encode(`%PDF-1.7\n${body}\n%%EOF\n`);

const download = block(
  "download",
  { label: "Download" },
  { heading: text(), button: link(), body: richText() },
  () => null,
);

const linkedDoc = (fileId: string): RichTextDocument => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Read " },
        {
          type: "text",
          text: "the price list",
          marks: [{ type: "link", attrs: { fileId } }],
        },
        { type: "text", text: "." },
      ],
    },
  ],
});

describe("file links on the site", () => {
  let fileId: string;
  // The readers poll `content_version`; each case moves this clock past the
  // poll interval before it reads again, so a write is seen at once.
  let now = 0;
  const later = () => {
    now += 5_000;
  };

  beforeEach(async () => {
    await cleanupTestData(connection);
    setMediaStorageForTest(
      createMemoryStorage({ publicBaseUrl: "https://media.test" }),
    );
    now = 0;
    const created = await createFile({
      bytes: pdf("v1"),
      filename: "price-list.pdf",
      name: "Price list",
      actorId: null,
    });
    if (!created.ok) throw new Error("upload failed");
    fileId = created.file.id;

    await seedBlockType(connection, download);
    const slotId = await seedSlot(connection, {
      name: "home.download",
      blockName: "download",
    });
    const saved = await saveSlotDraft({
      slotId,
      content: {
        heading: "Prices",
        button: { type: "file", fileId, label: "Download" },
        body: linkedDoc(fileId),
      },
      baseRevisionId: null,
      actorId: null,
    });
    if (!saved.ok) throw new Error(JSON.stringify(saved));
    await publishSlot({ slotId });

    const menuId = await seedMenu(connection, { name: "footer" });
    const menu = await saveMenuDraft({
      menuId,
      content: { items: [{ link: { type: "file", fileId } }] },
      baseRevisionId: null,
      actorId: null,
    });
    if (!menu.ok) throw new Error(JSON.stringify(menu));
    await publishMenu({ menuId });
  });

  afterEach(() => {
    setMediaStorageForTest(undefined);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const readers = () => {
    const options = { sql: connection, now: () => now, onSkip: () => {} };
    return {
      content: createContentReader(options),
      pages: createCmsPages(options),
      files: createCmsFiles(options),
    };
  };

  /** The slot's link field, which the block requires, asserted present. */
  const buttonOf = (slot: { button?: LinkValue } | null): LinkValue => {
    if (!slot?.button) throw new Error("the slot has no button");
    return slot.button;
  };

  const url = (version: number, name: string) =>
    `https://media.test/files/${fileId}/${version}/${name}`;

  test("the files reader answers by id, by original filename and as a list", async () => {
    const { files } = readers();
    const byId = await files.getFile(fileId);
    expect(byId).toMatchObject({
      id: fileId,
      name: "Price list",
      filename: "price-list.pdf",
      url: url(1, "price-list.pdf"),
      contentType: "application/pdf",
    });
    expect(byId?.size).toBe(pdf("v1").length);
    expect(byId?.updatedAt).toBeInstanceOf(Date);
    expect((await files.getFileByName("PRICE-LIST.pdf"))?.id).toBe(fileId);
    expect(await files.getFileByName("missing.pdf")).toBeNull();
    expect((await files.listFiles()).map((file) => file.id)).toEqual([fileId]);
    // The process-wide form a site calls with its pool.
    expect((await getFileByName(connection, "price-list.pdf"))?.id).toBe(
      fileId,
    );
  });

  test("a link field, rich text and a menu all read the file's URL", async () => {
    const { content, pages } = readers();
    const slot = await content.getSlot("home.download", { block: download });
    expect(slot).not.toBeNull();
    expect(await pages.resolveLink(buttonOf(slot))).toBe(
      url(1, "price-list.pdf"),
    );
    expect(renderRichText(slot?.body as RichTextDocument)).toContain(
      `<a href="${url(1, "price-list.pdf")}">the price list</a>`,
    );
    expect(await content.getMenu("footer")).toEqual([
      {
        href: url(1, "price-list.pdf"),
        label: "Price list",
        description: null,
        newTab: false,
        children: [],
      },
    ]);
  });

  test("after a replace and a rename every link follows, with nothing republished", async () => {
    const { content, pages } = readers();
    await content.getSlot("home.download");
    await content.getMenu("footer");

    const replaced = await replaceFile(fileId, {
      bytes: pdf("v2"),
      filename: "price-list-2026.pdf",
      actorId: null,
    });
    expect(replaced.ok).toBe(true);
    await renameFile(fileId, "Prices 2026", null);
    later();

    const next = url(2, "price-list-2026.pdf");
    const slot = await content.getSlot("home.download", { block: download });
    expect(await pages.resolveLink(buttonOf(slot))).toBe(next);
    expect(renderRichText(slot?.body as RichTextDocument)).toContain(
      `<a href="${next}">the price list</a>`,
    );
    expect(await content.getMenu("footer")).toEqual([
      {
        href: next,
        label: "Prices 2026",
        description: null,
        newTab: false,
        children: [],
      },
    ]);
  });

  test("after a delete the links drop and the words stay", async () => {
    const { content, pages } = readers();
    await content.getSlot("home.download");

    expect((await deleteFile(fileId, { force: true })).ok).toBe(true);
    later();

    const slot = await content.getSlot("home.download", { block: download });
    expect(await pages.resolveLink(buttonOf(slot))).toBeNull();
    const html = renderRichText(slot?.body as RichTextDocument);
    expect(html).toContain("<p>Read the price list.</p>");
    expect(html).not.toContain("<a");
    expect(await content.getMenu("footer")).toEqual([]);
  });
});
