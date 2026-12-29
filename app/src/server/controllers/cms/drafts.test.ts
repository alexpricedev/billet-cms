import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  block,
  collection,
  pageType,
  text,
} from "@alexpricedev/billet-cms/fields";
import {
  seedBlockType,
  seedCollection,
  seedMenu,
  seedPageType,
  seedSection,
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

import {
  type CollectionRecord,
  countPendingDrafts,
  createPage,
  createRevision,
  getCollectionByName,
  getLatestRevision,
  getMenuById,
  getPageById,
  getSlotById,
  listPendingDrafts,
  publishPage,
  publishRecord,
  publishSlot,
  type RevisionTargetType,
  saveMenuDraft,
  savePage as savePageDraft,
  saveRecordDraft,
  saveSlotDraft,
  savingThrough,
  unpublishRecord,
} from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { db } from "../../services/database";
import { createAuthenticatedSession } from "../../services/sessions";
import { createBunRequest } from "../../test-utils/bun-request";
import { drafts } from "./drafts";

const ORIGIN = process.env.APP_URL as string;

const hero = block(
  "hero",
  { label: "Hero" },
  { heading: text({ max: 60, label: "Heading" }) },
);
const landing = pageType("landing", {
  label: "Landing",
  allowedBlocks: [hero],
});
const faqs = collection("faqs", {
  label: "FAQs",
  title: "question",
  fields: {
    question: text({ max: 120, label: "Question" }),
    answer: text({ max: 400, label: "Answer" }),
  },
});

const must = <T extends { ok: boolean }>(
  result: T,
): Extract<T, { ok: true }> => {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
};

describe("the Drafts page", () => {
  let editorId: string;
  let sessionId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    await seedBlockType(db, hero);
    await seedPageType(db, landing);
    editorId = (await seedIdentity(db, "leo@example.com")).id;
    sessionId = await createAuthenticatedSession(editorId);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  /** Save a page's draft over whatever is newest. */
  const savePage = async (
    pageId: string,
    changes: { title?: string; url?: string; seoDescription?: string } = {},
    heading = "Welcome",
  ) => {
    const page = await getPageById(pageId);
    if (!page) throw new Error("no page");
    return must(
      await savePageDraft({
        pageId,
        settings: {
          pageType: "landing",
          title: page.title,
          url: page.url,
          ...changes,
        },
        content: { blocks: [{ type: "hero", heading }] },
        baseRevisionId: (await getLatestRevision("page", pageId))?.id ?? null,
        actorId: editorId,
      }),
    );
  };

  const addPage = async (url: string, title: string, live = true) => {
    const { page } = must(
      await createPage({ pageType: "landing", url, title }),
    );
    await savePage(page.id);
    if (live) must(await publishPage({ pageId: page.id }));
    return page.id;
  };

  const ref = async (kind: RevisionTargetType, id: string) =>
    `${kind}:${id}:${(await getLatestRevision(kind, id))?.id}`;

  const get = async (query = "") =>
    drafts.index(
      createBunRequest(`${ORIGIN}/cms/drafts${query}`, {
        method: "GET",
        headers: { cookie: `cms_session=${sessionId}` },
      }),
    );

  const post = async (
    action: "confirm" | "publish" | "discard" | "preview",
    refs: string[],
    fields: Record<string, string> = {},
  ) => {
    const path = `/cms/drafts/${action}`;
    const formData = new FormData();
    formData.append("_csrf", await createCsrfToken(sessionId, "POST", path));
    for (const value of refs) formData.append("draft", value);
    for (const [key, value] of Object.entries(fields))
      formData.append(key, value);
    return drafts[action](
      createBunRequest(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { Origin: ORIGIN, cookie: `cms_session=${sessionId}` },
        body: formData,
      }),
    );
  };

  const rowTitles = (html: string) =>
    [...html.matchAll(/class="drafts-title">([^<]+)</g)].map((m) => m[1]);
  const headings = (html: string) =>
    [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);

  test("sends a signed-out visitor to sign in, whatever they ask for", async () => {
    for (const handler of Object.values(drafts)) {
      const response = await handler(
        createBunRequest(`${ORIGIN}/cms/drafts`, { method: "POST" }),
      );
      expect(response.status).toBe(303);
      expect(response.headers.get("Location")).toBe("/sign-in");
    }
  });

  test("says so when nothing is waiting", async () => {
    await addPage("/about", "About");
    const html = await (await get()).text();
    expect(html).toContain("No drafts. Everything saved in the CMS is live.");
    expect(await countPendingDrafts()).toBe(0);
  });

  test("groups nested pages under their section or top-level page", async () => {
    await seedSection(db, {
      name: "journal",
      label: "Journal",
      paths: ["/journal/**"],
      position: 0,
    });
    await addPage("/banks", "Habitat banks");
    const yorkshire = await addPage("/banks/yorkshire", "Yorkshire");
    await addPage("/banks/yorkshire/grassland", "Grassland", false);
    const about = await addPage("/about", "About");
    const entry = await addPage("/journal/one", "Entry one");
    await savePage(yorkshire, {
      title: "Banks in Yorkshire",
      seoDescription: "Buy units.",
    });
    await savePage(about, {}, "Changed");
    await savePage(entry, {}, "Changed");

    const html = await (await get()).text();

    expect(headings(html)).toEqual([
      "Journal",
      "Habitat banks",
      "Top-level pages",
    ]);
    expect(rowTitles(html)).toEqual([
      "Entry one",
      "Banks in Yorkshire",
      "Grassland",
      "About",
    ]);
    expect(html).toContain("Changed: title, SEO description");
    expect(html).toContain("1 block changed (Hero).");
    expect(html).toContain("Never published");
    // The sidebar's number.
    expect(html).toContain('<span class="nav-count">4</span>');
  });

  test("says whether a person or a connected app saved each draft last", async () => {
    const byApp = await addPage("/app", "Saved by an app", false);
    await savingThrough("Claude Code (northwind)", () => savePage(byApp));
    const byPerson = await addPage("/person", "Saved by a person", false);
    await savingThrough("Claude", () => savePage(byPerson));
    await savePage(byPerson);
    const gone = await addPage("/gone", "Saved by nobody", false);
    await db`
      UPDATE cms_revisions SET created_by = NULL WHERE target_id = ${gone}
    `;

    const saved = new Map(
      (await listPendingDrafts()).map((draft) => [draft.id, draft.saved]),
    );
    expect(saved.get(byApp)).toMatchObject({
      email: "leo@example.com",
      connector: "Claude Code (northwind)",
    });
    expect(saved.get(byPerson)).toMatchObject({
      email: "leo@example.com",
      connector: null,
    });

    const html = await (await get()).text();
    const row = (id: string) =>
      html.split(`id="draft-${id}"`)[1].split("</li>")[0];
    expect(row(byApp)).toContain("saved-mark-ai");
    expect(row(byApp)).toContain(">Claude Code (northwind)</span>");
    expect(row(byApp)).toContain("AI · ");
    expect(row(byApp)).toContain("connected by leo@example.com");
    expect(row(byPerson)).toContain(">Leo</span>");
    expect(row(byPerson)).not.toContain("saved-mark-ai");
    expect(row(byPerson)).not.toContain("AI · ");
    expect(row(gone)).toContain(">Unknown</span>");

    const confirm = await post("confirm", [await ref("page", byApp)]);
    expect(await confirm.text()).toContain(">Claude Code (northwind)</span>");
  });

  test("lists a page whose only change is its address, and publishes the move", async () => {
    const id = await addPage("/old", "Moved");
    await savePage(id);
    must(await publishPage({ pageId: id }));
    await db`UPDATE cms_pages SET draft_url = '/new' WHERE id = ${id}`;

    const [draft] = await listPendingDrafts();
    expect(draft).toMatchObject({ address: "/new", movesFrom: "/old" });
    expect(draft.changes.map((change) => change.label)).toEqual(["URL"]);

    const response = await post("publish", [await ref("page", id)]);
    expect(response.headers.get("Location")).toBe("/cms/drafts?published=1");
    expect((await getPageById(id))?.url).toBe("/new");
    expect(await countPendingDrafts()).toBe(0);
  });

  test("lists shared content, menus and records, and leaves out what the site removed", async () => {
    const slotId = await seedSlot(db, {
      name: "footer.cta",
      blockName: "hero",
      label: "Footer call to action",
    });
    const saveSlot = async (heading: string) =>
      must(
        await saveSlotDraft({
          slotId,
          content: { heading },
          baseRevisionId: (await getLatestRevision("slot", slotId))?.id ?? null,
          actorId: editorId,
        }),
      );
    await saveSlot("One");
    must(await publishSlot({ slotId }));
    await saveSlot("Two");

    const menuId = await seedMenu(db, { name: "header", label: "Header" });
    must(
      await saveMenuDraft({
        menuId,
        content: {
          items: [{ label: "Home", link: { type: "url", url: "/" } }],
        },
        baseRevisionId: null,
        actorId: editorId,
      }),
    );
    const legacy = await seedMenu(db, { name: "legacy", removed: true });
    await createRevision({
      targetType: "menu",
      targetId: legacy,
      content: { items: [] },
      createdBy: editorId,
    });

    await seedCollection(db, faqs);
    const faqCollection = (await getCollectionByName(
      "faqs",
    )) as CollectionRecord;
    const record = must(
      await saveRecordDraft({
        collection: faqCollection,
        recordId: null,
        content: { question: "How long?", answer: "A week." },
        baseRevisionId: null,
        actorId: editorId,
      }),
    );
    must(
      await publishRecord({
        collection: faqCollection,
        recordId: record.recordId,
      }),
    );
    await unpublishRecord(faqCollection, record.recordId);

    const html = await (await get()).text();
    expect(headings(html)).toEqual([
      "Shared content",
      "Menus",
      "Collections: FAQs",
    ]);
    expect(html).toContain("Heading changed.");
    expect(html).toContain("1 link added: Home.");
    // It was live once, so it must not be called never published.
    expect(html).toContain("Not published");

    const all = [
      await ref("slot", slotId),
      await ref("menu", menuId),
      await ref("record", record.recordId),
    ];
    const response = await post("publish", all);
    expect(response.headers.get("Location")).toBe("/cms/drafts?published=3");
    expect((await getSlotById(slotId))?.publishedRevisionId).toBe(
      all[0].split(":")[2],
    );
    expect((await getMenuById(menuId))?.publishedRevisionId).toBe(
      all[1].split(":")[2],
    );
    expect(await countPendingDrafts()).toBe(0);
  });

  test("leaves out a page whose type the site removed, unless its draft picks another", async () => {
    await seedPageType(
      db,
      pageType("event", { label: "Event", allowedBlocks: [hero] }),
    );
    const gone = await addPage("/gone", "Gone");
    const switched = await addPage("/switched", "Switched");
    await savePage(gone, {}, "Changed");
    await savePage(switched, {}, "Changed");
    await db`UPDATE cms_pages SET page_type = 'event' WHERE id IN (${gone}, ${switched})`;
    await db`
      UPDATE cms_revisions SET content = content #- '{settings}'
      WHERE target_id = ${gone}
    `;
    await db`UPDATE cms_page_types SET removed_at = NOW() WHERE name = 'event'`;

    expect(rowTitles(await (await get()).text())).toEqual(["Switched"]);
    expect(await countPendingDrafts()).toBe(1);
  });

  test("filters by kind and searches titles and addresses", async () => {
    await addPage("/kent", "Banks in Kent", false);
    await addPage("/surrey", "Banks in Surrey", false);
    const menuId = await seedMenu(db, { name: "header", label: "Header" });
    must(
      await saveMenuDraft({
        menuId,
        content: { items: [] },
        baseRevisionId: null,
        actorId: editorId,
      }),
    );

    expect(rowTitles(await (await get("?show=menus")).text())).toEqual([
      "Header",
    ]);
    expect(rowTitles(await (await get("?q=KENT")).text())).toEqual([
      "Banks in Kent",
    ]);
    const none = await (await get("?show=menus&q=kent")).text();
    expect(none).toContain("No drafts match.");
    expect(none).toContain('href="/cms/drafts?q=kent"');
  });

  test("asks before publishing several, and writes nothing until told to", async () => {
    const one = await addPage("/one", "One", false);
    const two = await addPage("/two", "Two", false);
    const refs = [await ref("page", one), await ref("page", two)];

    const html = await (await post("confirm", refs, { show: "pages" })).text();
    expect(html).toContain("Publish 2 drafts?");
    expect(rowTitles(html)).toEqual(["One", "Two"]);
    expect(html).toContain('name="show" value="pages"');
    expect(html).toContain('href="/cms/drafts?show=pages"');
    expect(await countPendingDrafts()).toBe(2);

    const response = await post("publish", refs, { show: "pages" });
    expect(response.headers.get("Location")).toBe(
      "/cms/drafts?published=2&show=pages",
    );
    const done = await (await get("?published=2&show=pages")).text();
    expect(done).toContain("2 drafts published.");
  });

  test("asks for a tick when none was made", async () => {
    await addPage("/one", "One", false);
    const html = await (await post("confirm", [])).text();
    expect(html).toContain("Tick a draft first, then publish.");
  });

  test("publishes what it can and puts each refusal on its draft", async () => {
    const good = await addPage("/good", "Good");
    await savePage(good, { title: "Better" });
    const bad = await addPage("/bad", "Bad");
    // A deploy tightened the block since this draft was saved.
    await createRevision({
      targetType: "page",
      targetId: bad,
      content: { blocks: [{ type: "hero", heading: "x".repeat(80) }] },
      createdBy: editorId,
    });
    const stale = await addPage("/stale", "Stale");
    await savePage(stale, {}, "Reviewed");
    const staleRef = await ref("page", stale);
    await savePage(stale, {}, "Newer");
    const liveBefore = (await getPageById(stale))?.publishedRevisionId;

    const response = await post("publish", [
      await ref("page", good),
      await ref("page", bad),
      staleRef,
    ]);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("1 draft published.");
    expect(html).toContain(
      "2 drafts couldn't be published. The reasons are on them below.",
    );
    expect(html).toContain("Block 1 (Hero), Heading:");
    expect(html).toContain("Someone saved a newer draft");
    expect(html).toContain('<span class="nav-count">2</span>');
    expect((await getPageById(good))?.title).toBe("Better");
    expect((await getPageById(stale))?.publishedRevisionId).toBe(
      liveBefore as string,
    );
  });

  test("says when a draft left the list before it could be published", async () => {
    await addPage("/other", "Other", false);
    const id = await addPage("/gone", "Gone");
    await savePage(id, {}, "Draft");
    const posted = await ref("page", id);
    await post("discard", [posted]);

    const html = await (await post("publish", [posted])).text();
    expect(html).toContain("Nothing was published.");
    expect(html).toContain("1 draft left this list while the page was open");
    expect(html).not.toContain("couldn't be published");
  });

  test("discards the draft it showed, and nothing newer", async () => {
    const id = await addPage("/about", "About");
    const live = await getPageById(id);
    await savePage(id, { title: "Reviewed" });
    const reviewed = await ref("page", id);
    await savePage(id, { title: "Newer" });

    const refused = await post("discard", [reviewed]);
    expect(refused.headers.get("Location")).toBe("/cms/drafts?discard=stale");
    expect(await countPendingDrafts()).toBe(1);

    const done = await post("discard", [await ref("page", id)]);
    expect(done.headers.get("Location")).toBe("/cms/drafts?discarded=1");
    expect(await countPendingDrafts()).toBe(0);
    expect((await getPageById(id))?.title).toBe(live?.title as string);
  });

  test("previews a page on the site, and only a page", async () => {
    const id = await addPage("/about", "About", false);
    const opened = await post("preview", [await ref("page", id)]);
    expect(opened.headers.get("Location")).toStartWith(
      `${process.env.SITE_APP_URL}/about`,
    );
    const slotId = await seedSlot(db, { name: "footer", blockName: "hero" });
    const refused = await post("preview", [`slot:${slotId}:${slotId}`]);
    expect(refused.headers.get("Location")).toBe("/cms/drafts?preview=failed");
  });

  test("refuses a post without its token, and drops a malformed draft", async () => {
    const id = await addPage("/one", "One", false);
    const forged = new FormData();
    forged.append("draft", await ref("page", id));
    const response = await drafts.publish(
      createBunRequest(`${ORIGIN}/cms/drafts/publish`, {
        method: "POST",
        headers: { Origin: ORIGIN, cookie: `cms_session=${sessionId}` },
        body: forged,
      }),
    );
    expect(response.status).toBe(403);
    expect(await countPendingDrafts()).toBe(1);

    const html = await (
      await post("publish", ["page:nope:nope", `user:${id}:${id}`])
    ).text();
    expect(html).toContain("Tick a draft first, then publish.");
  });
});
