import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { pageType } from "@alexpricedev/billet-cms/fields";
import { createCmsPages } from "@alexpricedev/billet-cms/server";
import { seedPageType } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";
import { jsonbValue } from "../../utils/sql";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

import { db } from "../database";
import { deleteMedia } from "../media";
import { discardPageDraft } from "./discard";
import {
  listPageHistory,
  publishPage,
  restorePageRevision,
  savePage,
} from "./page-writes";
import { createPage, getPageById, withDraftSettings } from "./pages";
import { createRevision, getLatestRevision } from "./revisions";

const landing = pageType("landing", { allowedBlocks: [] });
const article = pageType("article", { allowedBlocks: [] });

interface Settings {
  pageType: string;
  title: string;
  seoDescription: string;
  socialImageId: string | null;
}

const LIVE: Settings = {
  pageType: "landing",
  title: "About us",
  seoDescription: "Who we are.",
  socialImageId: null,
};

const seedMedia = async (): Promise<string> => {
  const rows = (await db`
    INSERT INTO cms_media
      (object_key, content_type, byte_size, width, height, alt, variants)
    VALUES ('media/social/original.webp', 'image/webp', 10, 1200, 630,
            'Social image', ${jsonbValue([])})
    RETURNING id
  `) as { id: string }[];
  return rows[0].id;
};

const contentVersion = async (): Promise<number> =>
  Number(
    (await db`SELECT content_version FROM cms_meta WHERE id = 1`)[0]
      .content_version,
  );

describe("a published page's settings wait for Publish", () => {
  let pageId: string;
  let draft: Settings;

  beforeEach(async () => {
    await cleanupTestData(db);
    await seedPageType(db, landing);
    await seedPageType(db, article);
    draft = {
      pageType: "article",
      title: "Our studio",
      seoDescription: "What we do.",
      socialImageId: await seedMedia(),
    };
    const created = await createPage({ url: "/about", ...LIVE });
    if (!created.ok) throw new Error("create failed");
    pageId = created.page.id;
    await save(LIVE);
    await publish();
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const save = async (settings: Settings) => {
    const latest = await getLatestRevision("page", pageId);
    const saved = await savePage({
      pageId,
      settings: { url: "/about", ...settings },
      content: { blocks: [] },
      baseRevisionId: latest?.id ?? null,
      actorId: null,
    });
    if (!saved.ok) throw new Error(`save failed: ${JSON.stringify(saved)}`);
    return saved;
  };

  const publish = async (revisionId?: string) => {
    const published = await publishPage({ pageId, revisionId });
    if (!published.ok) {
      throw new Error(`publish failed: ${JSON.stringify(published)}`);
    }
    return published;
  };

  const live = async () => {
    const page = await getPageById(pageId);
    if (!page) throw new Error("page missing");
    return page;
  };

  const drafted = async () =>
    withDraftSettings(await live(), await getLatestRevision("page", pageId));

  const reader = () => createCmsPages({ sql: connection });

  const preview = () => ({
    subjectType: "page" as const,
    subjectId: pageId,
    draftSavedAt: new Date(),
  });

  test("a save drafts all four and changes nothing the site reads", async () => {
    const version = await contentVersion();
    const saved = await save(draft);

    expect(saved.page).toMatchObject(draft);
    expect(await live()).toMatchObject(LIVE);
    expect(await contentVersion()).toBe(version);
    expect(await reader().getPage("/about")).toMatchObject(LIVE);
    expect(await drafted()).toMatchObject(draft);
  });

  test("Publish makes them live with one version bump", async () => {
    await save(draft);
    const version = await contentVersion();
    await publish();

    expect(await live()).toMatchObject(draft);
    expect(await contentVersion()).toBe(version + 1);
    expect(await reader().getPage("/about")).toMatchObject(draft);
  });

  test("a preview shows the draft's settings, on the page and in a list", async () => {
    await save(draft);
    const site = reader();

    expect(await site.getPage("/about", { preview: preview() })).toMatchObject(
      draft,
    );
    const asArticle = { type: "article", preview: preview() };
    expect((await site.listPages(asArticle)).pages[0]).toMatchObject(draft);
    // The page has left its live type's list, but only in the preview.
    const asLanding = { type: "landing", preview: preview() };
    expect((await site.listPages(asLanding)).total).toBe(0);
    expect((await site.listPages({ type: "landing" })).total).toBe(1);
  });

  test("discarding the draft puts the live settings back", async () => {
    await save(draft);
    const discarded = await discardPageDraft({ pageId, actorId: null });

    expect(discarded.ok).toBe(true);
    expect(await drafted()).toMatchObject(LIVE);
    expect(await live()).toMatchObject(LIVE);
  });

  test("restoring a version drafts the settings it was saved with", async () => {
    const original = await getLatestRevision("page", pageId);
    if (!original) throw new Error("no revision");
    await save(draft);
    await publish();

    await restorePageRevision({
      pageId,
      revisionId: original.id,
      actorId: null,
    });
    expect(await drafted()).toMatchObject(LIVE);
    expect(await live()).toMatchObject(draft);

    await publish();
    expect(await live()).toMatchObject(LIVE);
  });

  test("history names each version by its own title", async () => {
    await save(draft);
    const { revisions } = await listPageHistory(await live());
    expect(revisions.map((revision) => revision.excerpt)).toEqual([
      "Our studio",
      "About us",
    ]);
  });

  test("a revision saved without settings publishes and leaves them alone", async () => {
    const old = await createRevision({
      targetType: "page",
      targetId: pageId,
      content: { blocks: [] },
      createdBy: null,
    });
    expect(await drafted()).toMatchObject(LIVE);
    await publish(old.id);
    expect(await live()).toMatchObject(LIVE);
  });

  test("a version whose page type was removed is refused", async () => {
    const old = await save(draft);
    await db`UPDATE cms_page_types SET removed_at = NOW() WHERE name = 'article'`;

    const published = await publishPage({
      pageId,
      revisionId: old.revision.id,
    });
    expect(published).toMatchObject({
      ok: false,
      reason: "invalid",
      issues: [{ path: "pageType" }],
    });
    expect(await live()).toMatchObject(LIVE);
  });

  test("a version whose page type can't go under its parent now is refused", async () => {
    const old = await save(draft);
    await seedPageType(
      db,
      pageType("section", {
        allowedBlocks: [],
        children: { allowed: ["landing"] },
      }),
    );
    const parent = await createPage({
      pageType: "section",
      url: "/blog",
      title: "Blog",
    });
    expect(parent.ok).toBe(true);
    await db`UPDATE cms_pages SET url = '/blog/about' WHERE id = ${pageId}`;

    const published = await publishPage({
      pageId,
      revisionId: old.revision.id,
    });
    expect(published).toMatchObject({
      ok: false,
      reason: "invalid",
      issues: [{ path: "url" }],
    });
    expect(await live()).toMatchObject(LIVE);
  });

  test("a drafted social image can't be deleted", async () => {
    await save(draft);
    const deleted = await deleteMedia(draft.socialImageId as string, null);

    expect(deleted).toMatchObject({
      ok: false,
      reason: "in-use",
      usage: [{ kind: "page", id: pageId }],
    });
  });

  test("an older version whose social image is gone is refused whole", async () => {
    const withImage = await save(draft);
    await save(LIVE);
    const deleted = await deleteMedia(draft.socialImageId as string, null);
    expect(deleted.ok).toBe(true);

    const published = await publishPage({
      pageId,
      revisionId: withImage.revision.id,
    });
    expect(published).toMatchObject({
      ok: false,
      reason: "invalid",
      issues: [{ path: "socialImageId" }],
    });
    expect(await live()).toMatchObject(LIVE);
  });
});
