import { describe, expect, test } from "bun:test";
import {
  DEFAULT_MENU_DEPTH,
  MAX_MENU_DESCRIPTION_LENGTH,
  MAX_MENU_LABEL_LENGTH,
  type MenuItem,
  menu,
  menuContentSchema,
} from "./definition";

const PAGE_ID = "6f1c1a52-1b8e-4d0e-9c43-6b0c3f6e2a10";

const pageLink = (label?: string): MenuItem => ({
  ...(label !== undefined ? { label } : {}),
  link: { type: "page", pageId: PAGE_ID },
});

const urlLink = (label?: string): MenuItem => ({
  ...(label !== undefined ? { label } : {}),
  link: { type: "url", url: "https://example.com/" },
});

const issuesOf = (
  definition: Parameters<typeof menuContentSchema>[0],
  content: unknown,
): string[] => {
  const result = menuContentSchema(definition).safeParse(content);
  return result.success
    ? []
    : result.error.issues.map(
        (issue) => `${issue.path.join(".")}: ${issue.message}`,
      );
};

describe("menu", () => {
  test("defaults the depth and keeps what it was given", () => {
    expect(menu("header")).toEqual({
      kind: "menu",
      name: "header",
      depth: DEFAULT_MENU_DEPTH,
    });
    expect(
      menu("footer.links", {
        label: "Footer",
        help: "Columns of links",
        depth: 3,
        max: 20,
      }),
    ).toEqual({
      kind: "menu",
      name: "footer.links",
      label: "Footer",
      help: "Columns of links",
      depth: 3,
      max: 20,
    });
  });

  test("carries descriptions only when asked", () => {
    expect(menu("header", { descriptions: true })).toEqual({
      kind: "menu",
      name: "header",
      depth: DEFAULT_MENU_DEPTH,
      descriptions: true,
    });
    expect(menu("footer", { descriptions: false })).not.toHaveProperty(
      "descriptions",
    );
  });

  test("checks the name the way a slot's is checked", () => {
    for (const name of ["Header", "header..main", ".header", "1st", ""]) {
      expect(() => menu(name)).toThrow(/Invalid menu name/);
    }
  });

  test("takes a depth from 1 to 3, and nothing else", () => {
    expect(menu("header", { depth: 1 }).depth).toBe(1);
    expect(menu("header", { depth: 3 }).depth).toBe(3);
    for (const depth of [0, 4, 1.5, Number.NaN]) {
      expect(() => menu("header", { depth })).toThrow(
        /depth must be an integer from 1 to 3/,
      );
    }
  });

  test("takes a positive integer max", () => {
    expect(menu("header", { max: 1 }).max).toBe(1);
    for (const max of [0, -1, 2.5]) {
      expect(() => menu("header", { max })).toThrow(
        /max must be a positive integer/,
      );
    }
  });
});

describe("menuContentSchema", () => {
  test("accepts links, headings and nesting within the depth", () => {
    const content = {
      items: [
        pageLink(),
        urlLink("Blog"),
        {
          label: "Services",
          children: [pageLink("Design"), urlLink("Docs")],
        },
      ],
    };
    expect(issuesOf({ depth: 2 }, content)).toEqual([]);
  });

  test("accepts a page link without a label: it reads as the page's title", () => {
    expect(issuesOf({ depth: 1 }, { items: [pageLink()] })).toEqual([]);
  });

  test("refuses a URL link without a label", () => {
    expect(issuesOf({ depth: 1 }, { items: [urlLink()] })).toEqual([
      "items.0.label: A link to a URL needs a label",
    ]);
  });

  test("refuses a label-only item without a label, and a blank label", () => {
    expect(
      issuesOf({ depth: 2 }, { items: [{ children: [pageLink()] }] }),
    ).toEqual(["items.0.label: An item without a link needs a label"]);
    expect(issuesOf({ depth: 1 }, { items: [pageLink("   ")] })).toHaveLength(
      1,
    );
  });

  test("bounds a label's length", () => {
    const long = "x".repeat(MAX_MENU_LABEL_LENGTH + 1);
    expect(issuesOf({ depth: 1 }, { items: [pageLink(long)] })).toHaveLength(1);
    expect(
      issuesOf(
        { depth: 1 },
        { items: [pageLink("x".repeat(MAX_MENU_LABEL_LENGTH))] },
      ),
    ).toEqual([]);
  });

  test("takes a description on any item of a menu that has them, trimmed", () => {
    const content = {
      items: [
        {
          label: "Tools",
          description: "Free to use",
          children: [{ ...pageLink(), description: "  Prices by area  " }],
        },
      ],
    };
    const parsed = menuContentSchema({ depth: 2, descriptions: true }).parse(
      content,
    );
    expect(parsed.items[0].children?.[0].description).toBe("Prices by area");
  });

  test("refuses a description on a menu without them, and a blank or overlong one", () => {
    const described = { items: [{ ...pageLink(), description: "A line" }] };
    expect(issuesOf({ depth: 1 }, described)).toEqual([
      "items.0.description: This menu's items don't have descriptions",
    ]);

    const withThem = { depth: 1, descriptions: true };
    expect(
      issuesOf(withThem, { items: [{ ...pageLink(), description: " " }] }),
    ).toHaveLength(1);
    const long = "x".repeat(MAX_MENU_DESCRIPTION_LENGTH + 1);
    expect(
      issuesOf(withThem, { items: [{ ...pageLink(), description: long }] }),
    ).toHaveLength(1);
  });

  test("refuses a tree deeper than the menu's depth", () => {
    const content = {
      items: [
        {
          label: "Services",
          children: [{ label: "Design", children: [pageLink()] }],
        },
      ],
    };
    expect(issuesOf({ depth: 3 }, content)).toEqual([]);
    expect(issuesOf({ depth: 2 }, content)).toEqual([
      "items.0.children.0.children: This menu goes 2 levels deep at most",
    ]);
    expect(issuesOf({ depth: 1 }, content)).toEqual([
      "items.0.children: This menu has one level: its items cannot hold others",
    ]);
  });

  test("counts every level against max", () => {
    const content = {
      items: [
        { label: "Services", children: [pageLink(), urlLink("Docs")] },
        pageLink(),
      ],
    };
    expect(issuesOf({ depth: 2, max: 4 }, content)).toEqual([]);
    expect(issuesOf({ depth: 2, max: 3 }, content)).toEqual([
      "items: This menu holds 3 items at most, counting every level",
    ]);
  });

  test("refuses keys it does not know and a malformed link", () => {
    expect(
      issuesOf({ depth: 1 }, { items: [{ ...pageLink(), icon: "star" }] }),
    ).toHaveLength(1);
    expect(
      issuesOf(
        { depth: 1 },
        { items: [{ label: "Home", link: { type: "page", pageId: "x" } }] },
      ),
    ).toHaveLength(1);
    expect(issuesOf({ depth: 1 }, {})).toHaveLength(1);
  });
});
