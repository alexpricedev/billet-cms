import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { MenuItem } from "@alexpricedev/billet-cms/fields";
import { seedMenu } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import {
  getLatestRevision,
  getMenuById,
  publishMenu,
  saveMenuDraft,
} from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { db } from "../../services/database";
import { createAuthenticatedSession } from "../../services/sessions";
import { createBunRequest } from "../../test-utils/bun-request";
import { menuForm, menuHistory, menuPublish, menus } from "./menus";

const ORIGIN = process.env.APP_URL as string;

const seedPage = async (url: string, title: string): Promise<string> => {
  const rows = (await db`
    INSERT INTO cms_pages (page_type, url, title)
    VALUES ('landing', ${url}, ${title})
    RETURNING id
  `) as { id: string }[];
  return rows[0].id;
};

/** The value of an input the form rendered, by field name. */
const inputValue = (html: string, name: string): string | undefined =>
  html.match(
    new RegExp(`name="${name.replace(/\./g, "\\.")}"[^>]*value="([^"]*)"`),
  )?.[1] ??
  html.match(
    new RegExp(`value="([^"]*)"[^>]*name="${name.replace(/\./g, "\\.")}"`),
  )?.[1];

/** Every row's level and words, in the order the editor shows them. */
/** The ids of the rows that render open. */
const openRows = (html: string): string[] =>
  [...html.matchAll(/id="(menu-item-\d+)"><details[^>]*? open/g)].map(
    (match) => match[1],
  );

const outline = (html: string): string[] =>
  [...html.matchAll(/name="rows\.(\d+)\.level" value="(\d)"/g)].map(
    ([, index, level]) =>
      `${level}:${inputValue(html, `rows.${index}.label`) ?? ""}`,
  );

describe("menu controllers", () => {
  let menuId: string;
  let editorId: string;
  let sessionId: string;
  let aboutId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    menuId = await seedMenu(db, {
      name: "header",
      label: "Header",
      depth: 2,
      max: 6,
    });
    editorId = (await seedIdentity(db, "editor@example.com")).id;
    sessionId = await createAuthenticatedSession(editorId);
    aboutId = await seedPage("/about", "About us");
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const draft = async (items: MenuItem[]) => {
    const result = await saveMenuDraft({
      menuId,
      content: { items },
      baseRevisionId: (await getLatestRevision("menu", menuId))?.id ?? null,
      actorId: editorId,
    });
    if (!result.ok) throw new Error(`draft failed: ${JSON.stringify(result)}`);
    return result.revision;
  };

  const get = (path: string, id?: string) =>
    createBunRequest(
      `${ORIGIN}${path}`,
      { method: "GET", headers: { cookie: `cms_session=${sessionId}` } },
      id ? { id } : {},
    );

  const post = async (
    path: string,
    fields: [string, string][],
    id = menuId,
  ) => {
    const formData = new FormData();
    formData.append("_csrf", await createCsrfToken(sessionId, "POST", path));
    for (const [key, value] of fields) formData.append(key, value);
    return createBunRequest(
      `${ORIGIN}${path}`,
      {
        method: "POST",
        headers: { Origin: ORIGIN, cookie: `cms_session=${sessionId}` },
        body: formData,
      },
      { id },
    );
  };

  /** The fields a row posts, the way the editor renders them. */
  const rowFields = (
    index: number,
    row: {
      level: number;
      kind: "page" | "url" | "label";
      page?: string;
      url?: string;
      label?: string;
    },
  ): [string, string][] => [
    [`rows.${index}.level`, String(row.level)],
    [`rows.${index}.kind`, row.kind],
    [`rows.${index}.page`, row.page ?? ""],
    [`rows.${index}.url`, row.url ?? ""],
    [`rows.${index}.label`, row.label ?? ""],
  ];

  describe("the Menus list", () => {
    test("lists the declared menus in the site's order, with their state", async () => {
      await seedMenu(db, { name: "footer", label: "Footer", position: -1 });
      await seedMenu(db, { name: "legacy", label: "Legacy", removed: true });
      await draft([{ label: "Home", link: { type: "url", url: "/" } }]);
      await publishMenu({ menuId });

      const html = await (await menus.index(get("/cms/menus"))).text();

      expect(html.indexOf(">Footer<")).toBeLessThan(html.indexOf(">Header<"));
      expect(html).toContain(`href="/cms/menus/${menuId}"`);
      expect(html).toContain("<code>header</code>");
      expect(html).toContain("cms-slot-state-live");
      expect(html).toContain("Never published");
      // A menu the site stopped declaring is not offered for editing.
      expect(html).not.toContain("Legacy");
    });
  });

  describe("the editor", () => {
    test("renders one row per item with its level, and no Preview", async () => {
      await draft([
        {
          label: "Studio",
          children: [{ link: { type: "page", pageId: aboutId } }],
        },
        { label: "Blog", link: { type: "url", url: "/blog", newTab: true } },
      ]);

      const html = await (
        await menuForm.index(get(`/cms/menus/${menuId}`, menuId))
      ).text();

      expect(outline(html)).toEqual(["1:Studio", "2:", "1:Blog"]);
      expect(html).toContain(
        '<a href="/cms/menus">Menus</a> / <span>Header</span>',
      );
      expect(html).toContain("Items can sit up to 2 levels deep.");
      expect(html).toContain("of 6 items");
      // The page link with no words shows its page's title as the placeholder.
      expect(html).toContain('placeholder="About us"');
      expect(html).toMatch(/name="rows\.0\.kind" value="label" checked/);
      expect(html).toMatch(/name="rows\.2\.new_tab" value="1" checked/);
      expect(html).not.toContain("Preview");
      expect(html).toContain(`href="/cms/menus/${menuId}/history"`);
    });

    test("a removed menu shows the no-longer-declared page and takes no save", async () => {
      const goneId = await seedMenu(db, { name: "old", removed: true });

      const page = await (
        await menuForm.index(get(`/cms/menus/${goneId}`, goneId))
      ).text();
      expect(page).toContain("is no longer declared in the site");
      expect(page).not.toContain("cms-menu-form");

      const saved = await menuForm.create(
        await post(
          `/cms/menus/${goneId}`,
          rowFields(0, { level: 1, kind: "label", label: "X" }),
          goneId,
        ),
      );
      expect(await saved.text()).toContain("is no longer declared in the site");
      expect(await getLatestRevision("menu", goneId)).toBeNull();
    });

    test("a row action re-renders the rows rearranged, without saving", async () => {
      const res = await menuForm.create(
        await post(`/cms/menus/${menuId}`, [
          ["base_revision", ""],
          ...rowFields(0, { level: 1, kind: "label", label: "Studio" }),
          ...rowFields(1, {
            level: 1,
            kind: "url",
            url: "/blog",
            label: "Blog",
          }),
          ["row_action", "indent:1"],
        ]),
      );

      expect(res.status).toBe(200);
      const html = await res.text();
      expect(outline(html)).toEqual(["1:Studio", "2:Blog"]);
      expect(inputValue(html, "rows.1.url")).toBe("/blog");
      // The moved row opens, and its buttons post back to it.
      expect(openRows(html)).toEqual(["menu-item-2"]);
      expect(html).toContain(`formaction="/cms/menus/${menuId}#menu-item-2"`);
      // Publish would send the saved menu, not these rows, so it is off.
      expect(html).toContain("Unsaved changes");
      expect(html).toMatch(/<button[^>]*cms-publish-button[^>]*disabled/);
      expect(await getLatestRevision("menu", menuId)).toBeNull();

      const added = await (
        await menuForm.create(
          await post(`/cms/menus/${menuId}`, [
            ...rowFields(0, { level: 1, kind: "label", label: "Studio" }),
            ["row_action", "append"],
          ]),
        )
      ).text();
      expect(outline(added)).toEqual(["1:Studio", "1:"]);
      expect(openRows(added)).toEqual(["menu-item-2"]);
    });

    test("saves the rows as a tree and redirects", async () => {
      const res = await menuForm.create(
        await post(`/cms/menus/${menuId}`, [
          ["base_revision", ""],
          ...rowFields(0, { level: 1, kind: "label", label: "Studio" }),
          ...rowFields(1, { level: 2, kind: "page", page: aboutId }),
          ["rows.1.new_tab", "1"],
        ]),
      );

      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(`/cms/menus/${menuId}?saved=1`);
      expect((await getLatestRevision("menu", menuId))?.content).toEqual({
        items: [
          {
            label: "Studio",
            children: [
              { link: { type: "page", pageId: aboutId, newTab: true } },
            ],
          },
        ],
      });
    });

    test("an invalid save shows the schema's message on the row it belongs to", async () => {
      const res = await menuForm.create(
        await post(`/cms/menus/${menuId}`, [
          ["base_revision", ""],
          ...rowFields(0, { level: 1, kind: "page", page: aboutId }),
          ...rowFields(1, { level: 1, kind: "url", url: "/blog" }),
        ]),
      );

      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("Couldn't save draft.");
      expect(html).toContain('href="#menu-item-2"');
      expect(html).toMatch(
        /id="menu-2-label-error"><li>A link to a URL needs a label<\/li>/,
      );
      expect(html).toMatch(/id="menu-2-label"[^>]*aria-invalid="true"/);
      // What the editor typed is still there to fix.
      expect(inputValue(html, "rows.1.url")).toBe("/blog");
      expect(await getLatestRevision("menu", menuId)).toBeNull();
    });

    test("a row more than a level below the one above is refused at that row", async () => {
      const html = await (
        await menuForm.create(
          await post(`/cms/menus/${menuId}`, [
            ...rowFields(0, { level: 2, kind: "label", label: "Orphan" }),
          ]),
        )
      ).text();

      expect(html).toContain(
        "The first item can't sit under another: move it out to the top level.",
      );
      expect(await getLatestRevision("menu", menuId)).toBeNull();
    });

    test("a stale base revision shows the conflict and points the form at theirs", async () => {
      const first = await draft([{ label: "A" }]);
      const theirs = await draft([{ label: "B" }]);

      const html = await (
        await menuForm.create(
          await post(`/cms/menus/${menuId}`, [
            ["base_revision", first.id],
            ...rowFields(0, { level: 1, kind: "label", label: "Mine" }),
          ]),
        )
      ).text();

      expect(html).toContain("Someone saved a newer version");
      expect(html).toContain("Overwrite and save");
      expect(inputValue(html, "base_revision")).toBe(theirs.id);
    });
  });

  describe("publish, history and restore", () => {
    test("publishes the draft the editor saw", async () => {
      const revision = await draft([{ label: "Live" }]);

      const res = await menuPublish.publish(
        await post(`/cms/menus/${menuId}/publish`, [["revision", revision.id]]),
      );

      expect(res.headers.get("location")).toBe(
        `/cms/menus/${menuId}?published=1`,
      );
      expect((await getMenuById(menuId))?.publishedRevisionId).toBe(
        revision.id,
      );
    });

    test("refuses to publish a draft someone has saved over", async () => {
      const seen = await draft([{ label: "Seen" }]);
      await draft([{ label: "Newer" }]);

      const res = await menuPublish.publish(
        await post(`/cms/menus/${menuId}/publish`, [["revision", seen.id]]),
      );

      expect(res.headers.get("location")).toBe(
        `/cms/menus/${menuId}?publish=stale`,
      );
      expect((await getMenuById(menuId))?.publishedRevisionId).toBeNull();
    });

    test("restores an old revision from the history as a new draft", async () => {
      const old = await draft([{ label: "Old" }]);
      await draft([{ label: "New" }]);

      const history = await (
        await menuHistory.index(get(`/cms/menus/${menuId}/history`, menuId))
      ).text();
      expect(history).toContain(`action="/cms/menus/${menuId}/restore"`);
      expect(history).toContain("Old");

      const res = await menuPublish.restore(
        await post(`/cms/menus/${menuId}/restore`, [["revision", old.id]]),
      );

      expect(res.headers.get("location")).toBe(
        `/cms/menus/${menuId}?restored=1`,
      );
      expect((await getLatestRevision("menu", menuId))?.content).toEqual({
        items: [{ label: "Old" }],
      });
    });
  });
});
