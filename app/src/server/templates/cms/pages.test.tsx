import { describe, expect, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import {
  buildPageTree,
  groupPages,
  type PageRecord,
  type PageState,
  type PageTypeRecord,
  type SlotRecord,
} from "../../services/content";
import type { User } from "../../services/users";
import { PagesList } from "./pages";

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
      slotGroups={[]}
      slotStates={new Map()}
      redirects={[]}
      moveCsrfToken="tok"
      {...props}
    />,
  );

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

  test("names each page's type by its label", () => {
    const html = render([post, blog]);

    expect(html).toContain('<span class="cms-page-type">Blog post</span>');
  });

  test("offers Add page here on a page that takes children", () => {
    const html = render([about, blog]);

    expect(html).toContain('href="/cms/pages/new?parent=p2"');
    expect(html).not.toContain('href="/cms/pages/new?parent=p1"');
  });

  test("shows Move up and down in a manual order, never on the home page", () => {
    const html = render([home, about, blog]);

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
    const html = render([blog, post, second]);

    expect(html).not.toContain('aria-label="Move Launch');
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

  test("says whether each page is live", () => {
    const html = render([about], {
      pageStates: new Map([["p1", { kind: "live" }]]),
    });

    expect(html).toContain("cms-slot-state-live");
  });

  test("lists slots under Site-wide, in the order given", () => {
    const slot = (id: string, name: string, label: string): SlotRecord =>
      ({ id, name, label, page: "site" }) as unknown as SlotRecord;
    const html = render([about], {
      slotGroups: [
        {
          page: "site",
          slots: [
            slot("s2", "site.header", "Header"),
            slot("s1", "site.footer", "Footer"),
          ],
        },
      ],
    });

    expect(html).toContain('id="site-wide"');
    expect(html.indexOf(">Header<")).toBeLessThan(html.indexOf(">Footer<"));
  });

  test("keeps the redirects and page types sections after the tree", () => {
    const html = render([about]);

    expect(html.indexOf("cms-page-groups")).toBeLessThan(
      html.indexOf("<h2>Redirects</h2>"),
    );
    expect(html).toContain("<h2>Page types</h2>");
  });

  test("shows the empty state when there are no pages", () => {
    const html = render([]);

    expect(html).toContain("No pages yet.");
  });
});
