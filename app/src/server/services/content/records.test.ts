import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  block,
  boolean,
  collection,
  date,
  ref,
  text,
} from "@alexpricedev/billet-cms/fields";
import {
  seedBlockType,
  seedCollection,
  seedSlot,
} from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

import { db } from "../database";
import { getMediaUsage } from "../media/media";
import {
  type CollectionRecord,
  deleteRecord,
  getCollectionByName,
  getLatestRevision,
  getRecordById,
  listCollectionRecords,
  loadRecordOptions,
  MISSING_RECORD_MESSAGE,
  moveRecord,
  publishRecord,
  saveRecordDraft,
  saveSlotDraft,
  unpublishRecord,
} from "./index";

const people = collection("people", {
  fields: { name: text({ max: 80 }), onTeam: boolean() },
});
const events = collection("events", {
  fields: {
    title: text(),
    start: date({ time: true }),
    speaker: ref("people", { required: false }),
  },
  order: { field: "start" },
});

const contentVersion = async (): Promise<number> => {
  const rows = (await db`
    SELECT content_version FROM cms_meta WHERE id = 1
  `) as { content_version: string }[];
  return Number(rows[0].content_version);
};

let actorId: string;
let peopleCollection: CollectionRecord;
let eventsCollection: CollectionRecord;

const load = async (name: string): Promise<CollectionRecord> => {
  const found = await getCollectionByName(name);
  if (!found) throw new Error(`no collection ${name}`);
  return found;
};

const createPerson = async (name: string): Promise<string> => {
  const saved = await saveRecordDraft({
    collection: peopleCollection,
    recordId: null,
    content: { name, onTeam: true },
    baseRevisionId: null,
    actorId,
  });
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  return saved.recordId;
};

beforeEach(async () => {
  await cleanupTestData(db);
  actorId = (await seedIdentity(db, "editor@example.com")).id;
  await seedCollection(db, people);
  await seedCollection(db, events);
  peopleCollection = await load("people");
  eventsCollection = await load("events");
});

afterAll(async () => {
  await cleanupTestData(db);
});

describe("saveRecordDraft", () => {
  test("creates a record at the end of the manual order, titled from its title field", async () => {
    const ada = await createPerson("Ada");
    const bo = await createPerson("Bo");
    const listed = await listCollectionRecords(peopleCollection);
    expect(
      listed.map(({ id, title, state }) => ({ id, title, state })),
    ).toEqual([
      { id: ada, title: "Ada", state: "draft" },
      { id: bo, title: "Bo", state: "draft" },
    ]);
  });

  test("an invalid first draft creates nothing", async () => {
    const saved = await saveRecordDraft({
      collection: peopleCollection,
      recordId: null,
      content: { name: "x".repeat(81), onTeam: true },
      baseRevisionId: null,
      actorId,
    });
    expect(saved).toMatchObject({ ok: false, reason: "invalid" });
    expect(await listCollectionRecords(peopleCollection)).toEqual([]);
  });

  test("refuses a save on top of a newer draft", async () => {
    const ada = await createPerson("Ada");
    const saved = await saveRecordDraft({
      collection: peopleCollection,
      recordId: ada,
      content: { name: "Ada L", onTeam: true },
      baseRevisionId: null,
      actorId,
    });
    expect(saved).toMatchObject({ ok: false, reason: "conflict" });
  });

  test("a ref must name a record in its collection, unless the draft already held it", async () => {
    const ada = await createPerson("Ada");
    const stranger = "11111111-1111-4111-8111-111111111111";
    const refused = await saveRecordDraft({
      collection: eventsCollection,
      recordId: null,
      content: {
        title: "Launch",
        start: "2026-03-12T18:30",
        speaker: stranger,
      },
      baseRevisionId: null,
      actorId,
    });
    expect(refused).toEqual({
      ok: false,
      reason: "invalid",
      issues: [{ path: "speaker", message: MISSING_RECORD_MESSAGE }],
    });

    const saved = await saveRecordDraft({
      collection: eventsCollection,
      recordId: null,
      content: { title: "Launch", start: "2026-03-12T18:30", speaker: ada },
      baseRevisionId: null,
      actorId,
    });
    if (!saved.ok) throw new Error("expected a save");

    // Ada is deleted; the event still names her, and an unrelated edit saves.
    await deleteRecord(peopleCollection, ada);
    const edited = await saveRecordDraft({
      collection: eventsCollection,
      recordId: saved.recordId,
      content: {
        title: "Launch night",
        start: "2026-03-12T18:30",
        speaker: ada,
      },
      baseRevisionId: saved.revision.id,
      actorId,
    });
    expect(edited.ok).toBe(true);
  });
});

describe("publishing a record", () => {
  test("publish, change, unpublish: each moves content_version and the state", async () => {
    const ada = await createPerson("Ada");
    const before = await contentVersion();

    const published = await publishRecord({
      collection: peopleCollection,
      recordId: ada,
    });
    expect(published).toMatchObject({ ok: true, changed: true });
    expect(await contentVersion()).toBe(before + 1);
    expect((await getRecordById(ada))?.state).toBe("published");

    const latest = await getLatestRevision("record", ada);
    await saveRecordDraft({
      collection: peopleCollection,
      recordId: ada,
      content: { name: "Ada L", onTeam: false },
      baseRevisionId: latest?.id ?? null,
      actorId,
    });
    expect((await getRecordById(ada))?.state).toBe("changed");

    expect(await unpublishRecord(peopleCollection, ada)).toBe(true);
    expect(await contentVersion()).toBe(before + 2);
    expect((await getRecordById(ada))?.state).toBe("draft");
    expect(await unpublishRecord(peopleCollection, ada)).toBe(false);
  });

  test("a record with no draft has nothing to publish", async () => {
    const [row] = (await db`
      INSERT INTO cms_records (collection, position) VALUES ('people', 1)
      RETURNING id
    `) as { id: string }[];
    expect(
      await publishRecord({ collection: peopleCollection, recordId: row.id }),
    ).toEqual({ ok: false, reason: "no-draft" });
  });
});

describe("the record list", () => {
  test("searches titles as plain text", async () => {
    await createPerson("Ada Lovelace");
    await createPerson("50% Bo");
    const found = await listCollectionRecords(peopleCollection, {
      search: "50%",
    });
    expect(found.map(({ title }) => title)).toEqual(["50% Bo"]);
    const ada = await listCollectionRecords(peopleCollection, {
      search: "love",
    });
    expect(ada.map(({ title }) => title)).toEqual(["Ada Lovelace"]);
  });

  test("moves a record up and down in a manual collection", async () => {
    const a = await createPerson("A");
    const b = await createPerson("B");
    const c = await createPerson("C");
    expect(await moveRecord(peopleCollection, c, "up")).toBe(true);
    expect(
      (await listCollectionRecords(peopleCollection)).map(({ id }) => id),
    ).toEqual([a, c, b]);
    expect(await moveRecord(peopleCollection, a, "up")).toBe(false);
    expect(await moveRecord(peopleCollection, b, "down")).toBe(false);
  });

  test("a field-ordered collection lists by that field and refuses manual moves", async () => {
    const save = async (title: string, start: string) => {
      const saved = await saveRecordDraft({
        collection: eventsCollection,
        recordId: null,
        content: { title, start },
        baseRevisionId: null,
        actorId,
      });
      if (!saved.ok) throw new Error(JSON.stringify(saved));
      return saved.recordId;
    };
    const late = await save("Late", "2026-09-01T18:00");
    await save("Early", "2026-03-01T18:00");
    expect(
      (await listCollectionRecords(eventsCollection)).map(({ title }) => title),
    ).toEqual(["Early", "Late"]);
    expect(await moveRecord(eventsCollection, late, "up")).toBe(false);
  });

  test("ref options list a collection's records with whether each is published", async () => {
    const ada = await createPerson("Ada");
    await publishRecord({ collection: peopleCollection, recordId: ada });
    const bo = await createPerson("Bo");
    const options = await loadRecordOptions(eventsCollection.fields);
    expect(options.get("people")).toEqual([
      { id: ada, title: "Ada", published: true },
      { id: bo, title: "Bo", published: false },
    ]);
  });

  test("deleting a record removes its revisions and bumps content_version if it was live", async () => {
    const ada = await createPerson("Ada");
    await publishRecord({ collection: peopleCollection, recordId: ada });
    const before = await contentVersion();
    expect(await deleteRecord(peopleCollection, ada)).toBe(true);
    expect(await getRecordById(ada)).toBeNull();
    expect(await getLatestRevision("record", ada)).toBeNull();
    expect(await contentVersion()).toBe(before + 1);
  });
});

describe("media protection", () => {
  test("an image a published record shows is a use; a draft's is not", async () => {
    const mediaId = "55555555-5555-4555-8555-555555555555";
    const [record] = (await db`
      INSERT INTO cms_records (collection, title, position)
      VALUES ('people', 'Ada', 1) RETURNING id
    `) as { id: string }[];
    const [revision] = (await db`
      INSERT INTO cms_revisions (target_type, target_id, content)
      VALUES ('record', ${record.id},
              jsonb_build_object('photo', jsonb_build_object('mediaId', ${mediaId}::text)))
      RETURNING id
    `) as { id: string }[];
    expect(await getMediaUsage(mediaId)).toEqual([]);

    await db`
      UPDATE cms_records SET published_revision_id = ${revision.id}
      WHERE id = ${record.id}
    `;
    expect(await getMediaUsage(mediaId)).toEqual([
      { kind: "record", id: record.id, label: "Ada", detail: "people" },
    ]);
  });
});

describe("refs in a slot", () => {
  test("a slot's ref must name a record in its collection", async () => {
    const team = block(
      "team",
      { label: "Team" },
      { members: ref("people", { many: true }) },
    );
    await seedBlockType(db, team);
    const slotId = await seedSlot(db, {
      name: "about.team",
      blockName: "team",
      page: "about",
    });
    const ada = await createPerson("Ada");
    const event = "66666666-6666-4666-8666-666666666666";

    const refused = await saveSlotDraft({
      slotId,
      content: { members: [ada, event] },
      baseRevisionId: null,
      actorId,
    });
    expect(refused).toEqual({
      ok: false,
      reason: "invalid",
      issues: [{ path: "members.1", message: MISSING_RECORD_MESSAGE }],
    });

    const saved = await saveSlotDraft({
      slotId,
      content: { members: [ada] },
      baseRevisionId: null,
      actorId,
    });
    expect(saved.ok).toBe(true);
  });
});
