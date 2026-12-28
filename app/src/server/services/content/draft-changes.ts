/**
 * What a draft changes, in an editor's words.
 *
 * Pure functions over two versions of the same thing, live and draft, so every
 * sentence the Drafts page shows is tested without a database. Settings are
 * short enough to show side by side; blocks, fields and menus are named rather
 * than quoted, because the page itself is the place to read them.
 */
import { isDeepStrictEqual } from "node:util";
import type { FieldMetadata } from "@alexpricedev/billet-cms/contract";
import type { MenuItem } from "@alexpricedev/billet-cms/fields";
import { blockLabel } from "../../utils/block-title";
import type { BlockTypeRecord, PageTypeRecord } from "./definitions";
import type { PageBlock, PageContent } from "./page-content";

export interface DraftChange {
  /** What changed, e.g. "SEO description". */
  label: string;
  /** What the site shows now; absent when `draft` is a sentence of its own. */
  live?: string;
  draft: string;
}

const LIST = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** "Hero, Text and FAQs". */
export const joinWords = (words: readonly string[]): string =>
  LIST.format(words);

const unique = (words: readonly string[]): string[] => [...new Set(words)];

const count = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

/** A field in an editor's words: its label, else its name spaced out. */
export const fieldLabel = (field: Pick<FieldMetadata, "name" | "label">) =>
  blockLabel({ name: field.name, label: field.label ?? "" });

/** Which declared fields differ, as "Heading and Button changed.", or `null`. */
export const fieldsSentence = (
  fields: readonly FieldMetadata[],
  live: Record<string, unknown>,
  draft: Record<string, unknown>,
): string | null => {
  const changed = fields.filter(
    (field) => !isDeepStrictEqual(live[field.name], draft[field.name]),
  );
  return changed.length > 0
    ? `${joinWords(changed.map(fieldLabel))} changed.`
    : null;
};

export interface BlockDifference {
  /** Block type names, one entry per block. */
  changed: string[];
  added: string[];
  removed: string[];
  moved: string[];
}

/**
 * Compare two lists of blocks.
 *
 * Blocks carry no id, so they are matched by what they hold. The longest run
 * the two lists share in order is what stayed put. Of the rest, an identical
 * block found elsewhere moved, one of the same type changed, and anything left
 * over was added or removed.
 */
const matchBlocks = (
  live: readonly PageBlock[],
  draft: readonly PageBlock[],
): Record<keyof BlockDifference, PageBlock[]> => {
  // lengths[i][j]: the longest shared run of live[i..] and draft[j..].
  const lengths = Array.from({ length: live.length + 1 }, () =>
    new Array<number>(draft.length + 1).fill(0),
  );
  for (let i = live.length - 1; i >= 0; i--) {
    for (let j = draft.length - 1; j >= 0; j--) {
      lengths[i][j] = isDeepStrictEqual(live[i], draft[j])
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }

  const removed: PageBlock[] = [];
  const added: PageBlock[] = [];
  let i = 0;
  let j = 0;
  while (i < live.length && j < draft.length) {
    if (isDeepStrictEqual(live[i], draft[j])) {
      i++;
      j++;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      removed.push(live[i++]);
    } else {
      added.push(draft[j++]);
    }
  }
  removed.push(...live.slice(i));
  added.push(...draft.slice(j));

  const pairUp = (same: (a: PageBlock, b: PageBlock) => boolean) => {
    const paired: PageBlock[] = [];
    for (const block of [...added]) {
      const match = removed.findIndex((candidate) => same(candidate, block));
      if (match === -1) continue;
      removed.splice(match, 1);
      added.splice(added.indexOf(block), 1);
      paired.push(block);
    }
    return paired;
  };
  const moved = pairUp(isDeepStrictEqual);
  const changed = pairUp((a, b) => a.type === b.type);

  return { changed, moved, added, removed };
};

/** What differs between two lists of blocks, as block types. */
export const diffBlocks = (
  live: readonly PageBlock[],
  draft: readonly PageBlock[],
): BlockDifference => {
  const types = (blocks: PageBlock[]) => blocks.map(({ type }) => type);
  const { changed, moved, added, removed } = matchBlocks(live, draft);
  return {
    changed: types(changed),
    moved: types(moved),
    added: types(added),
    removed: types(removed),
  };
};

export type BlockState = "Added" | "Changed" | "Moved" | null;

/** What each of a draft's blocks is next to the live page, in the draft's order. */
export const blockStates = (
  live: readonly PageBlock[],
  draft: readonly PageBlock[],
): BlockState[] => {
  const { changed, moved, added } = matchBlocks(live, draft);
  return draft.map((block) => {
    if (added.includes(block)) return "Added";
    if (changed.includes(block)) return "Changed";
    return moved.includes(block) ? "Moved" : null;
  });
};

const typeLabels = (
  types: readonly string[],
  blockTypes: ReadonlyMap<string, BlockTypeRecord>,
): string =>
  unique(
    types.map((name) =>
      blockLabel({ name, label: blockTypes.get(name)?.label ?? "" }),
    ),
  ).join(", ");

/** "2 blocks changed (Hero, Text) and 1 added (FAQs).", or `null`. */
export const blocksSentence = (
  live: readonly PageBlock[],
  draft: readonly PageBlock[],
  blockTypes: ReadonlyMap<string, BlockTypeRecord>,
): string | null => {
  const difference = diffBlocks(live, draft);
  const parts = (["changed", "added", "removed", "moved"] as const)
    .filter((verb) => difference[verb].length > 0)
    .map((verb, index) => {
      const types = difference[verb];
      const number = index === 0 ? count(types.length, "block") : types.length;
      return `${number} ${verb} (${typeLabels(types, blockTypes)})`;
    });
  return parts.length > 0 ? `${joinWords(parts)}.` : null;
};

/** The settings of a page, live or drafted, already in words. */
export interface PageVersion {
  title: string;
  url: string;
  seoDescription: string | null;
  /** The social image's description, or `null` for none. */
  socialImage: string | null;
  pageType: string;
  content: PageContent;
}

const NO_SEO_DESCRIPTION = "None. The site uses its default.";
const READ_IN_PREVIEW = "Preview the draft to read it on the page.";

/** A page's draft against what is live, or against nothing (`live` null). */
export const pageChanges = (
  live: PageVersion | null,
  draft: PageVersion,
  pageTypes: ReadonlyMap<string, PageTypeRecord>,
  blockTypes: ReadonlyMap<string, BlockTypeRecord>,
): DraftChange[] => {
  const changes: DraftChange[] = [];
  if (!live) {
    changes.push({
      label: "New page",
      draft:
        "This page has never been live. Publishing puts it on the site at the address above.",
    });
    if (draft.seoDescription) {
      changes.push({ label: "SEO description", draft: draft.seoDescription });
    }
    if (draft.socialImage) {
      changes.push({ label: "Social image", draft: draft.socialImage });
    }
    const types = draft.content.blocks.map((block) => block.type);
    changes.push({
      label: "Content",
      draft:
        types.length === 0
          ? "No blocks yet."
          : `${count(types.length, "block")}: ${typeLabels(types, blockTypes)}.`,
    });
    return changes;
  }

  const pair = (label: string, before: string, after: string) => {
    if (before !== after) changes.push({ label, live: before, draft: after });
  };
  const typeLabel = (name: string) =>
    blockLabel({ name, label: pageTypes.get(name)?.label ?? "" });

  if (live.url !== draft.url) {
    changes.push({
      label: "URL",
      live: live.url,
      draft: `${draft.url}. The old address will redirect here.`,
    });
  }
  pair("Title", live.title, draft.title);
  pair(
    "SEO description",
    live.seoDescription ?? NO_SEO_DESCRIPTION,
    draft.seoDescription ?? NO_SEO_DESCRIPTION,
  );
  pair("Social image", live.socialImage ?? "None", draft.socialImage ?? "None");
  pair("Page type", typeLabel(live.pageType), typeLabel(draft.pageType));

  const fields = fieldsSentence(
    pageTypes.get(draft.pageType)?.fields ?? [],
    live.content.fields ?? {},
    draft.content.fields ?? {},
  );
  if (fields) changes.push({ label: "Details", draft: fields });

  const blocks = blocksSentence(
    live.content.blocks,
    draft.content.blocks,
    blockTypes,
  );
  if (blocks) {
    changes.push({ label: "Content", draft: `${blocks} ${READ_IN_PREVIEW}` });
  }
  return changes;
};

interface FlatLink {
  /** What the item points at; a heading is its own words. */
  target: string;
  words: string;
  parent: FlatLink | null;
  /** Its place among its parent's items. */
  index: number;
  item: Omit<MenuItem, "children">;
}

/** Every item in a menu, top to bottom, with the words the site shows. */
const flattenMenu = (
  items: readonly MenuItem[],
  titles: ReadonlyMap<string, string>,
  parent: FlatLink | null = null,
): FlatLink[] =>
  items.flatMap(({ children, ...item }, index) => {
    const { link } = item;
    const [target, fallback] =
      link?.type === "page"
        ? [`page:${link.pageId}`, titles.get(link.pageId) ?? "A deleted page"]
        : link?.type === "file"
          ? [`file:${link.fileId}`, titles.get(link.fileId) ?? "A deleted file"]
          : link
            ? [`url:${link.url}`, link.url]
            : [`heading:${item.label ?? ""}`, "A heading"];
    const words = item.label ?? fallback;
    const flat = { target, words, parent, index, item };
    return [flat, ...flattenMenu(children ?? [], titles, flat)];
  });

/**
 * A menu's draft against what is live: "2 links added: Yorkshire and Kent
 * (under Habitat banks).", or `null` when nothing differs.
 */
export const menuSentence = (
  live: readonly MenuItem[],
  draft: readonly MenuItem[],
  titles: ReadonlyMap<string, string>,
): string | null => {
  if (isDeepStrictEqual(live, draft)) return null;

  const before = flattenMenu(live, titles);
  const after = flattenMenu(draft, titles);
  const drafted = new Set(after.map(({ target }) => target));
  const added: FlatLink[] = [];
  const changed: FlatLink[] = [];
  const moved: FlatLink[] = [];

  const take = (same: (candidate: FlatLink) => boolean) => {
    const index = before.findIndex(same);
    return index === -1 ? null : before.splice(index, 1)[0];
  };
  // Parents come before their children in both lists, so an item's parent is
  // compared by what it was matched to. By its words, renaming a parent would
  // move everything under it.
  const matched = new Map<FlatLink, FlatLink>();
  const sameParent = (old: FlatLink, link: FlatLink) =>
    link.parent ? matched.get(link.parent) === old.parent : !old.parent;
  const isHeading = ({ item }: FlatLink) => !item.link;

  const unmatched: FlatLink[] = [];
  for (const link of after) {
    const match =
      take((old) => old.target === link.target && sameParent(old, link)) ??
      take((old) => old.target === link.target) ??
      // The same words in the same place, pointing somewhere new, is one link
      // edited rather than one removed and another added.
      take(
        (old) =>
          old.words === link.words &&
          sameParent(old, link) &&
          !drafted.has(old.target),
      ) ??
      // A heading is its own words, so a renamed one is found by its place.
      take(
        (old) =>
          isHeading(old) &&
          isHeading(link) &&
          old.index === link.index &&
          sameParent(old, link) &&
          !drafted.has(old.target),
      );
    if (!match) {
      unmatched.push(link);
      continue;
    }
    matched.set(link, match);
    if (!isDeepStrictEqual(match.item, link.item)) changed.push(link);
    else if (!sameParent(match, link)) moved.push(link);
  }
  // What is left can still pair by words, where another copy of the old link
  // stayed in the menu.
  for (const link of unmatched) {
    const match = take(
      (old) => old.words === link.words && sameParent(old, link),
    );
    (match ? changed : added).push(link);
  }

  const name = (link: FlatLink) =>
    link.parent ? `${link.words} (under ${link.parent.words})` : link.words;
  const sentences = (
    [
      ["added", added],
      ["changed", changed],
      ["moved", moved],
      ["removed", before],
    ] as const
  )
    .filter(([, links]) => links.length > 0)
    .map(
      ([verb, links]) =>
        `${count(links.length, "link")} ${verb}: ${joinWords(links.map(name))}.`,
    );
  return sentences.length > 0
    ? sentences.join(" ")
    : "The links are in a different order.";
};
