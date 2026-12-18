import { describe, expect, test } from "bun:test";
import type { MenuItem } from "@alexpricedev/billet-cms/fields";
import {
  applyRowAction,
  blankRow,
  itemsFromRows,
  type MenuRow,
  parseRowAction,
  placeIssues,
  readMenuRows,
  rowAbilities,
  rowsFromItems,
} from "./menu-rows";

const PAGE = "30000000-0000-4000-8000-000000000001";

/** A row with words, so a test can say which row went where by its label. */
const row = (label: string, level = 1): MenuRow => ({
  ...blankRow(level),
  kind: "label",
  label,
});

const outline = (rows: MenuRow[]) =>
  rows.map((entry) => `${entry.level}:${entry.label}`);

const limits = { depth: 3, maxItems: null };

describe("rows and the tree", () => {
  const tree: MenuItem[] = [
    {
      label: "Studio",
      children: [
        { link: { type: "page", pageId: PAGE } },
        {
          label: "Blog",
          link: { type: "url", url: "https://example.com", newTab: true },
        },
      ],
    },
    { label: "Contact", link: { type: "url", url: "/contact" } },
  ];

  test("a tree becomes depth-first rows with levels, and comes back", () => {
    const rows = rowsFromItems(tree);

    expect(rows).toEqual([
      { ...blankRow(1), kind: "label", label: "Studio" },
      { ...blankRow(2), pageId: PAGE },
      {
        ...blankRow(2),
        kind: "url",
        url: "https://example.com",
        newTab: true,
        label: "Blog",
      },
      { ...blankRow(1), kind: "url", url: "/contact", label: "Contact" },
    ]);

    const built = itemsFromRows(rows, 2);
    expect(built.ok && built.items).toEqual(tree);
    expect(built.ok && built.paths).toEqual([
      "items.0",
      "items.0.children.0",
      "items.0.children.1",
      "items.1",
    ]);
  });

  test("an empty text box leaves the label out, so a page link reads as its title", () => {
    const built = itemsFromRows(
      [{ ...blankRow(1), pageId: PAGE, label: "  " }],
      2,
    );

    expect(built.ok && built.items).toEqual([
      { link: { type: "page", pageId: PAGE } },
    ]);
  });

  test("a description goes out to its row and comes back, and a blank one is left out", () => {
    const described: MenuItem[] = [
      {
        label: "Prices",
        description: "Quarterly prices by area",
        link: { type: "page", pageId: PAGE },
      },
    ];
    const rows = rowsFromItems(described);
    expect(rows[0].description).toBe("Quarterly prices by area");

    const built = itemsFromRows(rows, 1);
    expect(built.ok && built.items).toEqual(described);

    const blank = itemsFromRows([{ ...rows[0], description: "  " }], 1);
    expect(blank.ok && blank.items).toEqual([
      { label: "Prices", link: { type: "page", pageId: PAGE } },
    ]);
  });

  test("a row more than one level below the row above is an issue at that row", () => {
    const built = itemsFromRows([row("A"), row("B", 3)], 3);

    expect(built).toEqual({
      ok: false,
      issues: [
        {
          row: 1,
          message:
            "This item is more than one level deeper than the item above it.",
        },
      ],
    });
  });

  test("the first row can't sit under anything, and no row goes past the depth", () => {
    const built = itemsFromRows(
      [row("A", 2), row("B"), row("C", 2), row("D", 3)],
      2,
    );

    expect(built.ok).toBe(false);
    expect(!built.ok && built.issues.map((issue) => issue.row)).toEqual([0, 3]);
    expect(!built.ok && built.issues[1].message).toBe(
      "This menu goes 2 levels deep at most: move this item out a level.",
    );
  });

  test("reads the rows a form posted, in index order", () => {
    const form = new FormData();
    form.append("rows.1.level", "2");
    form.append("rows.1.kind", "url");
    form.append("rows.1.url", " /blog ");
    form.append("rows.1.label", "Blog");
    form.append("rows.1.new_tab", "1");
    form.append("rows.0.level", "1");
    form.append("rows.0.kind", "page");
    form.append("rows.0.page", PAGE);
    form.append("rows.0.label", "");
    form.append("rows.10.level", "nonsense");
    form.append("rows.10.kind", "weird");

    expect(readMenuRows(form)).toEqual([
      { ...blankRow(1), pageId: PAGE },
      {
        ...blankRow(2),
        kind: "url",
        url: "/blog",
        newTab: true,
        label: "Blog",
      },
      blankRow(1),
    ]);
  });
});

describe("file rows", () => {
  const FILE = "33333333-3333-4333-8333-333333333333";

  test("a file row posts its file and becomes a file link, and comes back", () => {
    const form = new FormData();
    form.append("rows.0.level", "1");
    form.append("rows.0.kind", "file");
    form.append("rows.0.file", FILE);
    form.append("rows.0.page", PAGE);
    form.append("rows.0.label", "Price list");
    const rows = readMenuRows(form);
    expect(rows).toEqual([
      {
        ...blankRow(1),
        kind: "file",
        fileId: FILE,
        pageId: PAGE,
        label: "Price list",
      },
    ]);
    const built = itemsFromRows(rows, 1);
    if (!built.ok) throw new Error("rows refused");
    const { items } = built;
    expect(items).toEqual([
      { label: "Price list", link: { type: "file", fileId: FILE } },
    ]);
    expect(rowsFromItems(items)).toEqual([
      { ...blankRow(1), kind: "file", fileId: FILE, label: "Price list" },
    ]);
  });
});

describe("placeIssues", () => {
  const paths = ["items.0", "items.0.children.0", "items.1"];

  test("puts each issue on the deepest row it is under, by the box it names", () => {
    const placed = placeIssues(
      [
        { path: "items.0.children.0.link.url", message: "Bad URL" },
        { path: "items.0.label", message: "Needs a label" },
        { path: "items.1.children", message: "Too deep" },
        { path: "items", message: "Too many" },
      ],
      paths,
    );

    expect(placed.byRow.get(1)?.get("url")).toEqual(["Bad URL"]);
    expect(placed.byRow.get(0)?.get("label")).toEqual(["Needs a label"]);
    expect(placed.byRow.get(2)?.get("row")).toEqual(["Too deep"]);
    expect(placed.menu).toEqual(["Too many"]);
  });
});

describe("row actions", () => {
  // A
  //   A1
  //     A1a
  //   A2
  // B
  const rows = [row("A"), row("A1", 2), row("A1a", 3), row("A2", 2), row("B")];

  test("parses the button's value, and nothing else", () => {
    expect(parseRowAction("up:3")).toEqual({ kind: "up", row: 3 });
    expect(parseRowAction("append")).toEqual({ kind: "append" });
    expect(parseRowAction("drop:1")).toBeNull();
    expect(parseRowAction(null)).toBeNull();
  });

  test("moving down swaps an item and everything under it with the next sibling", () => {
    const moved = applyRowAction(rows, { kind: "down", row: 0 }, limits);

    expect(outline(moved.rows)).toEqual([
      "1:B",
      "1:A",
      "2:A1",
      "3:A1a",
      "2:A2",
    ]);
    expect(moved.focus).toBe(1);
  });

  test("moving up stays among siblings", () => {
    const moved = applyRowAction(rows, { kind: "up", row: 3 }, limits);

    expect(outline(moved.rows)).toEqual([
      "1:A",
      "2:A2",
      "2:A1",
      "3:A1a",
      "1:B",
    ]);
    expect(moved.focus).toBe(1);
    // The first child has no sibling above it, so its Move up does nothing.
    expect(rowAbilities(rows, 1, limits).up).toBe(false);
    expect(applyRowAction(rows, { kind: "up", row: 1 }, limits).rows).toEqual(
      rows,
    );
  });

  test("indenting puts an item under the sibling above, within the depth", () => {
    const indented = applyRowAction(rows, { kind: "indent", row: 3 }, limits);
    expect(outline(indented.rows)).toEqual([
      "1:A",
      "2:A1",
      "3:A1a",
      "3:A2",
      "1:B",
    ]);

    // B would take nothing deeper than level 2 under A: allowed at depth 2.
    expect(rowAbilities(rows, 4, { depth: 2, maxItems: null }).indent).toBe(
      true,
    );
    // B's grandchild is already at level 3, so B can't go in a level on a
    // 3-deep menu.
    expect(
      rowAbilities([row("A"), row("B"), row("B1", 2), row("B1a", 3)], 1, limits)
        .indent,
    ).toBe(false);
  });

  test("outdenting places an item straight after its parent, leaving later siblings", () => {
    const outdented = applyRowAction(rows, { kind: "outdent", row: 1 }, limits);

    expect(outline(outdented.rows)).toEqual([
      "1:A",
      "2:A2",
      "1:A1",
      "2:A1a",
      "1:B",
    ]);
    expect(outdented.focus).toBe(2);
  });

  test("removing an item removes the items under it", () => {
    const removed = applyRowAction(rows, { kind: "remove", row: 1 }, limits);

    expect(outline(removed.rows)).toEqual(["1:A", "2:A2", "1:B"]);
  });

  test("adding puts a blank item after the row's subtree, at its level", () => {
    const added = applyRowAction(rows, { kind: "add", row: 1 }, limits);

    expect(outline(added.rows)).toEqual([
      "1:A",
      "2:A1",
      "3:A1a",
      "2:",
      "2:A2",
      "1:B",
    ]);
    expect(added.rows[3]).toEqual(blankRow(2));
    expect(added.focus).toBe(3);
  });

  test("nothing is added past the menu's cap", () => {
    const full = { depth: 3, maxItems: 5 };

    expect(rowAbilities(rows, 0, full).add).toBe(false);
    expect(applyRowAction(rows, { kind: "append" }, full).rows).toEqual(rows);
    expect(
      outline(applyRowAction(rows, { kind: "append" }, limits).rows).at(-1),
    ).toBe("1:");
  });
});
