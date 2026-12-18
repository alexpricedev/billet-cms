/**
 * A menu's tree as the editor's rows, and back.
 *
 * The editor is a plain form, so it cannot post a tree: it posts a flat,
 * ordered list of rows, each with a level (1 for the top, up to the menu's
 * depth), a kind (a page link, a file link, a URL link or a label-only
 * heading), the link's
 * parts and the item's words. A row sits under the nearest row above it with a
 * lower level, which is how an outline reads. Turning the rows into the stored
 * `MenuItem` tree is here, as are the row actions the form's buttons post
 * (add, remove, move, indent, outdent): each re-renders the rows without
 * saving, so the whole editor works with JavaScript off.
 *
 * An item moves with everything under it. Moving swaps it with the sibling
 * beside it, indenting puts it under the sibling above it, and outdenting
 * places it straight after its parent, so the siblings that followed it stay
 * where they were rather than becoming its children.
 */
import type { MenuItem } from "@alexpricedev/billet-cms/fields";
import type { FieldIssue } from "./drafts";

export type MenuRowKind = "page" | "file" | "url" | "label";

export interface MenuRow {
  /** 1 at the top of the tree, up to the menu's depth. */
  level: number;
  kind: MenuRowKind;
  /** The page a page link goes to; empty until one is chosen. */
  pageId: string;
  /** The file a file link goes to; empty until one is chosen. */
  fileId: string;
  /** Where a URL link goes. */
  url: string;
  newTab: boolean;
  /**
   * The item's words; empty for a page or file link that reads as the page's
   * title or the file's name.
   */
  label: string;
  /** The line that goes with the words, on a menu whose items carry one. */
  description: string;
}

/** A new row: a page link, so the first thing the editor sees is the picker. */
export const blankRow = (level: number): MenuRow => ({
  level,
  kind: "page",
  pageId: "",
  fileId: "",
  url: "",
  newTab: false,
  label: "",
  description: "",
});

/** The stored tree as rows, depth first, the way the editor shows it. */
export const rowsFromItems = (
  items: readonly MenuItem[],
  level = 1,
): MenuRow[] =>
  items.flatMap((item) => [
    {
      level,
      kind: item.link ? item.link.type : "label",
      pageId: item.link?.type === "page" ? item.link.pageId : "",
      fileId: item.link?.type === "file" ? item.link.fileId : "",
      url: item.link?.type === "url" ? item.link.url : "",
      newTab: item.link?.newTab === true,
      label: item.label ?? "",
      description: item.description ?? "",
    } satisfies MenuRow,
    ...rowsFromItems(item.children ?? [], level + 1),
  ]);

const KINDS: readonly MenuRowKind[] = ["page", "file", "url", "label"];

const text = (value: FormDataEntryValue | null): string =>
  typeof value === "string" ? value : "";

/**
 * The rows a form posted, in index order.
 *
 * A row exists when its `level` was posted; a level that is not a positive
 * whole number reads as the top, and an unknown kind as a page link, so a
 * tampered post becomes a row the editor can see and fix rather than a 500.
 */
export const readMenuRows = (formData: FormData): MenuRow[] => {
  const indexes = new Set<number>();
  for (const key of formData.keys()) {
    const match = /^rows\.(\d{1,4})\.level$/.exec(key);
    if (match) indexes.add(Number(match[1]));
  }
  return [...indexes]
    .sort((a, b) => a - b)
    .map((index) => {
      const field = (name: string) => formData.get(`rows.${index}.${name}`);
      const level = Number.parseInt(text(field("level")), 10);
      const kind = text(field("kind")) as MenuRowKind;
      return {
        level: Number.isSafeInteger(level) && level > 0 ? level : 1,
        kind: KINDS.includes(kind) ? kind : "page",
        pageId: text(field("page")).trim(),
        fileId: text(field("file")).trim(),
        url: text(field("url")).trim(),
        newTab: field("new_tab") !== null,
        label: text(field("label")),
        description: text(field("description")),
      };
    });
};

const itemOf = (row: MenuRow): MenuItem => {
  const words = {
    ...(row.label.trim() === "" ? {} : { label: row.label }),
    ...(row.description.trim() === "" ? {} : { description: row.description }),
  };
  const newTab = row.newTab ? { newTab: true } : {};
  if (row.kind === "label") return words;
  if (row.kind === "url") {
    return { ...words, link: { type: "url", url: row.url, ...newTab } };
  }
  if (row.kind === "file") {
    return { ...words, link: { type: "file", fileId: row.fileId, ...newTab } };
  }
  return { ...words, link: { type: "page", pageId: row.pageId, ...newTab } };
};

/** A message for one row, by its index in the form. */
export interface RowIssue {
  row: number;
  message: string;
}

export type RowsToItems =
  | {
      ok: true;
      items: MenuItem[];
      /** Each row's place in the tree, `items.0.children.1`, by row index. */
      paths: string[];
    }
  | { ok: false; issues: RowIssue[] };

/**
 * Build the tree the rows describe.
 *
 * A row more than one level deeper than the row above it has no parent to sit
 * under, and a row deeper than the menu allows has nowhere to go: either is an
 * issue on that row, and the tree is not built. Everything else — a missing
 * page, a URL link without words — is the schema's to say, at the path this
 * returns for the row.
 */
export const itemsFromRows = (
  rows: readonly MenuRow[],
  depth: number,
): RowsToItems => {
  const issues: RowIssue[] = [];
  for (const [index, row] of rows.entries()) {
    const above = index === 0 ? 0 : rows[index - 1].level;
    if (row.level > depth) {
      issues.push({
        row: index,
        message:
          depth === 1
            ? "This menu has one level: move this item out to the top level."
            : `This menu goes ${depth} levels deep at most: move this item out a level.`,
      });
    } else if (row.level > above + 1) {
      issues.push({
        row: index,
        message:
          index === 0
            ? "The first item can't sit under another: move it out to the top level."
            : "This item is more than one level deeper than the item above it.",
      });
    }
  }
  if (issues.length > 0) return { ok: false, issues };

  const items: MenuItem[] = [];
  const paths: string[] = [];
  const stack: { level: number; item: MenuItem; path: string }[] = [];
  for (const row of rows) {
    while (stack.length > 0 && stack[stack.length - 1].level >= row.level) {
      stack.pop();
    }
    const item = itemOf(row);
    const parent = stack[stack.length - 1];
    let path: string;
    if (parent) {
      parent.item.children ??= [];
      path = `${parent.path}.children.${parent.item.children.length}`;
      parent.item.children.push(item);
    } else {
      path = `items.${items.length}`;
      items.push(item);
    }
    paths.push(path);
    stack.push({ level: row.level, item, path });
  }
  return { ok: true, items, paths };
};

/** Where a validation issue belongs: a row's box, the row as a whole, or the menu. */
export interface PlacedIssues {
  /**
   * Keyed by row index, then by the part of the row: `label`, `description`,
   * `url`, `page`, `file` or `row`.
   */
  byRow: Map<number, Map<string, string[]>>;
  /** Issues about the whole menu, such as its item cap. */
  menu: string[];
}

const PART_BY_SUFFIX: Record<string, string> = {
  label: "label",
  description: "description",
  "link.url": "url",
  "link.pageId": "page",
  "link.fileId": "file",
};

/**
 * Put the schema's issues back on the rows they came from, using the tree
 * paths `itemsFromRows` returned. An issue under an item's `children` (it holds
 * items deeper than the menu allows) is the item's own row's.
 */
export const placeIssues = (
  issues: readonly FieldIssue[],
  paths: readonly string[],
): PlacedIssues => {
  const placed: PlacedIssues = { byRow: new Map(), menu: [] };
  for (const issue of issues) {
    // The longest row path the issue sits under: `items.0.children.1.label`
    // belongs to `items.0.children.1`, not to its parent `items.0`.
    let row = -1;
    for (const [index, path] of paths.entries()) {
      if (
        (issue.path === path || issue.path.startsWith(`${path}.`)) &&
        (row === -1 || path.length > paths[row].length)
      ) {
        row = index;
      }
    }
    if (row === -1) {
      placed.menu.push(issue.message);
      continue;
    }
    const suffix = issue.path.slice(paths[row].length + 1);
    const part = PART_BY_SUFFIX[suffix] ?? "row";
    const parts = placed.byRow.get(row) ?? new Map<string, string[]>();
    parts.set(part, [...(parts.get(part) ?? []), issue.message]);
    placed.byRow.set(row, parts);
  }
  return placed;
};

export type RowActionKind =
  | "add"
  | "remove"
  | "up"
  | "down"
  | "indent"
  | "outdent";

export type RowAction =
  | { kind: RowActionKind; row: number }
  | { kind: "append" };

const ACTIONS: readonly RowActionKind[] = [
  "add",
  "remove",
  "up",
  "down",
  "indent",
  "outdent",
];

/** The action a row button posted (`up:3`, `append`), or null for a save. */
export const parseRowAction = (
  value: FormDataEntryValue | null,
): RowAction | null => {
  if (value === "append") return { kind: "append" };
  if (typeof value !== "string") return null;
  const match = /^([a-z]+):(\d{1,4})$/.exec(value);
  if (!match) return null;
  const kind = match[1] as RowActionKind;
  return ACTIONS.includes(kind) ? { kind, row: Number(match[2]) } : null;
};

/** One past the last row under `index`: the end of its subtree. */
const subtreeEnd = (rows: readonly MenuRow[], index: number): number => {
  let end = index + 1;
  while (end < rows.length && rows[end].level > rows[index].level) end += 1;
  return end;
};

/** The sibling directly above a row, or -1 when it is the first under its parent. */
const previousSibling = (rows: readonly MenuRow[], index: number): number => {
  let at = index - 1;
  while (at >= 0 && rows[at].level > rows[index].level) at -= 1;
  return at >= 0 && rows[at].level === rows[index].level ? at : -1;
};

/** The sibling directly below a row, or -1 when it is the last. */
const nextSibling = (rows: readonly MenuRow[], index: number): number => {
  const end = subtreeEnd(rows, index);
  return end < rows.length && rows[end].level === rows[index].level ? end : -1;
};

export interface MenuLimits {
  depth: number;
  /** The most items across every level, or null for no cap. */
  maxItems: number | null;
}

/** Which of a row's buttons would do something, so the rest render disabled. */
export interface RowAbilities {
  up: boolean;
  down: boolean;
  indent: boolean;
  outdent: boolean;
  add: boolean;
}

export const rowAbilities = (
  rows: readonly MenuRow[],
  index: number,
  limits: MenuLimits,
): RowAbilities => {
  const end = subtreeEnd(rows, index);
  const deepest = Math.max(...rows.slice(index, end).map((row) => row.level));
  return {
    up: previousSibling(rows, index) !== -1,
    down: nextSibling(rows, index) !== -1,
    indent: previousSibling(rows, index) !== -1 && deepest < limits.depth,
    outdent: rows[index].level > 1,
    add: canAdd(rows, limits),
  };
};

/** Whether the menu has room for another item. */
export const canAdd = (rows: readonly MenuRow[], limits: MenuLimits): boolean =>
  limits.maxItems === null || rows.length < limits.maxItems;

export interface ActionResult {
  rows: MenuRow[];
  /** The row the action left the editor at, which the re-rendered page opens on. */
  focus: number | null;
}

/**
 * Apply one row button. An action the row cannot take (moving the first item
 * up, adding past the cap) leaves the rows as they were: its button was
 * rendered disabled, so only a stale or hand-made post reaches here with one.
 */
export const applyRowAction = (
  rows: readonly MenuRow[],
  action: RowAction,
  limits: MenuLimits,
): ActionResult => {
  const unchanged = { rows: [...rows], focus: null };
  if (action.kind === "append") {
    if (!canAdd(rows, limits)) return unchanged;
    return { rows: [...rows, blankRow(1)], focus: rows.length };
  }

  const index = action.row;
  if (index >= rows.length) return unchanged;
  const abilities = rowAbilities(rows, index, limits);
  const end = subtreeEnd(rows, index);
  const block = rows.slice(index, end);

  switch (action.kind) {
    case "add": {
      if (!abilities.add) return unchanged;
      return {
        rows: [
          ...rows.slice(0, end),
          blankRow(rows[index].level),
          ...rows.slice(end),
        ],
        focus: end,
      };
    }
    case "remove":
      return {
        rows: [...rows.slice(0, index), ...rows.slice(end)],
        focus:
          rows.length - block.length > 0
            ? Math.min(index, rows.length - block.length - 1)
            : null,
      };
    case "up": {
      if (!abilities.up) return unchanged;
      const above = previousSibling(rows, index);
      return {
        rows: [
          ...rows.slice(0, above),
          ...block,
          ...rows.slice(above, index),
          ...rows.slice(end),
        ],
        focus: above,
      };
    }
    case "down": {
      if (!abilities.down) return unchanged;
      const below = nextSibling(rows, index);
      const belowEnd = subtreeEnd(rows, below);
      return {
        rows: [
          ...rows.slice(0, index),
          ...rows.slice(below, belowEnd),
          ...block,
          ...rows.slice(belowEnd),
        ],
        focus: index + (belowEnd - below),
      };
    }
    case "indent": {
      if (!abilities.indent) return unchanged;
      return {
        rows: [
          ...rows.slice(0, index),
          ...block.map((row) => ({ ...row, level: row.level + 1 })),
          ...rows.slice(end),
        ],
        focus: index,
      };
    }
    case "outdent": {
      if (!abilities.outdent) return unchanged;
      let parent = index - 1;
      while (parent >= 0 && rows[parent].level >= rows[index].level) {
        parent -= 1;
      }
      // Straight after the parent's whole subtree, with this item's block
      // taken out of it first.
      const rest = [...rows.slice(0, index), ...rows.slice(end)];
      const at = parent < 0 ? index : subtreeEnd(rows, parent) - block.length;
      return {
        rows: [
          ...rest.slice(0, at),
          ...block.map((row) => ({ ...row, level: row.level - 1 })),
          ...rest.slice(at),
        ],
        focus: at,
      };
    }
  }
};
