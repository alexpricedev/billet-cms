import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  boolean,
  collection,
  date,
  number,
  ref,
  select,
  text,
} from "@alexpricedev/billet-cms/fields";
import { createRecordReader } from "@alexpricedev/billet-cms/server";
import { seedCollection } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

// The reader takes the site's own pool, so it gets the same test connection
// the CMS services write through.
import {
  type CollectionRecord,
  deleteRecord,
  getCollectionByName,
  getLatestRevision,
  publishRecord,
  saveRecordDraft,
  unpublishRecord,
} from "./index";

const events = collection("events", {
  fields: {
    name: text({ max: 80 }),
    start: date({ time: true }),
    price: number({ min: 0 }),
    online: boolean(),
    kind: select({ options: ["talk", "workshop"] }),
    regions: select({ options: ["london", "north", "wales"], many: true }),
  },
  order: { field: "start" },
});

const faqs = collection("faqs", {
  fields: { question: text({ max: 120 }) },
});

const guides = collection("guides", {
  fields: { title: text(), faqs: ref("faqs", { many: true }) },
});

describe("site record reader", () => {
  let editorId: string;
  let eventsCollection: CollectionRecord;
  let faqsCollection: CollectionRecord;

  beforeEach(async () => {
    await cleanupTestData(connection);
    await seedCollection(connection, events);
    await seedCollection(connection, faqs);
    await seedCollection(connection, guides);
    eventsCollection = (await getCollectionByName(
      "events",
    )) as CollectionRecord;
    faqsCollection = (await getCollectionByName("faqs")) as CollectionRecord;
    editorId = (await seedIdentity(connection, "editor@example.com")).id;
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const reader = (onSkip?: (message: string) => void) =>
    createRecordReader({
      sql: connection,
      now: () => Date.now(),
      versionPollMs: 0,
      onSkip: onSkip ?? (() => {}),
    });

  /** Save and publish a record, returning its id. */
  const live = async (
    target: CollectionRecord,
    content: Record<string, unknown>,
    publish = true,
  ): Promise<string> => {
    const saved = await saveRecordDraft({
      collection: target,
      recordId: null,
      content,
      baseRevisionId: null,
      actorId: editorId,
    });
    if (!saved.ok) throw new Error(`save failed: ${JSON.stringify(saved)}`);
    if (publish) {
      const published = await publishRecord({
        collection: target,
        recordId: saved.recordId,
      });
      if (!published.ok) throw new Error("publish failed");
    }
    return saved.recordId;
  };

  const event = (
    name: string,
    start: string,
    extra: Record<string, unknown> = {},
  ) => ({
    name,
    start,
    price: 10,
    online: false,
    kind: "talk",
    regions: ["london"],
    ...extra,
  });

  const names = (list: { content: Record<string, unknown> }[]) =>
    list.map((record) => record.content.name);

  test("reads published records only, in the collection's own order", async () => {
    await live(eventsCollection, event("Later", "2027-03-01T18:00"));
    await live(eventsCollection, event("Sooner", "2027-01-10T09:30"));
    await live(eventsCollection, event("Draft", "2026-12-24T12:00"), false);

    const result = await reader().listRecords("events");

    expect(names(result.records)).toEqual(["Sooner", "Later"]);
    expect(result.total).toBe(2);
  });

  test("filters by equality, select membership and date comparison", async () => {
    await live(eventsCollection, event("Past talk", "2026-01-01T10:00"));
    await live(
      eventsCollection,
      event("Welsh workshop", "2027-02-01T10:00", {
        kind: "workshop",
        regions: ["wales", "north"],
      }),
    );
    await live(
      eventsCollection,
      event("Online talk", "2027-03-01T10:00", { online: true }),
    );

    const read = reader();
    const upcoming = await read.listRecords("events", {
      where: { start: { gte: "2026-12-07T00:00" } },
    });
    expect(names(upcoming.records)).toEqual(["Welsh workshop", "Online talk"]);

    const inWales = await read.listRecords("events", {
      where: { regions: "wales" },
    });
    expect(names(inWales.records)).toEqual(["Welsh workshop"]);

    const northOrLondon = await read.listRecords("events", {
      where: { regions: { in: ["north", "nowhere"] } },
    });
    expect(names(northOrLondon.records)).toEqual(["Welsh workshop"]);

    const online = await read.listRecords("events", {
      where: { online: true, kind: "talk" },
    });
    expect(names(online.records)).toEqual(["Online talk"]);

    const talks = await read.listRecords("events", {
      where: { kind: { in: ["talk"] } },
    });
    expect(names(talks.records)).toEqual(["Past talk", "Online talk"]);
  });

  test("orders numbers as numbers, and pages with a total", async () => {
    for (const [name, price] of [
      ["Nine", 9],
      ["Hundred", 100],
      ["Twenty", 20],
    ] as const) {
      await live(eventsCollection, event(name, "2027-01-01T10:00", { price }));
    }

    const page = await reader().listRecords("events", {
      orderBy: { field: "price", direction: "desc" },
      limit: 2,
      offset: 1,
    });

    expect(names(page.records)).toEqual(["Twenty", "Nine"]);
    expect(page.total).toBe(3);
  });

  test("refuses a filter on a field the collection doesn't declare", async () => {
    await expect(
      reader().listRecords("events", { where: { colour: "red" } }),
    ).rejects.toThrow('has no field "colour"');
    await expect(
      reader().listRecords("events", { where: { kind: { gt: "a" } } }),
    ).rejects.toThrow("can't be compared");
  });

  test("resolves refs in order, dropping deleted and unpublished records", async () => {
    const first = await live(faqsCollection, { question: "First?" });
    const second = await live(faqsCollection, { question: "Second?" });
    const third = await live(faqsCollection, { question: "Third?" });
    const gone = await live(faqsCollection, { question: "Gone?" });

    await unpublishRecord(faqsCollection, second);
    await deleteRecord(faqsCollection, gone);

    const resolved = await reader().getRecords("faqs", [
      third,
      second,
      gone,
      first,
      "not-a-uuid",
    ]);

    expect(resolved.map((record) => record.content.question)).toEqual([
      "Third?",
      "First?",
    ]);
    expect(await reader().getRecord("faqs", second)).toBeNull();
    expect((await reader().getRecord("faqs", first))?.content).toEqual({
      question: "First?",
    });
  });

  test("a record preview shows that record's draft, and only that one", async () => {
    const shown = await live(faqsCollection, { question: "Published?" });
    const other = await live(faqsCollection, { question: "Other?" });
    const fresh = await saveRecordDraft({
      collection: faqsCollection,
      recordId: shown,
      content: { question: "Drafted?" },
      baseRevisionId: (await getLatestRevision("record", shown))?.id ?? null,
      actorId: editorId,
    });
    expect(fresh.ok).toBe(true);
    const unpublished = await live(faqsCollection, { question: "New?" }, false);

    const read = reader();
    const preview = { subjectType: "record" as const, subjectId: shown };
    const previewed = await read.getRecords("faqs", [shown, other], {
      preview,
    });
    expect(previewed.map((record) => record.content.question)).toEqual([
      "Drafted?",
      "Other?",
    ]);

    const neverPublished = await read.getRecord("faqs", unpublished, {
      preview: { subjectType: "record", subjectId: unpublished },
    });
    expect(neverPublished?.content).toEqual({ question: "New?" });

    // A published read, and a preview of something else, see the live words.
    expect((await read.getRecord("faqs", shown))?.content).toEqual({
      question: "Published?",
    });
    expect(
      (
        await read.getRecord("faqs", shown, {
          preview: { subjectType: "slot", subjectId: shown },
        })
      )?.content,
    ).toEqual({ question: "Published?" });
  });

  test("a missing collection reads as empty and is logged", async () => {
    const skipped: string[] = [];
    const result = await reader((m) => skipped.push(m)).listRecords("nope");
    expect(result).toEqual({ records: [], total: 0 });
    expect(skipped.join("\n")).toContain('"nope" is not published');
  });
});
