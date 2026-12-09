import { describe, expect, test } from "bun:test";
import { validateContent } from "../schema";
import {
  collection,
  collectionContentReadSchema,
  collectionStoredSchema,
  pageType,
  pageTypeStoredSchema,
} from "./definition";
import { date, list, number, ref, richText, select, text } from "./field";

const faqs = () =>
  collection("faqs", {
    label: "FAQs",
    fields: {
      slug: text({ max: 80 }),
      question: text({ max: 200 }),
      answer: richText(),
      category: ref("faq-categories"),
    },
    title: "question",
  });

describe("collection", () => {
  test("declares a manual order and its title field by default", () => {
    const definition = faqs();
    expect(definition).toMatchObject({
      kind: "collection",
      name: "faqs",
      label: "FAQs",
      titleField: "question",
      order: { field: null, direction: "asc" },
    });
    expect(definition).not.toHaveProperty("previewPath");
  });

  test("falls back to a humanised label and the first text field", () => {
    const definition = collection("client-logos", {
      fields: { transacted: select({ options: ["yes"] }), name: text() },
    });
    expect(definition.label).toBe("Client logos");
    expect(definition.titleField).toBe("name");
  });

  test("orders by a sortable field", () => {
    const events = collection("events", {
      fields: { title: text(), start: date({ time: true }) },
      order: { field: "start", direction: "desc" },
    });
    expect(events.order).toEqual({ field: "start", direction: "desc" });
  });

  test("refuses what it cannot build a screen from", () => {
    expect(() => collection("x", { fields: {} })).toThrow("at least one field");
    expect(() => collection("x", { fields: { n: number() } })).toThrow(
      "no text field",
    );
    expect(() =>
      collection("x", {
        fields: { t: text(), n: number() },
        title: "n" as "t",
      }),
    ).toThrow("must name one of its text() fields");
    expect(() =>
      collection("x", { fields: { t: text() }, order: { field: "nope" } }),
    ).toThrow("not one of its fields");
    expect(() =>
      collection("x", {
        fields: { t: text(), tags: list(text()) },
        order: { field: "tags" },
      }),
    ).toThrow("cannot order by");
    expect(() =>
      collection("x", {
        fields: { t: text(), r: select({ options: ["a"], many: true }) },
        order: { field: "r" },
      }),
    ).toThrow("cannot order by");
    // A site upgrading past record preview finds out at boot, not by an
    // option that has stopped doing anything.
    expect(() =>
      collection("x", {
        fields: { t: text() },
        previewPath: "/faqs",
      } as Parameters<typeof collection>[1]),
    ).toThrow("collections no longer preview");
  });

  test("publishes a schema the CMS validates a record against", () => {
    const stored = collectionStoredSchema(faqs());
    expect(stored.titleField).toBe("question");
    expect(stored.fields.map(({ name }) => name)).toEqual([
      "slug",
      "question",
      "answer",
      "category",
    ]);
    const record = {
      slug: "what-is-bng",
      question: "What is BNG?",
      answer: { type: "doc", content: [] },
      category: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    };
    expect(validateContent(stored.jsonSchema, record).success).toBe(true);
    expect(
      validateContent(stored.jsonSchema, { ...record, extra: 1 }).success,
    ).toBe(false);
  });

  test("the hash moves with the order, the title and the preview path", () => {
    const base = collectionStoredSchema(faqs()).schemaHash;
    const { fields } = faqs();
    const variants = [
      collection("faqs", { label: "FAQs", fields, title: "slug" }),
      collection("faqs", {
        label: "FAQs",
        fields,
        title: "question",
        order: { field: "slug" },
      }),
    ];
    for (const variant of variants) {
      expect(collectionStoredSchema(variant).schemaHash).not.toBe(base);
    }
  });

  test("a read tolerates a field a deploy dropped", () => {
    const parsed = collectionContentReadSchema(faqs()).safeParse({
      slug: "a",
      question: "Q",
      answer: { type: "doc", content: [] },
      category: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
      gone: true,
    });
    expect(parsed.success).toBe(true);
  });
});

describe("pageType fields", () => {
  test("a page type without fields publishes exactly what it did before", () => {
    const stored = pageTypeStoredSchema(pageType("landing"));
    expect(stored).not.toHaveProperty("fields");
    expect(stored).not.toHaveProperty("fieldsJsonSchema");
  });

  test("declared fields publish their metadata and schema, and move the hash", () => {
    const plain = pageTypeStoredSchema(pageType("article"));
    const typed = pageTypeStoredSchema(
      pageType("article", {
        fields: {
          kind: select({ options: ["news", "guide"] }),
          date: date(),
          author: ref("people", { required: false }),
          summary: text({ max: 300 }),
        },
      }),
    );
    expect(typed.fields?.map(({ kind }) => kind)).toEqual([
      "select",
      "date",
      "ref",
      "text",
    ]);
    expect(
      validateContent(typed.fieldsJsonSchema ?? {}, {
        kind: "news",
        date: "2026-12-07",
        summary: "S",
      }).success,
    ).toBe(true);
    expect(typed.schemaHash).not.toBe(plain.schemaHash);
  });

  test("checks the field names where declared", () => {
    expect(() =>
      pageType("article", { fields: { "Bad name": text() } }),
    ).toThrow();
  });
});
