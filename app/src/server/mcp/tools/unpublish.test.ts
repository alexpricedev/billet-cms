import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  block,
  collection,
  link,
  pageType,
  ref,
  text,
} from "@alexpricedev/billet-cms/fields";
import {
  createCmsPages,
  createRecordReader,
} from "@alexpricedev/billet-cms/server";
import type { AuthInfo } from "@modelcontextprotocol/server";
import {
  seedBlockType,
  seedCollection,
  seedMenu,
  seedPageType,
  seedSlot,
} from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { db } from "../../services/database";
import { mcpHandler } from "../index";

const actor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "priya@example.com",
  role: "admin",
};

const authInfo: AuthInfo = {
  token: "test",
  clientId: "dev",
  scopes: ["content"],
  extra: { actor, grantId: "test-grant" },
};

type Data = Record<string, unknown>;

const call = async (
  name: string,
  args: Data,
): Promise<{ isError: boolean; data: Data }> => {
  const response = await mcpHandler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    { authInfo },
  );
  const body = await response.text();
  const payload = body
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice("data: ".length);
  const { result } = JSON.parse(payload ?? body);
  if (!result) throw new Error(`${name} returned no result: ${body}`);
  return {
    isError: result.isError === true,
    data: result.structuredContent ?? {},
  };
};

/** Call a tool that has to succeed. */
const ok = async (name: string, args: Data): Promise<Data> => {
  const { isError, data } = await call(name, args);
  if (isError) throw new Error(`${name}: ${JSON.stringify(data)}`);
  return data;
};

const suppliers = collection("suppliers", { fields: { name: text() } });
const teams = collection("teams", {
  fields: { name: text(), supplier: ref("suppliers", { required: false }) },
});
const strip = block(
  "strip",
  { label: "Strip" },
  {
    suppliers: ref("suppliers", { many: true, required: false }),
    team: ref("teams", { required: false }),
    cta: link({ required: false }),
  },
  () => null,
);
const landing = pageType("landing", { allowedBlocks: [strip] });

const contentVersion = async (): Promise<number> => {
  const [row] = await db`SELECT content_version FROM cms_meta WHERE id = 1`;
  return Number(row.content_version);
};

const revisionCount = async (id: string): Promise<number> => {
  const [row] = await db`
    SELECT count(*)::int AS n FROM cms_revisions WHERE target_id = ${id}
  `;
  return row.n;
};

/** The site's own readers, checking for a change on every read. */
const site = () => {
  const options = {
    sql: connection,
    now: () => Date.now(),
    versionPollMs: 0,
    onSkip: () => {},
  };
  return {
    records: createRecordReader(options),
    pages: createCmsPages(options),
  };
};

const record = async (collectionName: string, content: Data) => {
  const { id } = await ok("save_record", {
    collection: collectionName,
    content,
  });
  const { revisionId } = await ok("publish_record", { id });
  return { id: id as string, revisionId: revisionId as string };
};

const page = async (url: string, fields: Data, publish = true) => {
  const created = await ok("create_page", {
    pageType: "landing",
    url,
    title: `Page ${url}`,
  });
  const id = (created.page as Data).id as string;
  const saved = await ok("save_page", {
    id,
    baseRevisionId: null,
    blocks: [{ type: "strip", ...fields }],
  });
  if (publish) await ok("publish_page", { id });
  return { id, revisionId: saved.revisionId as string };
};

const details = (value: unknown) =>
  (value as Data[]).map(({ detail }) => detail);

beforeEach(async () => {
  await cleanupTestData(db);
  await db`
    INSERT INTO users (id, email, role)
    VALUES (${actor.id}, ${actor.email}, 'admin')
  `;
  await seedCollection(db, suppliers);
  await seedCollection(db, teams);
  await seedBlockType(db, strip);
  await seedPageType(db, landing);
});

afterAll(async () => {
  await connection.end();
  mock.restore();
});

describe("unpublish_record", () => {
  test("lists the live places first, then takes the record off all of them", async () => {
    const acme = await record("suppliers", { name: "Acme" });
    const other = await record("suppliers", { name: "Other" });
    const team = await record("teams", { name: "Sales", supplier: acme.id });
    await page("/one", { suppliers: [acme.id, other.id] });
    await page("/two", { suppliers: [acme.id] });
    await page("/via-team", { team: team.id });
    await page("/unrelated", { suppliers: [other.id] });
    await page("/draft-only", { suppliers: [acme.id] }, false);
    await seedSlot(db, { name: "footer.strip", blockName: "strip" });
    await ok("save_slot", {
      slot: "footer.strip",
      baseRevisionId: null,
      content: { suppliers: [acme.id] },
    });
    await ok("publish_slot", { slot: "footer.strip" });

    const version = await contentVersion();
    const revisions = await revisionCount(acme.id);
    const look = await ok("unpublish_record", { id: acme.id });

    expect(look).toMatchObject({
      changed: false,
      confirmationNeeded: true,
      record: { state: "published", publishedRevisionId: acme.revisionId },
    });
    const affected = look.affected as Data;
    expect(details(affected.pages).sort()).toEqual([
      "/one",
      "/two",
      "/via-team",
    ]);
    expect(affected.pages).toContainEqual(
      expect.objectContaining({ detail: "/via-team", through: "Sales" }),
    );
    expect(details(affected.slots)).toEqual(["footer.strip"]);
    expect(details(affected.records)).toEqual(["teams"]);
    expect(look.note).toContain("can't be seen from here");
    expect(await contentVersion()).toBe(version);

    const { records } = site();
    const shown = async () =>
      (await records.getRecords("suppliers", [acme.id, other.id])).map(
        ({ id }) => id,
      );
    expect(await shown()).toEqual([acme.id, other.id]);

    const done = await ok("unpublish_record", {
      id: acme.id,
      confirm: true,
      publishedRevisionId: acme.revisionId,
    });
    expect(done).toMatchObject({
      changed: true,
      previousRevisionId: acme.revisionId,
      record: { state: "unpublished", publishedRevisionId: null },
    });
    expect(await shown()).toEqual([other.id]);
    expect(await revisionCount(acme.id)).toBe(revisions);

    await ok("publish_record", { id: acme.id, revisionId: acme.revisionId });
    expect(await shown()).toEqual([acme.id, other.id]);
  });

  test("refuses to confirm without the live revision, or with an old one", async () => {
    const acme = await record("suppliers", { name: "Acme" });
    const missing = await call("unpublish_record", {
      id: acme.id,
      confirm: true,
    });
    expect(missing).toMatchObject({
      isError: true,
      data: { reason: "invalid" },
    });

    const saved = await ok("save_record", {
      collection: "suppliers",
      id: acme.id,
      baseRevisionId: acme.revisionId,
      content: { name: "Acme Ltd" },
    });
    await ok("publish_record", { id: acme.id });
    const stale = await call("unpublish_record", {
      id: acme.id,
      confirm: true,
      publishedRevisionId: acme.revisionId,
    });
    expect(stale).toMatchObject({
      isError: true,
      data: { reason: "stale", publishedRevisionId: saved.revisionId },
    });
    const { record: still } = await ok("get_record", { id: acme.id });
    expect((still as Data).publishedRevisionId).toBe(saved.revisionId);
  });

  test("says so when the record is already off, and writes nothing", async () => {
    const acme = await record("suppliers", { name: "Acme" });
    const confirm = {
      id: acme.id,
      confirm: true,
      publishedRevisionId: acme.revisionId,
    };
    await ok("unpublish_record", confirm);
    const version = await contentVersion();

    const again = await ok("unpublish_record", confirm);
    expect(again.changed).toBe(false);
    expect(again.message).toContain("isn't published");
    expect(await contentVersion()).toBe(version);
  });

  test("warns when a deploy means it couldn't be published again as it is", async () => {
    const acme = await record("suppliers", { name: "Acme" });
    await db`UPDATE cms_collections SET removed_at = now() WHERE name = 'suppliers'`;
    const look = await ok("unpublish_record", { id: acme.id });
    expect(look.republishIssues).toHaveLength(1);
  });
});

describe("unpublish_page", () => {
  test("lists what links to it, then takes its URL off the site", async () => {
    const about = await page("/old-about", {});
    // A rename leaves a redirect behind, which stops working with the page.
    await ok("save_page", {
      id: about.id,
      baseRevisionId: about.revisionId,
      settings: { url: "/about" },
    });
    const live = (await ok("publish_page", { id: about.id }))
      .revisionId as string;
    await page("/about/team", {});
    await page("/about-us", {});
    await page("/chosen", {
      cta: { type: "page", pageId: about.id, label: "About" },
    });
    await page("/typed", {
      cta: { type: "url", url: "/about/?from=home#team", label: "About" },
    });
    await page("/typed-old", {
      cta: {
        type: "url",
        url: "http://localhost:4000/old-about",
        label: "About",
      },
    });
    await page("/elsewhere", {
      cta: { type: "url", url: "https://example.com/about", label: "Other" },
    });
    await seedMenu(db, { name: "header", depth: 2 });
    await ok("save_menu", {
      menu: "header",
      baseRevisionId: null,
      items: [
        {
          link: { type: "page", pageId: about.id },
          children: [
            { label: "Out", link: { type: "url", url: "https://x.test" } },
          ],
        },
        { label: "Home", link: { type: "url", url: "/" } },
        // A heading over nothing isn't drawn, so it goes with its only link.
        {
          label: "Company",
          children: [{ link: { type: "page", pageId: about.id } }],
        },
      ],
    });
    await ok("publish_menu", { menu: "header" });

    const version = await contentVersion();
    const look = await ok("unpublish_page", { url: "/about" });
    expect(look).toMatchObject({ changed: false, confirmationNeeded: true });
    const affected = look.affected as Data;
    expect(affected.url).toBe("http://localhost:4000/about");
    expect(affected.redirects).toEqual(["/old-about"]);
    expect(details(affected.childPages)).toEqual(["/about/team"]);
    expect(affected.menus).toEqual([
      expect.objectContaining({
        detail: "header",
        itemsDropped: 4,
        typedLink: false,
      }),
    ]);
    expect(
      Object.fromEntries(
        (affected.linkedFrom as Data[]).map((use) => [
          use.detail,
          use.typedLink,
        ]),
      ),
    ).toEqual({ "/chosen": false, "/typed": true, "/typed-old": true });
    expect(await contentVersion()).toBe(version);

    const { pages } = site();
    expect((await pages.getPage("/about"))?.id).toBe(about.id);

    await ok("unpublish_page", {
      url: "/about",
      confirm: true,
      publishedRevisionId: live,
    });
    expect(await pages.getPage("/about")).toBeNull();
    expect(await pages.getRedirect("/old-about")).toBeNull();
    expect((await pages.getPage("/about/team"))?.url).toBe("/about/team");

    await ok("publish_page", { id: about.id });
    expect((await pages.getPage("/about"))?.id).toBe(about.id);
    expect(await pages.getRedirect("/old-about")).toBe("/about");
  });

  test("keeps a newer draft, and the old live version comes back by id", async () => {
    const about = await page("/about", {});
    const draft = await ok("save_page", {
      id: about.id,
      baseRevisionId: about.revisionId,
      settings: { title: "New title" },
    });
    const look = await ok("unpublish_page", { id: about.id });
    expect(look.page).toMatchObject({
      state: "published, with a newer draft",
      latestRevisionId: draft.revisionId,
    });
    await ok("unpublish_page", {
      id: about.id,
      confirm: true,
      publishedRevisionId: about.revisionId,
    });

    const read = await ok("get_page", { id: about.id });
    expect((read.page as Data).title).toBe("New title");

    await ok("publish_page", { id: about.id, revisionId: about.revisionId });
    expect((await site().pages.getPage("/about"))?.title).toBe("Page /about");
  });

  test("says where a waiting move would bring it back, and a save settles it", async () => {
    const about = await page("/about", {});
    // An address change alone waits without a newer revision.
    await db`UPDATE cms_pages SET draft_url = '/studio' WHERE id = ${about.id}`;
    const off = await ok("unpublish_page", {
      id: about.id,
      confirm: true,
      publishedRevisionId: about.revisionId,
    });
    expect((off.page as Data).draftUrl).toBe("/studio");
    expect(off.message).toContain("A move to /studio was waiting");

    await ok("save_page", {
      id: about.id,
      baseRevisionId: about.revisionId,
      settings: { url: "/about" },
    });
    await ok("publish_page", { id: about.id });
    const { pages } = site();
    expect((await pages.getPage("/about"))?.id).toBe(about.id);
    expect(await pages.getPage("/studio")).toBeNull();
  });

  test("refuses an out-of-date revision", async () => {
    const about = await page("/about", {});
    const saved = await ok("save_page", {
      id: about.id,
      baseRevisionId: about.revisionId,
      settings: { title: "Two" },
    });
    await ok("publish_page", { id: about.id });
    const stale = await call("unpublish_page", {
      id: about.id,
      confirm: true,
      publishedRevisionId: about.revisionId,
    });
    expect(stale).toMatchObject({
      isError: true,
      data: { reason: "stale", publishedRevisionId: saved.revisionId },
    });
    expect(await site().pages.getPage("/about")).not.toBeNull();
  });
});
