import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  block,
  collection,
  ref,
  tag,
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
import {
  type CollectionRecord,
  countTagUses,
  createTag,
  deleteTag,
  getCollectionByName,
  getLatestRevision,
  listTags,
  loadRecordOptions,
  MISSING_TAG_MESSAGE,
  saveRecordDraft,
  saveSlotDraft,
  slugifyTag,
  TAG_OPTIONS_KEY,
  updateTag,
} from "./index";

const faqs = collection("faqs", {
  fields: {
    question: text({ max: 120 }),
    tags: tag({ many: true, required: false }),
  },
});

const contentVersion = async (): Promise<number> => {
  const rows = (await db`
    SELECT content_version FROM cms_meta WHERE id = 1
  `) as { content_version: string }[];
  return Number(rows[0].content_version);
};

/** Create a tag and return its id, failing the test on a refusal. */
const made = async (label: string, slug = ""): Promise<string> => {
  const result = await createTag({ label, slug });
  if (!result.ok) throw new Error(`create failed: ${JSON.stringify(result)}`);
  return result.tag.id;
};

describe("tags", () => {
  let actorId: string;
  let faqsCollection: CollectionRecord;

  beforeEach(async () => {
    await cleanupTestData(connection);
    await seedCollection(connection, faqs);
    faqsCollection = (await getCollectionByName("faqs")) as CollectionRecord;
    actorId = (await seedIdentity(connection, "editor@example.com")).id;
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const saveFaq = (content: Record<string, unknown>, recordId = null) =>
    saveRecordDraft({
      collection: faqsCollection,
      recordId,
      content,
      baseRevisionId: null,
      actorId,
    });

  test("slugify turns a label into lower-case words joined by hyphens", () => {
    expect(slugifyTag("Planning & Policy")).toBe("planning-policy");
    expect(slugifyTag("  Côte d’Azur  ")).toBe("cote-d-azur");
    expect(slugifyTag("!!!")).toBe("");
  });

  test("create fills the slug from the label, and lists tags by label", async () => {
    await made("Planning policy");
    await made("Costs", "money");

    const tags = await listTags();
    expect(tags.map(({ slug, label }) => ({ slug, label }))).toEqual([
      { slug: "money", label: "Costs" },
      { slug: "planning-policy", label: "Planning policy" },
    ]);
  });

  test("create refuses a missing name, a bad slug and a taken one", async () => {
    await made("Costs");

    const empty = await createTag({ label: "  ", slug: "" });
    expect(empty).toEqual({
      ok: false,
      reason: "invalid",
      issues: [{ field: "label", message: "Give the tag a name." }],
    });

    const bad = await createTag({ label: "Costs", slug: "Has Spaces" });
    expect(bad.ok).toBe(false);
    if (!bad.ok && bad.reason === "invalid") {
      expect(bad.issues[0].field).toBe("slug");
    }

    const taken = await createTag({ label: "Prices", slug: "costs" });
    expect(taken).toEqual({
      ok: false,
      reason: "invalid",
      issues: [
        { field: "slug", message: "Another tag already uses this slug." },
      ],
    });
  });

  test("every write bumps content_version, so the site's filters re-run", async () => {
    const start = await contentVersion();
    const id = await made("Costs");
    expect(await contentVersion()).toBe(start + 1);

    const renamed = await updateTag(id, { label: "Prices", slug: "prices" });
    expect(renamed.ok && renamed.tag.slug).toBe("prices");
    expect(await contentVersion()).toBe(start + 2);

    expect(await deleteTag(id)).toBe(true);
    expect(await contentVersion()).toBe(start + 3);
  });

  test("update and delete answer a tag that isn't there", async () => {
    const missing = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    expect(await updateTag(missing, { label: "A", slug: "a" })).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(await deleteTag(missing)).toBe(false);
  });

  test("a record saves the ids of real tags, and is refused an unknown one", async () => {
    const costs = await made("Costs");

    const saved = await saveFaq({ question: "How much?", tags: [costs] });
    expect(saved.ok).toBe(true);

    const unknown = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    const refused = await saveFaq({ question: "Why?", tags: [unknown] });
    expect(refused).toEqual({
      ok: false,
      reason: "invalid",
      issues: [{ path: "tags.0", message: MISSING_TAG_MESSAGE }],
    });
  });

  test("a record id is not a tag, and a tag id is not a record", async () => {
    const saved = await saveFaq({ question: "How much?" });
    if (!saved.ok) throw new Error("save failed");

    const refused = await saveFaq({ question: "Why?", tags: [saved.recordId] });
    expect(refused.ok).toBe(false);
  });

  test("a deleted tag a record already held doesn't block its next save", async () => {
    const costs = await made("Costs");
    const saved = await saveFaq({ question: "How much?", tags: [costs] });
    if (!saved.ok) throw new Error("save failed");
    await deleteTag(costs);

    const again = await saveRecordDraft({
      collection: faqsCollection,
      recordId: saved.recordId,
      content: { question: "How much, roughly?", tags: [costs] },
      baseRevisionId: saved.revision.id,
      actorId,
    });
    expect(again.ok).toBe(true);
  });

  test("a slot's tag field is checked the same way", async () => {
    const topic = block("topic", { label: "Topic" }, { tag: tag() });
    await seedBlockType(connection, topic);
    const slotId = await seedSlot(connection, {
      name: "home.topic",
      blockName: "topic",
      page: "home",
    });

    const refused = await saveSlotDraft({
      slotId,
      content: { tag: "3f2504e0-4f89-41d3-9a0c-0305e82c3301" },
      baseRevisionId: null,
      actorId,
    });
    expect(refused.ok).toBe(false);

    const costs = await made("Costs");
    const saved = await saveSlotDraft({
      slotId,
      content: { tag: costs },
      baseRevisionId: null,
      actorId,
    });
    expect(saved.ok).toBe(true);
  });

  test("a form with a tag field is offered every tag, by label", async () => {
    await made("Planning");
    await made("Costs");

    const options = await loadRecordOptions(faqsCollection.fields);
    expect(options.get(TAG_OPTIONS_KEY)?.map((tag) => tag.title)).toEqual([
      "Costs",
      "Planning",
    ]);
  });

  test("a picker over a tagged collection shows each record's tags", async () => {
    const costs = await made("Costs");
    const planning = await made("Planning");
    const gone = await made("Gone");
    await saveFaq({ question: "How much?", tags: [planning, costs] });
    await saveFaq({ question: "Who pays?", tags: [gone] });
    await saveFaq({ question: "When?" });
    await deleteTag(gone);

    const options = await loadRecordOptions([
      ref("faqs", { many: true }).metadata("picks"),
    ]);
    // In the Tags screen's order; a deleted tag left out.
    expect(
      options.get("faqs")?.map(({ title, tags }) => ({ title, tags })),
    ).toEqual([
      { title: "How much?", tags: ["Costs", "Planning"] },
      { title: "Who pays?", tags: [] },
      { title: "When?", tags: [] },
    ]);
  });

  test("uses count the records whose newest revision carries a tag", async () => {
    const costs = await made("Costs");
    const planning = await made("Planning");
    await saveFaq({ question: "How much?", tags: [costs, planning] });
    await saveFaq({ question: "Who pays?", tags: [costs] });
    const third = await saveFaq({ question: "When?", tags: [planning] });
    if (!third.ok) throw new Error("save failed");
    // Untagged in its newest revision: no longer counted for planning.
    await saveRecordDraft({
      collection: faqsCollection,
      recordId: third.recordId,
      content: { question: "When?" },
      baseRevisionId: third.revision.id,
      actorId,
    });
    expect(
      (await getLatestRevision("record", third.recordId))?.content,
    ).toEqual({ question: "When?" });

    const uses = await countTagUses();
    expect(uses.get(costs)).toBe(2);
    expect(uses.get(planning)).toBe(1);
  });
});
