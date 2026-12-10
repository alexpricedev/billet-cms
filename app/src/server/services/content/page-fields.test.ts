import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  block,
  collection,
  date,
  number,
  pageType,
  ref,
  select,
  text,
} from "@alexpricedev/billet-cms/fields";
import { createCmsPages } from "@alexpricedev/billet-cms/server";
import {
  seedBlockType,
  seedCollection,
  seedPageType,
} from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

import {
  type CollectionRecord,
  createPage,
  getCollectionByName,
  getLatestRevision,
  publishPage,
  publishRecord,
  savePageDraft,
  saveRecordDraft,
} from "./index";

const prose = block("prose", { label: "Prose" }, { body: text() }, () => null);

const people = collection("people", { fields: { name: text() } });

const event = pageType("event", {
  allowedBlocks: [prose],
  fields: {
    start: date({ time: true, required: false }),
    price: number({ min: 0, required: false }),
    format: select({ options: ["talk", "workshop"], required: false }),
    speaker: ref("people", { required: false }),
  },
});

describe("a page type's own fields", () => {
  let editorId: string;
  let peopleCollection: CollectionRecord;

  beforeEach(async () => {
    await cleanupTestData(connection);
    await seedBlockType(connection, prose);
    await seedCollection(connection, people);
    await seedPageType(connection, event);
    peopleCollection = (await getCollectionByName(
      "people",
    )) as CollectionRecord;
    editorId = (await seedIdentity(connection, "editor@example.com")).id;
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const reader = () =>
    createCmsPages({
      sql: connection,
      now: () => Date.now(),
      versionPollMs: 0,
      onSkip: () => {},
    });

  const newPage = async (url: string): Promise<string> => {
    const created = await createPage({
      pageType: "event",
      url,
      title: url.slice(1),
    });
    if (!created.ok) throw new Error("create failed");
    return created.page.id;
  };

  const save = async (pageId: string, fields: Record<string, unknown>) =>
    savePageDraft({
      pageId,
      content: { blocks: [{ type: "prose", body: "Hello" }], fields },
      baseRevisionId: (await getLatestRevision("page", pageId))?.id ?? null,
      actorId: editorId,
    });

  const speaker = async (name: string): Promise<string> => {
    const saved = await saveRecordDraft({
      collection: peopleCollection,
      recordId: null,
      content: { name },
      baseRevisionId: null,
      actorId: editorId,
    });
    if (!saved.ok) throw new Error("record save failed");
    await publishRecord({
      collection: peopleCollection,
      recordId: saved.recordId,
    });
    return saved.recordId;
  };

  const live = async (
    url: string,
    fields: Record<string, unknown>,
  ): Promise<string> => {
    const pageId = await newPage(url);
    const saved = await save(pageId, fields);
    if (!saved.ok) throw new Error(`save failed: ${JSON.stringify(saved)}`);
    const published = await publishPage({ pageId });
    if (!published.ok) throw new Error("publish failed");
    return pageId;
  };

  test("drafts the fields with the blocks, and the site reads them published", async () => {
    const ada = await speaker("Ada");
    await live("/launch", {
      start: "2027-01-10T18:30",
      price: 12.5,
      format: "talk",
      speaker: ada,
    });

    const page = await reader().getPage("/launch");

    expect(page?.fields).toEqual({
      start: "2027-01-10T18:30",
      price: 12.5,
      format: "talk",
      speaker: ada,
    });
    expect(page?.blocks).toEqual([{ type: "prose", body: "Hello" }]);
  });

  test("refuses an invalid field with a path the form can mark", async () => {
    const pageId = await newPage("/bad");
    const result = await save(pageId, {
      start: "2027-02-30T10:00",
      price: -1,
      format: "dance",
    });

    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== "invalid") return;
    const paths = result.issues.map((issue) => issue.path).sort();
    expect(paths).toEqual(["fields.format", "fields.price", "fields.start"]);
  });

  test("refuses a ref to a record that doesn't exist", async () => {
    const pageId = await newPage("/ghost");
    const result = await save(pageId, {
      speaker: "00000000-0000-4000-8000-000000000000",
    });

    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== "invalid") return;
    expect(result.issues).toEqual([
      {
        path: "fields.speaker",
        message: "That record doesn't exist. Choose another.",
      },
    ]);
  });

  test("keeps a value for a field the page type no longer declares", async () => {
    const pageId = await newPage("/kept");
    const first = await savePageDraft({
      pageId,
      content: {
        blocks: [{ type: "prose", body: "Hi" }],
        fields: { price: 3, venue: "Hall" },
      },
      baseRevisionId: null,
      actorId: editorId,
    });
    expect(first.ok).toBe(true);

    const second = await save(pageId, { price: 4 });
    expect(second.ok).toBe(true);
    const latest = await getLatestRevision("page", pageId);
    expect(latest?.content.fields).toEqual({ venue: "Hall", price: 4 });
  });

  test("listPages filters and orders by the fields, with a total", async () => {
    await live("/past", {
      start: "2026-01-01T10:00",
      price: 5,
      format: "talk",
    });
    await live("/soon", {
      start: "2027-01-01T10:00",
      price: 20,
      format: "workshop",
    });
    await live("/later", {
      start: "2027-06-01T10:00",
      price: 0,
      format: "talk",
    });
    await newPage("/unpublished");

    const read = reader();
    const upcoming = await read.listPages({
      type: "event",
      where: { start: { gte: "2026-12-07T00:00" } },
      orderBy: { field: "start" },
    });
    expect(upcoming.pages.map((page) => page.url)).toEqual(["/soon", "/later"]);
    expect(upcoming.total).toBe(2);

    const cheapest = await read.listPages({
      type: "event",
      orderBy: { field: "price" },
      limit: 1,
    });
    expect(cheapest.pages.map((page) => page.url)).toEqual(["/later"]);
    expect(cheapest.total).toBe(3);

    const talks = await read.listPages({
      type: "event",
      where: { format: "talk" },
    });
    expect(talks.pages.map((page) => page.url)).toEqual(["/later", "/past"]);

    await expect(
      read.listPages({ type: "event", where: { venue: "Hall" } }),
    ).rejects.toThrow('has no field "venue"');
  });

  test("listPages under a page returns its children in the order it sets", async () => {
    await seedPageType(
      connection,
      pageType("listing", {
        allowedBlocks: [prose],
        children: { order: "title" },
      }),
    );
    const parent = await createPage({
      pageType: "listing",
      url: "/events",
      title: "Events",
    });
    expect(parent.ok).toBe(true);
    await live("/events/zebra", {});
    await live("/events/aardvark", {});
    await live("/elsewhere", {});

    const read = reader();
    const under = await read.listPages({ type: "event", under: "/events" });
    expect(under.pages.map((page) => page.url)).toEqual([
      "/events/aardvark",
      "/events/zebra",
    ]);

    // Without a rule the order is the manual one: moved pages first.
    await connection`UPDATE cms_page_types SET children = NULL WHERE name = 'listing'`;
    await connection`UPDATE cms_pages SET position = 1 WHERE url = '/events/zebra'`;
    await connection`UPDATE cms_meta SET content_version = content_version + 1`;
    const manual = await reader().listPages({
      type: "event",
      under: "/events/",
    });
    expect(manual.pages.map((page) => page.url)).toEqual([
      "/events/zebra",
      "/events/aardvark",
    ]);
  });

  test("a page preview lists that page's draft fields", async () => {
    const pageId = await live("/moved", {
      start: "2026-01-01T10:00",
      price: 5,
      format: "talk",
    });
    const saved = await save(pageId, {
      start: "2027-03-01T10:00",
      price: 5,
      format: "talk",
    });
    expect(saved.ok).toBe(true);

    const read = reader();
    const where = { start: { gte: "2026-12-07T00:00" } };
    expect((await read.listPages({ type: "event", where })).total).toBe(0);

    const previewed = await read.listPages({
      type: "event",
      where,
      preview: { subjectType: "page", subjectId: pageId },
    });
    expect(previewed.pages.map((page) => page.fields.start)).toEqual([
      "2027-03-01T10:00",
    ]);
  });
});
