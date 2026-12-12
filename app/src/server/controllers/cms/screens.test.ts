import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  block,
  collection,
  pageType,
  tag,
  text,
} from "@alexpricedev/billet-cms/fields";
import type { BunRequest } from "bun";
import { createBunRequest } from "../../test-utils/bun-request";
import {
  seedBlockType,
  seedCollection,
  seedPageType,
} from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { bumpContentVersion } from "../../services/content";
import { db } from "../../services/database";
import { createAuthenticatedSession } from "../../services/sessions";
import { dashboard } from "./dashboard";
import { exportTokens } from "./export";
import { files } from "./files";
import { media } from "./media";
import { menus } from "./menus";
import { pages } from "./pages";
import { slots } from "./slots";
import { tags } from "./tags";

const ORIGIN = process.env.APP_URL as string;

// The sidebar's CMS links, in order across its groups, read out of a
// rendered page. The Site group's links lead to the site, not to /cms.
const sidebar = (html: string): string[] =>
  [...html.matchAll(/<ul class="nav-list"[^>]*>((?:(?!<\/ul>).)*)<\/ul>/gs)]
    .flatMap((list) => [...list[1].matchAll(/href="(\/cms[^"]*)"/g)])
    .map((m) => m[1]);

describe("The sidebar follows the published schema", () => {
  let sessionId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    const editorId = (await seedIdentity(db, "editor@example.com")).id;
    sessionId = await createAuthenticatedSession(editorId);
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

  // The site's deploy writes the definitions and bumps the version.
  const publishOnly = async (...seeds: (() => Promise<unknown>)[]) => {
    for (const seed of seeds) await seed();
    await bumpContentVersion(db);
  };

  test("shows every item before the site's first publish", async () => {
    await bumpContentVersion(db);
    const res = await exportTokens.index(get("/cms/export"));
    expect(sidebar(await res.text())).toEqual([
      "/cms/pages",
      "/cms/slots",
      "/cms/menus",
      "/cms/collections",
      "/cms/media",
      "/cms/files",
      "/cms/tags",
      "/cms/export",
    ]);
  });

  test("a site with only an untagged collection lists Collections and Export, and every hidden screen still answers", async () => {
    await publishOnly(() =>
      seedCollection(db, collection("faqs", { fields: { question: text() } })),
    );

    const screens: [string, (req: BunRequest) => Promise<Response>][] = [
      ["/cms/pages", pages.index],
      ["/cms/slots", slots.index],
      ["/cms/menus", menus.index],
      ["/cms/media", media.index],
      ["/cms/files", files.index],
      ["/cms/tags", tags.index],
    ];
    for (const [path, handler] of screens) {
      const res = await handler(get(path));
      expect(res.status, path).toBe(200);
      expect(sidebar(await res.text()), path).toEqual([
        "/cms/collections",
        "/cms/export",
      ]);
    }
  });

  test("a tag() field on a collection brings Tags back", async () => {
    await publishOnly(() =>
      seedCollection(
        db,
        collection("events", {
          fields: { title: text(), topics: tag({ many: true }) },
        }),
      ),
    );

    const res = await tags.index(get("/cms/tags"));
    expect(sidebar(await res.text())).toEqual([
      "/cms/collections",
      "/cms/tags",
      "/cms/export",
    ]);
  });

  // Published with the definitions, carried on the session's user, and drawn
  // under View site on every signed-in page.
  test("lists the site's published sidebar links under View site", async () => {
    await publishOnly(
      () => db`
        INSERT INTO cms_sidebar_links (position, label, href, icon)
        VALUES (0, 'Editors', '/admin/editors', 'users')
      `,
    );

    const html = await (await tags.index(get("/cms/tags"))).text();
    const site = html.slice(html.indexOf('aria-labelledby="nav-site-label"'));
    const siteUrl = process.env.SITE_APP_URL as string;

    expect(site.indexOf("View site")).toBeLessThan(site.indexOf("Editors"));
    expect(site).toContain(`href="${new URL("/admin/editors", siteUrl).href}"`);
  });

  test("/cms opens on Pages, or the first item shown when there are none", async () => {
    const hero = block(
      "hero",
      { label: "Hero" },
      { heading: text() },
      () => null,
    );
    await publishOnly(
      () => seedBlockType(db, hero),
      () => seedPageType(db, pageType("landing", { allowedBlocks: [hero] })),
    );
    expect((await dashboard.index()).headers.get("location")).toBe(
      "/cms/pages",
    );

    await cleanupTestData(db);
    await publishOnly(() =>
      seedCollection(db, collection("faqs", { fields: { question: text() } })),
    );
    expect((await dashboard.index()).headers.get("location")).toBe(
      "/cms/collections",
    );
  });
});
