import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { MenuItem } from "@alexpricedev/billet-cms/fields";
import { createContentReader, getMenu } from "@alexpricedev/billet-cms/server";
import type { SQL } from "bun";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";
import { jsonbValue } from "../../utils/sql";

/**
 * The site's menu reader against real tables: the menu row, its published
 * revision and the pages its links name, written the way the CMS writes them.
 * Nothing here goes through the CMS's services, so the database module is not
 * mocked; the reader takes the pool directly, as a site's does.
 */
const connection = testDatabase();

afterAll(async () => {
  await connection.end();
});

const seedPage = async (
  url: string,
  title: string,
  published = true,
): Promise<string> => {
  const [revision] = (await connection`
    INSERT INTO cms_revisions (target_type, target_id, content)
    VALUES ('page', gen_random_uuid(), ${jsonbValue({ blocks: [] })}::jsonb)
    RETURNING id
  `) as { id: string }[];
  const [page] = (await connection`
    INSERT INTO cms_pages (page_type, url, title, published_revision_id)
    VALUES ('landing', ${url}, ${title}, ${published ? revision.id : null})
    RETURNING id
  `) as { id: string }[];
  return page.id;
};

const seedMenu = async (
  name: string,
  items: MenuItem[] | unknown,
  options: { published?: boolean; removed?: boolean } = {},
): Promise<void> => {
  const [menu] = (await connection`
    INSERT INTO cms_menus (name, depth, removed_at)
    VALUES (${name}, 3, ${options.removed ? new Date() : null})
    RETURNING id
  `) as { id: string }[];
  const [revision] = (await connection`
    INSERT INTO cms_revisions (target_type, target_id, content)
    VALUES ('menu', ${menu.id}, ${jsonbValue({ items } as object)}::jsonb)
    RETURNING id
  `) as { id: string }[];
  if (options.published !== false) {
    await connection`
      UPDATE cms_menus SET published_revision_id = ${revision.id}
      WHERE id = ${menu.id}
    `;
  }
};

const bumpContentVersion = async (): Promise<void> => {
  await connection`
    UPDATE cms_meta SET content_version = content_version + 1 WHERE id = 1
  `;
};

/**
 * A reader on a pool that counts its queries, with a clock the test moves, so
 * a case can say exactly when the reader went back to the database.
 */
const countingReader = () => {
  const state = { queries: 0, now: 0 };
  const sql = {
    unsafe: (...args: Parameters<SQL["unsafe"]>) => {
      state.queries += 1;
      return connection.unsafe(...args);
    },
  } as unknown as SQL;
  const skipped: string[] = [];
  const reader = createContentReader({
    sql,
    now: () => state.now,
    onSkip: (message) => skipped.push(message),
  });
  return { reader, state, skipped };
};

const pageLink = (pageId: string, label?: string): MenuItem => ({
  ...(label !== undefined ? { label } : {}),
  link: { type: "page", pageId },
});

describe("getMenu", () => {
  beforeEach(async () => {
    await cleanupTestData(connection);
  });

  test("hands back an item's description, and null where it has none", async () => {
    const about = await seedPage("/about", "About us");
    await seedMenu("header", [
      {
        label: "Studio",
        description: "The people",
        children: [
          { ...pageLink(about), description: "Who we are" },
          pageLink(about, "Team"),
        ],
      },
    ]);

    const { reader } = countingReader();
    const [studio] = await reader.getMenu("header");
    expect(studio.description).toBe("The people");
    expect(studio.children.map((entry) => entry.description)).toEqual([
      "Who we are",
      null,
    ]);
  });

  test("resolves page links to their URL and title, and keeps URL links", async () => {
    const about = await seedPage("/about", "About us");
    const work = await seedPage("/work", "Our work");
    await seedMenu("header", [
      pageLink(about),
      pageLink(work, "Work"),
      {
        label: "Elsewhere",
        link: { type: "url", url: "https://example.com/", newTab: true },
      },
    ]);

    const { reader } = countingReader();
    expect(await reader.getMenu("header")).toEqual([
      {
        href: "/about",
        label: "About us",
        description: null,
        newTab: false,
        children: [],
      },
      {
        href: "/work",
        label: "Work",
        description: null,
        newTab: false,
        children: [],
      },
      {
        href: "https://example.com/",
        label: "Elsewhere",
        description: null,
        newTab: true,
        children: [],
      },
    ]);
  });

  test("keeps a heading over its children and skips one with none left", async () => {
    const about = await seedPage("/about", "About us");
    const draft = await seedPage("/draft", "Draft", false);
    await seedMenu("footer", [
      { label: "Studio", children: [pageLink(about)] },
      { label: "Coming soon", children: [pageLink(draft)] },
      { label: "Empty" },
    ]);

    const { reader } = countingReader();
    expect(await reader.getMenu("footer")).toEqual([
      {
        href: null,
        label: "Studio",
        description: null,
        newTab: false,
        children: [
          {
            href: "/about",
            label: "About us",
            description: null,
            newTab: false,
            children: [],
          },
        ],
      },
    ]);
  });

  test("drops a link to an unpublished page with its children", async () => {
    const about = await seedPage("/about", "About us");
    const draft = await seedPage("/draft", "Draft", false);
    await seedMenu("header", [
      { ...pageLink(draft, "Services"), children: [pageLink(about)] },
      pageLink(about, "Studio"),
    ]);

    const { reader } = countingReader();
    expect(await reader.getMenu("header")).toEqual([
      {
        href: "/about",
        label: "Studio",
        description: null,
        newTab: false,
        children: [],
      },
    ]);
  });

  test("drops a link to a deleted page", async () => {
    const about = await seedPage("/about", "About us");
    const gone = await seedPage("/gone", "Gone");
    await seedMenu("header", [pageLink(gone), pageLink(about)]);
    await connection`DELETE FROM cms_pages WHERE id = ${gone}`;

    const { reader } = countingReader();
    expect((await reader.getMenu("header")).map((entry) => entry.href)).toEqual(
      ["/about"],
    );
  });

  test("follows a page's new URL and title once the content version moves", async () => {
    const about = await seedPage("/about", "About us");
    await seedMenu("header", [pageLink(about)]);
    const { reader, state } = countingReader();

    expect(await reader.getMenu("header")).toEqual([
      {
        href: "/about",
        label: "About us",
        description: null,
        newTab: false,
        children: [],
      },
    ]);

    // What a rename does: the page row changes and the version moves.
    await connection`
      UPDATE cms_pages SET url = '/studio', title = 'The studio'
      WHERE id = ${about}
    `;
    await bumpContentVersion();
    state.now += 1000;

    expect(await reader.getMenu("header")).toEqual([
      {
        href: "/studio",
        label: "The studio",
        description: null,
        newTab: false,
        children: [],
      },
    ]);
  });

  test("a cached menu costs no queries until the content version moves", async () => {
    const about = await seedPage("/about", "About us");
    await seedMenu("header", [pageLink(about)]);
    const { reader, state } = countingReader();

    await reader.getMenu("header");
    const cold = state.queries;
    // The version, the menu with its revision, and the linked pages.
    expect(cold).toBe(3);

    await reader.getMenu("header");
    state.now += 1000;
    await reader.getMenu("header");
    // Past the poll interval only the version is re-read; it has not moved.
    expect(state.queries).toBe(cold + 1);

    await bumpContentVersion();
    state.now += 1000;
    await reader.getMenu("header");
    expect(state.queries).toBe(cold + 1 + 3);
  });

  test("an unknown, unpublished or removed menu reads as empty", async () => {
    const about = await seedPage("/about", "About us");
    await seedMenu("draft", [pageLink(about)], { published: false });
    await seedMenu("old", [pageLink(about)], { removed: true });

    const { reader, skipped } = countingReader();
    expect(await reader.getMenu("nope")).toEqual([]);
    expect(await reader.getMenu("draft")).toEqual([]);
    expect(await reader.getMenu("old")).toEqual([]);
    expect(skipped).toEqual([
      `menu "old" is no longer declared in the site's config`,
    ]);
  });

  test("logs and reads as empty when the stored content no longer validates", async () => {
    await seedMenu("header", [{ link: { type: "url", url: "/x" } }]);

    const { reader, skipped } = countingReader();
    expect(await reader.getMenu("header")).toEqual([]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toContain('menu "header" content no longer validates');
  });

  test("the top-level getMenu reads through the process-wide reader", async () => {
    const about = await seedPage("/about", "About us");
    await seedMenu("header", [pageLink(about)]);

    expect(await getMenu(connection, "header")).toEqual([
      {
        href: "/about",
        label: "About us",
        description: null,
        newTab: false,
        children: [],
      },
    ]);
  });
});
