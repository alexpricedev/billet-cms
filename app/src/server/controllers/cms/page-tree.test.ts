import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { block, pageType, text } from "@alexpricedev/billet-cms/fields";
import {
  seedBlockType,
  seedPageType,
  seedSlot,
} from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { createPage, readContentVersion } from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { db } from "../../services/database";
import { createAuthenticatedSession } from "../../services/sessions";
import { createBunRequest } from "../../test-utils/bun-request";
import { dashboard } from "./dashboard";
import { pages } from "./pages";
import { slots } from "./slots";

const ORIGIN = process.env.APP_URL as string;

const hero = block("hero", { label: "Hero" }, { heading: text() }, () => null);
const landing = pageType("landing", { allowedBlocks: [hero] });
const post = pageType("post", { label: "Blog post", allowedBlocks: [hero] });
const blog = pageType("blog", {
  label: "Blog",
  allowedBlocks: [hero],
  children: { allowed: [post] },
});

describe("The Pages front door", () => {
  let sessionId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    await seedBlockType(db, hero);
    await seedPageType(db, landing);
    await seedPageType(db, post);
    await seedPageType(db, blog);
    const identity = await seedIdentity(db, "editor@example.com");
    sessionId = await createAuthenticatedSession(identity.id);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const get = (path: string) =>
    createBunRequest(`${ORIGIN}${path}`, {
      method: "GET",
      headers: { cookie: `cms_session=${sessionId}` },
    });

  const move = async (pageId: string, direction: string, reorder = "") => {
    const formData = new FormData();
    formData.append(
      "_csrf",
      await createCsrfToken(sessionId, "POST", "/cms/pages/move"),
    );
    formData.append("page", pageId);
    formData.append("direction", direction);
    formData.append("reorder", reorder);
    return await pages.move(
      createBunRequest(`${ORIGIN}/cms/pages/move`, {
        method: "POST",
        headers: { Origin: ORIGIN, cookie: `cms_session=${sessionId}` },
        body: formData,
      }),
    );
  };

  const create = async (url: string, title: string, type = "landing") => {
    const result = await createPage({ pageType: type, url, title });
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.page;
  };

  const titlesInOrder = (html: string, titles: string[]) =>
    titles
      .map((title) => ({ title, at: html.indexOf(`>${title}</a>`) }))
      .sort((a, b) => a.at - b.at)
      .map(({ title }) => title);

  test("/cms sends people to Pages", async () => {
    const res = await dashboard.index();

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/cms/pages");
  });

  test("lists slots on Shared content in config order, without removed ones", async () => {
    const footerId = await seedSlot(db, {
      name: "site.footer",
      blockName: "hero",
      label: "Footer",
      position: 1,
    });
    await seedSlot(db, {
      name: "site.header",
      blockName: "hero",
      label: "Header",
      position: 0,
    });
    const goneId = await seedSlot(db, {
      name: "site.banner",
      blockName: "hero",
      label: "Banner",
      position: 2,
    });
    await db`UPDATE cms_slots SET removed_at = now() WHERE id = ${goneId}`;

    const html = await (await slots.index(get("/cms/slots"))).text();

    expect(titlesInOrder(html, ["Footer", "Header"])).toEqual([
      "Header",
      "Footer",
    ]);
    expect(html).toContain(`href="/cms/slots/${footerId}"`);
    expect(html).toContain("Never published");
    expect(html).not.toContain("Banner");
  });

  // A slot belongs to no page, so the Pages tree no longer lists any.
  test("Pages lists no slots", async () => {
    await seedSlot(db, {
      name: "site.footer",
      blockName: "hero",
      label: "Footer",
    });

    const html = await (await pages.index(get("/cms/pages"))).text();

    expect(html).not.toContain("Site-wide");
    expect(html).not.toContain(">Footer</a>");
  });

  test("moves a page among its siblings, and the list follows", async () => {
    const about = await create("/about", "About");
    const contact = await create("/contact", "Contact");
    await create("/work", "Work");

    const res = await move(contact.id, "up");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/cms/pages#page-${contact.id}`);

    const html = await (await pages.index(get("/cms/pages"))).text();
    expect(titlesInOrder(html, ["About", "Contact", "Work"])).toEqual([
      "Contact",
      "About",
      "Work",
    ]);

    // A move made while reordering a section goes back to reordering it.
    const back = await move(contact.id, "down", "rest:");
    expect(back.headers.get("location")).toBe(
      `/cms/pages?reorder=rest%3A#page-${contact.id}`,
    );
    await move(contact.id, "up");

    // Already first: nothing changes.
    await move(contact.id, "up");
    const again = await (await pages.index(get("/cms/pages"))).text();
    expect(titlesInOrder(again, ["About", "Contact", "Work"])[0]).toBe(
      "Contact",
    );
    expect(about.id).toBeTruthy();
  });

  test("a move of a published page tells the site", async () => {
    const about = await create("/about", "About");
    const contact = await create("/contact", "Contact");
    await db`
      INSERT INTO cms_revisions (id, target_type, target_id, content)
      VALUES (gen_random_uuid(), 'page', ${contact.id}, '{"blocks":[]}'::jsonb)
    `;
    await db`
      UPDATE cms_pages SET published_revision_id = (
        SELECT id FROM cms_revisions WHERE target_id = ${contact.id}
      ) WHERE id = ${contact.id}
    `;
    const before = await readContentVersion(db);

    await move(contact.id, "up");

    expect(await readContentVersion(db)).toBe(before + 1);
    expect(about.id).toBeTruthy();
  });

  test("refuses a bad move without changing anything", async () => {
    await create("/about", "About");
    const res = await move("not-a-uuid", "sideways");

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/cms/pages");
  });

  test("Add page here starts the URL under the parent and offers only its types", async () => {
    const parent = await create("/blog", "Blog", "blog");

    const html = await (
      await pages.newPage(get(`/cms/pages/new?parent=${parent.id}`))
    ).text();

    expect(html).toContain("New page under Blog");
    expect(html).toContain('value="/blog/"');
    expect(html).toContain(">Blog post</option>");
    expect(html).not.toContain('value="landing"');
  });

  test("refuses a page type the parent doesn't take", async () => {
    await create("/blog", "Blog", "blog");

    const refused = await createPage({
      pageType: "landing",
      url: "/blog/about",
      title: "About",
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.issues).toEqual([
        {
          path: "url",
          message: "Only Blog post pages can go under Blog (/blog).",
        },
      ]);
    }

    const allowed = await createPage({
      pageType: "post",
      url: "/blog/launch",
      title: "Launch",
    });
    expect(allowed.ok).toBe(true);
  });
});
