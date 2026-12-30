import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { FieldMetadata } from "@alexpricedev/billet-cms/contract";
import {
  block,
  blockStoredSchema,
  collection,
  collectionStoredSchema,
  group,
  image,
  link,
  list,
  pageType,
  pageTypeStoredSchema,
  richText,
  tag,
  text,
} from "@alexpricedev/billet-cms/fields";
import {
  seedBlockType,
  seedCollection,
  seedMenu,
  seedPageType,
  seedSlot,
} from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

import { db } from "../database";
import {
  ALL_SCREENS,
  bumpContentVersion,
  type DeclaredScreens,
  declaredScreens,
  declaredSidebar,
  screensFor,
} from "./index";

const NONE: DeclaredScreens = {
  pages: false,
  slots: false,
  menus: false,
  collections: false,
  tags: false,
  media: false,
  files: false,
  videos: false,
};

const plain = block(
  "plain",
  { label: "Plain" },
  { heading: text() },
  () => null,
);

const blockRow = (definition: Parameters<typeof blockStoredSchema>[0]) => ({
  source: "block" as const,
  fields: blockStoredSchema(definition).fields,
});
const NO_FIELDS: FieldMetadata[] = [];

describe("screensFor", () => {
  test("shows every screen when nothing is declared yet", () => {
    expect(screensFor([])).toEqual(ALL_SCREENS);
  });

  test("a page type shows Pages, and Media for its social image", () => {
    const landing = pageType("landing", { allowedBlocks: [plain] });
    expect(
      screensFor([
        blockRow(plain),
        {
          source: "pageType",
          fields: pageTypeStoredSchema(landing).fields ?? NO_FIELDS,
        },
      ]),
    ).toEqual({ ...NONE, pages: true, media: true });
  });

  test("a slot shows Shared content and nothing else", () => {
    expect(
      screensFor([blockRow(plain), { source: "slot", fields: NO_FIELDS }]),
    ).toEqual({ ...NONE, slots: true });
  });

  test("a menu shows Menus, and Files, since an item can link to one", () => {
    expect(screensFor([{ source: "menu", fields: NO_FIELDS }])).toEqual({
      ...NONE,
      menus: true,
      files: true,
    });
  });

  test("a collection shows Collections", () => {
    const people = collection("people", { fields: { name: text() } });
    expect(
      screensFor([
        {
          source: "collection",
          fields: collectionStoredSchema(people).fields,
        },
      ]),
    ).toEqual({ ...NONE, collections: true });
  });

  test("a tag() in a group in a list in a collection shows Tags", () => {
    const events = collection("events", {
      fields: {
        title: text(),
        sessions: list(group({ name: text(), topics: tag({ many: true }) })),
      },
    });
    expect(
      screensFor([
        {
          source: "collection",
          fields: collectionStoredSchema(events).fields,
        },
      ]),
    ).toEqual({ ...NONE, collections: true, tags: true });
  });

  test("a link() only in a page type's page fields shows Files", () => {
    const article = pageType("article", {
      allowedBlocks: [plain],
      fields: { more: link({ required: false }) },
    });
    expect(
      screensFor([
        blockRow(plain),
        {
          source: "pageType",
          fields: pageTypeStoredSchema(article).fields ?? NO_FIELDS,
        },
      ]),
    ).toEqual({ ...NONE, pages: true, media: true, files: true });
  });

  test("rich text in a block shows Files; an image() shows Media", () => {
    const body = block(
      "body",
      { label: "Body" },
      { text: richText() },
      () => null,
    );
    const gallery = block(
      "gallery",
      { label: "Gallery" },
      { pictures: list(image()) },
      () => null,
    );
    expect(
      screensFor([
        blockRow(body),
        blockRow(gallery),
        { source: "slot", fields: NO_FIELDS },
      ]),
    ).toEqual({ ...NONE, slots: true, files: true, media: true });
  });
});

describe("declaredScreens", () => {
  beforeEach(async () => {
    await cleanupTestData(db);
    await bumpContentVersion(db);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  test("shows every screen before the site's first publish", async () => {
    expect(await declaredScreens()).toEqual(ALL_SCREENS);
  });

  test("reads the live definitions, and ignores removed ones", async () => {
    const tagged = block(
      "tagged",
      { label: "Tagged" },
      { labels: tag({ many: true }) },
      () => null,
    );
    await seedBlockType(db, tagged);
    await seedSlot(db, { name: "footer", blockName: "tagged" });
    await seedMenu(db, { name: "old", removed: true });
    await seedCollection(
      db,
      collection("faqs", { fields: { question: text() } }),
    );
    await db`UPDATE cms_collections SET removed_at = now()`;
    await bumpContentVersion(db);

    expect(await declaredScreens()).toEqual({
      ...NONE,
      slots: true,
      tags: true,
    });
  });

  test("answers from its cache until content_version moves", async () => {
    await seedBlockType(db, plain);
    await seedPageType(db, pageType("landing", { allowedBlocks: [plain] }));
    await bumpContentVersion(db);
    const before = await declaredScreens();
    expect(before.pages).toBe(true);
    expect(before.menus).toBe(false);

    // A write that doesn't bump the version is invisible: the cache holds.
    await seedMenu(db, { name: "header" });
    expect((await declaredScreens()).menus).toBe(false);

    // A publish bumps it, and the next request reads the schema again.
    await bumpContentVersion(db);
    expect((await declaredScreens()).menus).toBe(true);
  });

  test("has no sidebar links until a site publishes some", async () => {
    expect((await declaredSidebar()).links).toEqual([]);
  });

  test("reads the site's sidebar links in order, cached on the same version", async () => {
    await db`
      INSERT INTO cms_sidebar_links (position, label, href, icon) VALUES
        (1, 'Your account', '/account', 'user'),
        (0, 'Editors', '/admin/editors', 'users'),
        (2, 'Retired', '/old', 'no-such-icon')
    `;
    await bumpContentVersion(db);

    // In position order; a row naming an icon the CMS can't draw is dropped.
    expect((await declaredSidebar()).links).toEqual([
      { label: "Editors", href: "/admin/editors", icon: "users" },
      { label: "Your account", href: "/account", icon: "user" },
    ]);

    await db`DELETE FROM cms_sidebar_links`;
    expect((await declaredSidebar()).links).toHaveLength(2);
    await bumpContentVersion(db);
    expect((await declaredSidebar()).links).toEqual([]);
  });
});
