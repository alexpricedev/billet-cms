import { describe, expect, test } from "bun:test";
import { withoutEmptyOptionalGroups } from "./optional-groups";

const text = (name: string) => ({ name, kind: "text", required: true });
const fields = [
  text("h"),
  { name: "event", kind: "group", required: false, fields: [text("h")] },
  { name: "contact", kind: "group", required: true, fields: [text("label")] },
  {
    name: "rows",
    kind: "list",
    of: {
      name: "item",
      kind: "group",
      required: true,
      fields: [
        text("h"),
        { name: "more", kind: "group", required: false, fields: [text("p")] },
      ],
    },
  },
];

describe("withoutEmptyOptionalGroups", () => {
  test("leaves out an optional group sent empty, at any depth", () => {
    const content: Record<string, unknown> = {
      h: "Heading",
      event: {},
      rows: [{ h: "One", more: {} }],
    };
    expect(withoutEmptyOptionalGroups(fields, content)).toEqual({
      h: "Heading",
      rows: [{ h: "One" }],
    });
  });

  test("keeps a group that holds anything, and an empty required one", () => {
    const content = {
      event: { h: "" },
      contact: {},
      rows: [{}],
      extra: {},
    };
    expect(withoutEmptyOptionalGroups(fields, content)).toEqual(content);
  });

  test("does not change the content it was given", () => {
    const content = { event: {} };
    withoutEmptyOptionalGroups(fields, content);
    expect(content).toEqual({ event: {} });
    expect(withoutEmptyOptionalGroups(fields, null)).toBeNull();
  });
});
