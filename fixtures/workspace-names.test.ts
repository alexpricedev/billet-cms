import { describe, expect, test } from "bun:test";
import { isWorkerDatabase, slugFault } from "../scripts/workspace-names";

const BASES = ["billet_cms", "billet_cms_test"];

describe("slugFault", () => {
  test("refuses a slug whose databases would be the test runner's", () => {
    for (const slug of ["", "w2", "foo-w2"]) {
      expect(slugFault(BASES, slug), slug).toBeDefined();
    }
    for (const slug of ["foo", "foo-widget", "w", "draw2"]) {
      expect(slugFault(BASES, slug), slug).toBeUndefined();
    }
  });

  test("refuses a slug Postgres would cut short", () => {
    const longest = "a".repeat(63 - "billet_cms_test--w999".length);

    expect(slugFault(BASES, longest)).toBeUndefined();
    expect(slugFault(BASES, `${longest}a`)).toBeDefined();
  });
});

describe("isWorkerDatabase", () => {
  test("is the parent plus -wN, not another workspace", () => {
    const parent = "billet_cms_test-login";

    expect(isWorkerDatabase(`${parent}-w2`, parent)).toBe(true);
    expect(isWorkerDatabase(`${parent}-widget`, parent)).toBe(false);
    expect(isWorkerDatabase(parent, parent)).toBe(false);
  });
});
