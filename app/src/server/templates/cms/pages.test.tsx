import { describe, expect, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import {
  buildPageTree,
  groupPages,
  type PageRecord,
  type PageState,
  type PageTypeRecord,
} from "../../services/content";
import type { User } from "../../services/users";
import { PagesList, pagesHref, pagesView } from "./pages";

const user = { id: "u1", email: "priya@example.com" } as unknown as User;

const page = (
  overrides: Pick<PageRecord, "id" | "title" | "url" | "pageType"> &
    Partial<PageRecord>,
): PageRecord => ({
  draftUrl: null,
  seoDescription: null,
  socialImageId: null,
  publishedRevisionId: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  position: null,
  ...overrides,
});

const pageType = (
  name: string,
  overrides: Partial<PageTypeRecord> = {},
): PageTypeRecord => ({
  id: name,
  name,
  label: null,
  help: null,
  allowedBlocks: [],
  requiredBlocks: [],
  limits: {},
  jsonSchema: {},
  fields: [],
  fieldsJsonSchema: null,
  children: null,
  removedAt: null,
  ...overrides,
});

const home = page({ id: "p0", title: "Home", url: "/", pageType: "landing" });
const about = page({
  id: "p1",
  title: "About us",
  url: "/about",
  pageType: "landing",
});
const blog = page({ id: "p2", title: "Blog", url: "/blog", pageType: "blog" });
const post = page({
  id: "p3",
  title: "Launch",
  url: "/blog/launch",
  pageType: "post",
});

const pageTypes = [
  pageType("landing", { label: "Landing" }),
  pageType("blog", {
    label: "Blog",
    children: { allowed: ["post"], order: "newest" },
  }),
  pageType("post", { label: "Blog post" }),
];

const render = (
  pages: PageRecord[],
  props: Partial<Parameters<typeof PagesList>[0]> = {},
) =>
  renderToString(
    <PagesList
      user={user}
      pages={pages}
      groups={groupPages(pages, []).map((group) => ({
        group,
        tree: buildPageTree(group.pages, pageTypes),
      }))}
      pageTypes={pageTypes}
      pageStates={new Map<string, PageState>()}
      redirects={[]}
      moveCsrfToken="tok"
      {...props}
    />,
  );

const states = new Map<string, PageState>([
  ["p0", { kind: "live" }],
  ["p1", { kind: "draft", since: new Date("2026-01-12T00:00:00Z") }],
  ["p2", { kind: "live" }],
  ["p3", { kind: "never" }],
]);

const reordering = { state: null, search: "", reorder: "rest:" };

/** The page titles listed, in order. */
const titles = (html: string): string[] =>
  [...html.matchAll(/class="cms-page-link"[^>]*>([^<]*)</g)].map((m) => m[1]);

/** The filter tabs: "label count", the open one starred. */
const tabs = (html: string): string[] =>
  [
    ...html.matchAll(
      /<a href="[^"]*"( aria-current="true")?>([^<]*)<span>(\d+)<\/span>/g,
    ),
  ].map((m) => `${m[1] ? "*" : ""}${m[2]}${m[3]}`);

describe("PagesList", () => {
  test("lists the home page first and nests a page under its parent", () => {
    const html = render([post, about, blog, home]);

    expect(html.indexOf(">Home<")).toBeLessThan(html.indexOf(">About us<"));
    expect(html.indexOf(">About us<")).toBeLessThan(html.indexOf(">Blog<"));
    // The post is inside the blog's folded list, not a sibling of it.
    const blogItem = html.slice(html.indexOf('id="page-p2"'));
    expect(blogItem).toContain("1 page under Blog");
    expect(blogItem).toContain(">Launch<");
  });

  test("offers to add a page under one that takes children", () => {
    const html = render([about, blog]);

    expect(html).toContain('href="/cms/pages/new?parent=p2"');
    expect(html).not.toContain('href="/cms/pages/new?parent=p1"');
  });

  test("shows Move up and down only while a group is being reordered", () => {
    const resting = render([home, about, blog]);
    expect(resting).not.toContain("Move About us");
    expect(resting).toContain('href="/cms/pages?reorder=rest%3A#pages-rest-"');

    const html = render([home, about, blog], { view: reordering });
    expect(html).toContain('<a class="btn btn-ghost btn-sm" href="/cms/pages#');
    // A move comes back to the same view.
    expect(html).toContain('name="reorder" value="rest:"');

    expect(html).toContain('aria-label="Move About us up"');
    expect(html).toContain('aria-label="Move Blog down"');
    expect(html).not.toContain('aria-label="Move Home');
    // The first and last of the movable pages can't go further.
    expect(html).toMatch(/aria-label="Move About us up"[^>]*disabled/);
    expect(html).toMatch(/aria-label="Move Blog down"[^>]*disabled/);
  });

  test("shows no Move buttons under a parent that orders its children itself", () => {
    const second = page({
      id: "p4",
      title: "Recap",
      url: "/blog/recap",
      pageType: "post",
    });
    const html = render([blog, post, second], { view: reordering });

    expect(html).not.toContain('aria-label="Move Launch');
    // One top-level page and a branch that orders itself: nothing to reorder.
    expect(render([blog, post, second])).not.toContain("Reorder");
  });

  test("folds a long branch and leaves a short one open", () => {
    const posts = Array.from({ length: 11 }, (_, i) =>
      page({
        id: `post-${i}`,
        title: `Post ${i}`,
        url: `/blog/post-${i}`,
        pageType: "post",
      }),
    );
    const folded = render([blog, ...posts]);
    expect(folded).toContain("11 pages under Blog");
    expect(folded).not.toMatch(/<details class="cms-tree-children" open/);

    const open = render([blog, post]);
    expect(open).toMatch(/<details class="cms-tree-children" open/);
  });

  test("counts the drafts inside a branch, for when it is folded", () => {
    const html = render([blog, post], { pageStates: states });

    expect(html).toContain("1 draft inside");
  });

  test("counts the pages in each state, and lists the matches flat", () => {
    const all = [home, about, blog, post];
    expect(tabs(render(all, { pageStates: states }))).toEqual([
      "*All 4",
      "Draft changes 1",
      "Never published 1",
      "Live 2",
    ]);

    // The post is found on its own: its parent is live.
    const never = render(all, {
      pageStates: states,
      view: { state: "never", search: "", reorder: null },
    });
    expect(titles(never)).toEqual(["Launch"]);
    expect(tabs(never)).toContain("*Never published 1");
    expect(never).not.toContain("<details class");
    expect(never).not.toContain("Reorder");
  });

  test("searches titles and URLs, inside the open tab", () => {
    const search = (text: string, state: PageState["kind"] | null = null) =>
      render([home, about, blog, post], {
        pageStates: states,
        view: { state, search: text, reorder: null },
      });

    expect(titles(search("LAUNCH"))).toEqual(["Launch"]);
    expect(titles(search("/blog"))).toEqual(["Blog", "Launch"]);
    expect(titles(search("/blog", "live"))).toEqual(["Blog"]);
    expect(search("/blog", "live")).toContain(
      '<input type="hidden" name="state" value="live"',
    );
    expect(search("nowhere")).toContain("No pages match.");
  });

  test("escapes what was searched for", () => {
    const html = render([about], {
      view: { state: null, search: '"><script>x', reorder: null },
    });

    expect(html).not.toContain("<script>x");
  });

  test("says whether each page is live", () => {
    const html = render([about], {
      pageStates: new Map([["p1", { kind: "live" }]]),
    });

    expect(html).toContain("cms-slot-state-live");
  });

  // Slots belong to no page, so they live on Shared content, not here.
  test("lists no slots", () => {
    const html = render([about]);

    expect(html).not.toContain("Site-wide");
    expect(html).not.toContain('href="/cms/slots/');
  });

  test("keeps the redirects after the tree", () => {
    const html = render([about]);

    expect(html.indexOf("cms-page-groups")).toBeLessThan(
      html.indexOf("<h2>Redirects</h2>"),
    );
  });

  test("shows the empty state when there are no pages", () => {
    const html = render([]);

    expect(html).toContain("No pages yet.");
  });
});

describe("pagesView", () => {
  const view = (query: string) => pagesView(new URLSearchParams(query));

  test("reads the query, and shows everything for a state it doesn't know", () => {
    expect(view("state=draft&q=%20kent%20")).toEqual({
      state: "draft",
      search: "kent",
      reorder: null,
    });
    expect(view("state=deleted").state).toBeNull();
  });

  test("round-trips through the list's address", () => {
    expect(pagesHref({ state: "draft", search: "a&b" })).toBe(
      "/cms/pages?state=draft&q=a%26b",
    );
    expect(pagesHref({})).toBe("/cms/pages");
  });
});
