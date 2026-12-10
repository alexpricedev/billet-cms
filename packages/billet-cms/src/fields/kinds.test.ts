import { describe, expect, expectTypeOf, test } from "bun:test";
import type { z } from "zod";
import { validateContent } from "../schema";
import { formatCmsDate, isCmsDate } from "./date";
import { block, blockStoredSchema } from "./definition";
import { boolean, date, type Field, number, ref, select, tag } from "./field";

const UUID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

/**
 * Validate through the published JSON Schema, the way the CMS does: a check
 * that only lives in the Zod schema would pass the site and fail the CMS (or
 * the reverse), so every kind is exercised on both sides.
 */
const both = (field: Field, value: unknown): [boolean, boolean] => {
  const stored = blockStoredSchema(block("b", { label: "B" }, { f: field }));
  return [
    field.schema.safeParse(value).success,
    validateContent(stored.jsonSchema, { f: value }).success,
  ];
};

describe("date", () => {
  test("stores a day and refuses a day that doesn't exist", () => {
    const field = date();
    expect(both(field, "2026-03-12")).toEqual([true, true]);
    expect(both(field, "2024-02-29")).toEqual([true, true]);
    expect(both(field, "2026-02-30")).toEqual([false, false]);
    expect(both(field, "2026-03-12T18:30")).toEqual([false, false]);
    expect(field.metadata("day")).toEqual({
      name: "day",
      kind: "date",
      required: true,
    });
  });

  test("with time, stores a wall-clock minute and no zone", () => {
    const field = date({ time: true, label: "Starts" });
    expect(both(field, "2026-03-12T18:30")).toEqual([true, true]);
    expect(both(field, "2026-03-12T18:30Z")).toEqual([false, false]);
    expect(both(field, "2026-03-12T18:30:00")).toEqual([false, false]);
    expect(both(field, "2026-03-12")).toEqual([false, false]);
    expect(field.metadata("start")).toMatchObject({ kind: "date", time: true });
  });

  test("formatCmsDate writes the stored shape in a time zone", () => {
    const instant = new Date("2026-07-01T17:30:00Z");
    expect(formatCmsDate(instant, { timeZone: "Europe/London" })).toBe(
      "2026-07-01",
    );
    expect(
      formatCmsDate(instant, { time: true, timeZone: "Europe/London" }),
    ).toBe("2026-07-01T18:30");
    expect(isCmsDate("2026-07-01T18:30", true)).toBe(true);
    expect(isCmsDate("2026-07-01", true)).toBe(false);
  });
});

describe("number", () => {
  test("bounds and integers survive the published schema", () => {
    const field = number({ min: 0, max: 600, integer: true });
    expect(both(field, 90)).toEqual([true, true]);
    expect(both(field, 1.5)).toEqual([false, false]);
    expect(both(field, -1)).toEqual([false, false]);
    expect(both(field, 601)).toEqual([false, false]);
    expect(both(field, "90")).toEqual([false, false]);
    expect(field.metadata("minutes")).toEqual({
      name: "minutes",
      kind: "number",
      required: true,
      min: 0,
      max: 600,
      integer: true,
    });
  });

  test("allows decimals by default and rejects min above max", () => {
    expect(both(number(), 1.25)).toEqual([true, true]);
    expect(() => number({ min: 2, max: 1 })).toThrow("min (2)");
    expect(() => number({ max: Number.NaN })).toThrow("finite");
  });
});

describe("boolean", () => {
  test("stores true or false", () => {
    expect(both(boolean(), true)).toEqual([true, true]);
    expect(both(boolean(), false)).toEqual([true, true]);
    expect(both(boolean(), "true")).toEqual([false, false]);
    expect(boolean({ label: "On the team" }).metadata("onTeam")).toEqual({
      name: "onTeam",
      kind: "boolean",
      required: true,
      label: "On the team",
    });
  });
});

describe("select", () => {
  test("one choice: a declared value and nothing else", () => {
    const field = select({ options: ["ecologists", "planners"] });
    expect(both(field, "planners")).toEqual([true, true]);
    expect(both(field, "lawyers")).toEqual([false, false]);
    expect(field.metadata("directory")).toEqual({
      name: "directory",
      kind: "select",
      required: true,
      options: [
        { value: "ecologists", label: "Ecologists" },
        { value: "planners", label: "Planners" },
      ],
    });
    expectTypeOf<z.infer<typeof field.schema>>().toEqualTypeOf<
      "ecologists" | "planners"
    >();
  });

  test("many: an array of declared values, bounded", () => {
    const field = select({
      options: [
        { value: "north-east", label: "North East" },
        { value: "london", label: "London" },
      ],
      many: true,
      min: 1,
    });
    expect(both(field, ["london"])).toEqual([true, true]);
    expect(both(field, [])).toEqual([false, false]);
    expect(both(field, ["mars"])).toEqual([false, false]);
    expect(both(field, "london")).toEqual([false, false]);
    expect(field.metadata("regions")).toMatchObject({ many: true, min: 1 });
    expectTypeOf<z.infer<typeof field.schema>>().toEqualTypeOf<
      ("north-east" | "london")[]
    >();
  });

  test("refuses empty, duplicate and malformed options where declared", () => {
    expect(() => select({ options: [] })).toThrow("at least one option");
    expect(() => select({ options: ["a", "a"] })).toThrow("declared twice");
    expect(() => select({ options: ["has space"] })).toThrow("must match");
    expect(() => select({ options: [{ value: "a", label: " " }] })).toThrow(
      "non-empty label",
    );
    expect(() => select({ options: ["a"], max: 2 })).toThrow("many: true");
  });
});

describe("tag", () => {
  test("one tag: a uuid, with no collection in metadata", () => {
    const field = tag({ label: "Topic" });
    expect(both(field, UUID)).toEqual([true, true]);
    expect(both(field, "planning")).toEqual([false, false]);
    expect(field.metadata("topic")).toEqual({
      name: "topic",
      kind: "tag",
      required: true,
      label: "Topic",
    });
    expectTypeOf<z.infer<typeof field.schema>>().toEqualTypeOf<string>();
  });

  test("many: an array of uuids, bounded and optional", () => {
    const field = tag({ many: true, max: 1, required: false });
    expect(both(field, [UUID])).toEqual([true, true]);
    expect(both(field, [UUID, UUID])).toEqual([false, false]);
    expect(both(field, undefined)).toEqual([true, true]);
    expect(field.metadata("tags")).toEqual({
      name: "tags",
      kind: "tag",
      required: false,
      many: true,
      max: 1,
    });
    expectTypeOf<z.infer<typeof field.schema>>().toEqualTypeOf<
      string[] | undefined
    >();
  });

  test("checks the bounds where declared", () => {
    expect(() => tag({ min: 1 })).toThrow("many: true");
    expect(() => tag({ many: true, min: 2, max: 1 })).toThrow();
  });
});

describe("ref", () => {
  test("one record: a uuid, naming its collection in metadata", () => {
    const field = ref("people", { label: "Author" });
    expect(both(field, UUID)).toEqual([true, true]);
    expect(both(field, "not-an-id")).toEqual([false, false]);
    expect(field.metadata("author")).toEqual({
      name: "author",
      kind: "ref",
      required: true,
      label: "Author",
      collection: "people",
    });
    expectTypeOf<z.infer<typeof field.schema>>().toEqualTypeOf<string>();
  });

  test("many: an ordered array of uuids, bounded", () => {
    const field = ref("faqs", { many: true, max: 1 });
    expect(both(field, [UUID])).toEqual([true, true]);
    expect(both(field, [UUID, UUID])).toEqual([false, false]);
    expect(field.metadata("questions")).toMatchObject({
      collection: "faqs",
      many: true,
      max: 1,
    });
    expectTypeOf<z.infer<typeof field.schema>>().toEqualTypeOf<string[]>();
  });

  test("checks the collection name and the bounds where declared", () => {
    expect(() => ref("Bad Name")).toThrow();
    expect(() => ref("faqs", { min: 1 })).toThrow("many: true");
  });
});
