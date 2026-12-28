import { describe, expect, test } from "bun:test";
import type { MenuItem } from "@alexpricedev/billet-cms/fields";
import type { BlockTypeRecord } from "./definitions";
import {
  blockStates,
  blocksSentence,
  diffBlocks,
  fieldsSentence,
  menuSentence,
  type PageVersion,
  pageChanges,
} from "./draft-changes";

const text = (words: string) => ({ type: "text", words });
const hero = (heading: string) => ({ type: "hero", heading });

const blockTypes = new Map(
  [
    ["hero", "Hero"],
    ["text", "Text"],
    ["fullImage", ""],
  ].map(([name, label]) => [name, { name, label } as BlockTypeRecord]),
);

describe("comparing blocks", () => {
  test("names each kind of change once per block type", () => {
    expect(
      blocksSentence(
        [hero("Old"), text("One"), text("Two")],
        [hero("New"), text("1"), text("2"), { type: "fullImage" }],
        blockTypes,
      ),
    ).toBe("3 blocks changed (Hero, Text) and 1 added (Full image).");
  });

  test("an insert at the top leaves the blocks below it unchanged", () => {
    expect(
      diffBlocks(
        [text("One"), text("Two")],
        [text("New"), text("One"), text("Two")],
      ),
    ).toEqual({ added: ["text"], changed: [], moved: [], removed: [] });
  });

  test("a reordered block moved, rather than being removed and added", () => {
    expect(
      blocksSentence(
        [hero("A"), text("One"), text("Two")],
        [text("One"), text("Two"), hero("A")],
        blockTypes,
      ),
    ).toBe("1 block moved (Hero).");
  });

  test("says nothing when the blocks are the same", () => {
    expect(blocksSentence([hero("A")], [hero("A")], blockTypes)).toBeNull();
  });
});

test("names changed fields by label, or by a readable name", () => {
  const field = (name: string, label?: string) => ({
    name,
    label,
    kind: "text" as const,
    required: false,
  });
  expect(
    fieldsSentence(
      [field("heading", "Heading"), field("buttonText"), field("intro")],
      { heading: "a", buttonText: "b", intro: "same" },
      { heading: "A", intro: "same" },
    ),
  ).toBe("Heading and Button text changed.");
});

describe("comparing menus", () => {
  const url = (label: string, to: string, children?: MenuItem[]): MenuItem => ({
    label,
    link: { type: "url", url: to },
    ...(children ? { children } : {}),
  });
  const titles = new Map([["page-1", "About us"]]);

  test("names added links with the item they sit under", () => {
    expect(
      menuSentence(
        [url("Banks", "/banks")],
        [url("Banks", "/banks", [url("Kent", "/banks/kent")])],
        titles,
      ),
    ).toBe("1 link added: Kent (under Banks).");
  });

  test("a link with no words of its own reads as its page's title", () => {
    expect(
      menuSentence([{ link: { type: "page", pageId: "page-1" } }], [], titles),
    ).toBe("1 link removed: About us.");
  });

  test("a link pointed somewhere new, or reworded, changed", () => {
    expect(
      menuSentence(
        [url("Shop", "/old"), url("Blog", "/blog")],
        [url("Shop", "/new"), url("Journal", "/blog")],
        titles,
      ),
    ).toBe("2 links changed: Shop and Journal.");
  });

  test("renaming a heading changes it alone, not the links under it", () => {
    const heading = (label: string, children: MenuItem[]) => ({
      label,
      children,
    });
    const links = [url("Kent", "/kent"), url("Surrey", "/surrey")];
    expect(
      menuSentence(
        [url("Shop", "/shop"), heading("About", links)],
        [url("Shop", "/shop"), heading("Company", links)],
        titles,
      ),
    ).toBe("1 link changed: Company.");
    expect(
      menuSentence(
        [heading("About", links)],
        [heading("Company", links.slice(1)), url("Kent", "/kent")],
        titles,
      ),
    ).toBe("1 link changed: Company. 1 link moved: Kent.");
  });

  test("pointing a parent link somewhere new leaves its children alone", () => {
    const children = [url("Kent", "/kent")];
    expect(
      menuSentence(
        [url("Banks", "/old", children)],
        [url("Banks", "/new", children)],
        titles,
      ),
    ).toBe("1 link changed: Banks.");
  });

  test("a new order is said, not listed link by link", () => {
    expect(
      menuSentence(
        [url("A", "/a"), url("B", "/b")],
        [url("B", "/b"), url("A", "/a")],
        titles,
      ),
    ).toBe("The links are in a different order.");
  });
});

describe("comparing pages", () => {
  const live: PageVersion = {
    title: "Kent",
    url: "/kent",
    seoDescription: null,
    socialImage: null,
    pageType: "landing",
    content: { blocks: [hero("Kent")] },
  };

  test("pairs each changed setting and leaves the rest out", () => {
    const changes = pageChanges(
      live,
      {
        ...live,
        title: "Banks in Kent",
        url: "/banks/kent",
        seoDescription: "Buy units.",
      },
      new Map(),
      blockTypes,
    );
    expect(changes).toEqual([
      {
        label: "URL",
        live: "/kent",
        draft: "/banks/kent. The old address will redirect here.",
      },
      { label: "Title", live: "Kent", draft: "Banks in Kent" },
      {
        label: "SEO description",
        live: "None. The site uses its default.",
        draft: "Buy units.",
      },
    ]);
  });

  test("a page that was never live lists what it holds", () => {
    const changes = pageChanges(null, live, new Map(), blockTypes);
    expect(changes.map((change) => change.label)).toEqual([
      "New page",
      "Content",
    ]);
    expect(changes[1].draft).toBe("1 block: Hero.");
  });
});

describe("blockStates", () => {
  test("says what each block is next to the live page, in the draft's order", () => {
    expect(
      blockStates(
        [hero("Kent"), text("One"), text("Two")],
        [text("Two"), hero("Kent and Essex"), text("One"), text("Three")],
      ),
    ).toEqual([null, "Changed", "Moved", "Added"]);
  });

  test("tells two blocks holding the same words apart", () => {
    expect(blockStates([text("Same")], [text("Same"), text("Same")])).toEqual([
      null,
      "Added",
    ]);
  });
});
