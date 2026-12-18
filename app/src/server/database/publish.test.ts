import { describe, expect, test } from "bun:test";
import {
  CmsNotSetUpError,
  ContractVersionMismatchError,
  publish,
  type SiteDefinitions,
} from "@alexpricedev/billet-cms/cli/publish";
import {
  block,
  collection,
  date,
  image,
  link,
  menu,
  pageType,
  ref,
  section,
  select,
  sidebarLink,
  slot,
  text,
} from "@alexpricedev/billet-cms/fields";
import type { SQL } from "bun";
import { createTempDatabase } from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";

/**
 * Publish against real tables.
 *
 * Every case gets a database of its own, the way the migration tests do: the
 * CMS shares its database with a site, and these tests write and mark removed
 * rows that a later case must not inherit.
 */
const withDatabase = async (
  suffix: string,
  body: (sql: SQL) => Promise<void>,
): Promise<void> => {
  const temp = await createTempDatabase(`publish-${suffix}`);

  try {
    const sql = temp.open();
    await runMigrations(sql);
    await body(sql);
  } finally {
    await temp.drop();
  }
};

const hero = block(
  "hero",
  { label: "Hero" },
  {
    heading: text({ label: "Heading", max: 80 }),
    photo: image({ minWidth: 1600, aspect: "16:9" }),
  },
  () => null,
);
const cta = block(
  "cta",
  { label: "Call to action" },
  { label: text(), target: link() },
  () => null,
);
const landing = pageType("landing", {
  allowedBlocks: [hero, cta],
  requiredBlocks: [hero],
  limits: { hero: { max: 1, position: "top" } },
});
// The same page type once `cta` is dropped, so a publish missing the block is
// still self-consistent (every allowed block must be declared).
const landingOnlyHero = pageType("landing", {
  allowedBlocks: [hero],
  requiredBlocks: [hero],
  limits: { hero: { max: 1, position: "top" } },
});

const caseStudies = section("case-studies", {
  label: "Case studies",
  paths: ["/case-study-*"],
});
const journal = section("journal", {
  label: "Journal",
  paths: ["/journal", "/journal/**"],
});

const definitions: SiteDefinitions = {
  blocks: [hero, cta],
  pageTypes: [landing],
  slots: [slot("home.hero", hero), slot("home.cta", cta)],
  sections: [caseStudies, journal],
};

interface BlockTypeRow {
  name: string;
  json_schema: Record<string, unknown>;
  fields: unknown[];
  schema_hash: string;
  removed_at: Date | null;
}

const readBlocks = async (sql: SQL): Promise<BlockTypeRow[]> =>
  (await sql`
    SELECT name, json_schema, fields, schema_hash, removed_at
    FROM cms_block_types ORDER BY name
  `) as BlockTypeRow[];

const snapshot = async (sql: SQL) => ({
  blocks: await sql`
    SELECT id, name, schema_hash, removed_at, updated_at
    FROM cms_block_types ORDER BY name
  `,
  pageTypes: await sql`
    SELECT id, name, schema_hash, removed_at, updated_at
    FROM cms_page_types ORDER BY name
  `,
  slots: await sql`
    SELECT id, name, block_name, removed_at, updated_at
    FROM cms_slots ORDER BY name
  `,
  sections: await sql`
    SELECT id, name, label, paths, position, removed_at, updated_at
    FROM cms_page_sections ORDER BY position
  `,
  meta: await sql`
    SELECT content_version, updated_at FROM cms_meta WHERE id = 1
  `,
});

describe("publish", () => {
  test("writes the site's declarations into the cms_ definition tables", async () => {
    await withDatabase("writes", async (sql) => {
      const summary = await publish(sql, definitions);

      expect(summary).toMatchObject({
        blocks: 2,
        pageTypes: 1,
        slots: 2,
        sections: 2,
        removedBlocks: 0,
        removedPageTypes: 0,
        removedSlots: 0,
        removedSections: 0,
        changed: true,
      });

      const blocks = await readBlocks(sql);
      expect(blocks.map((row) => row.name)).toEqual(["cta", "hero"]);

      const heroRow = blocks.find((row) => row.name === "hero");
      expect(heroRow?.removed_at).toBeNull();
      expect(heroRow?.schema_hash).toMatch(/^[0-9a-f]{64}$/);

      const properties = heroRow?.json_schema.properties as Record<
        string,
        Record<string, unknown>
      >;
      expect(properties.heading).toMatchObject({
        type: "string",
        maxLength: 80,
      });
      // The metadata tree carries image guidance the CMS renders but the JSON
      // Schema cannot express.
      expect(heroRow?.fields).toContainEqual({
        name: "photo",
        kind: "image",
        required: true,
        image: { minWidth: 1600, aspect: "16:9" },
      });

      const slots = await sql`
        SELECT name, block_name FROM cms_slots ORDER BY name
      `;
      expect(slots).toEqual([
        { name: "home.cta", block_name: "cta" },
        { name: "home.hero", block_name: "hero" },
      ]);

      const pageTypes = await sql`
        SELECT name, allowed_blocks, required_blocks, block_limits
        FROM cms_page_types
      `;
      expect(pageTypes[0]).toMatchObject({
        name: "landing",
        allowed_blocks: ["hero", "cta"],
        required_blocks: ["hero"],
        block_limits: { hero: { max: 1, position: "top" } },
      });

      // Sections keep the config's order in `position`, and the patterns
      // round-trip as a JSONB array rather than a string.
      const sections = await sql`
        SELECT name, label, paths, position, removed_at
        FROM cms_page_sections ORDER BY position
      `;
      expect(sections).toEqual([
        {
          name: "case-studies",
          label: "Case studies",
          paths: ["/case-study-*"],
          position: 0,
          removed_at: null,
        },
        {
          name: "journal",
          label: "Journal",
          paths: ["/journal", "/journal/**"],
          position: 1,
          removed_at: null,
        },
      ]);
    });
  });

  test("an explicitly empty set publishes without touching the tables", async () => {
    await withDatabase("empty", async (sql) => {
      const summary = await publish(sql, {
        blocks: [],
        pageTypes: [],
        slots: [],
      });

      expect(summary).toMatchObject({
        blocks: 0,
        pageTypes: 0,
        slots: 0,
        sections: 0,
        removedBlocks: 0,
        removedPageTypes: 0,
        removedSlots: 0,
        removedSections: 0,
        changed: false,
      });
      expect(await readBlocks(sql)).toEqual([]);
      expect(await sql`SELECT * FROM cms_page_sections`).toEqual([]);
    });
  });

  test("re-publishing the same definitions changes nothing", async () => {
    await withDatabase("idempotent", async (sql) => {
      const first = await publish(sql, definitions);
      const before = await snapshot(sql);

      const second = await publish(sql, definitions);

      expect(second.changed).toBe(false);
      expect(second.contentVersion).toBe(first.contentVersion);
      expect(await snapshot(sql)).toEqual(before);
    });
  });

  test("a changed definition rewrites its row and bumps the content version", async () => {
    await withDatabase("changed", async (sql) => {
      const first = await publish(sql, definitions);
      const before = await readBlocks(sql);

      const resized = block(
        "hero",
        { label: "Hero" },
        {
          heading: text({ label: "Heading", max: 40 }),
          photo: image({ minWidth: 1600, aspect: "16:9" }),
        },
        () => null,
      );
      const summary = await publish(sql, {
        ...definitions,
        blocks: [resized, cta],
      });

      expect(summary.changed).toBe(true);
      expect(summary.contentVersion).toBe(first.contentVersion + 1);

      const after = await readBlocks(sql);
      const beforeHero = before.find((row) => row.name === "hero");
      const afterHero = after.find((row) => row.name === "hero");
      expect(afterHero?.schema_hash).not.toBe(beforeHero?.schema_hash);
      expect(afterHero?.json_schema.properties).toMatchObject({
        heading: { maxLength: 40 },
      });
      // The unrelated block is left exactly as it was.
      expect(after.find((row) => row.name === "cta")?.schema_hash).toBe(
        before.find((row) => row.name === "cta")?.schema_hash,
      );
    });
  });

  test("a label-only page type change rewrites its row and bumps the content version", async () => {
    await withDatabase("page-type-label", async (sql) => {
      const first = await publish(sql, definitions);
      const [before] = (await sql`
        SELECT schema_hash, label, help FROM cms_page_types WHERE name = 'landing'
      `) as {
        schema_hash: string;
        label: string | null;
        help: string | null;
      }[];

      const relabelled = pageType("landing", {
        allowedBlocks: [hero, cta],
        requiredBlocks: [hero],
        limits: { hero: { max: 1, position: "top" } },
        label: "Landing page",
        help: "The home page",
      });
      const summary = await publish(sql, {
        ...definitions,
        pageTypes: [relabelled],
      });

      expect(summary.changed).toBe(true);
      expect(summary.contentVersion).toBe(first.contentVersion + 1);

      const [after] = (await sql`
        SELECT schema_hash, label, help FROM cms_page_types WHERE name = 'landing'
      `) as {
        schema_hash: string;
        label: string | null;
        help: string | null;
      }[];
      expect(after?.schema_hash).not.toBe(before?.schema_hash);
      expect(after?.label).toBe("Landing page");
      expect(after?.help).toBe("The home page");
    });
  });

  test("a changed, relabelled or reordered section rewrites its row and bumps the content version", async () => {
    await withDatabase("section-changed", async (sql) => {
      const first = await publish(sql, definitions);

      const relabelled = section("journal", {
        label: "The journal",
        paths: ["/journal/**", "/news/**"],
      });
      const summary = await publish(sql, {
        ...definitions,
        // Swapped order: `position` is part of the stored row.
        sections: [relabelled, caseStudies],
      });

      expect(summary.changed).toBe(true);
      expect(summary.contentVersion).toBe(first.contentVersion + 1);
      expect(summary).toMatchObject({ sections: 2, removedSections: 0 });

      const sections = await sql`
        SELECT name, label, paths, position
        FROM cms_page_sections ORDER BY position
      `;
      expect(sections).toEqual([
        {
          name: "journal",
          label: "The journal",
          paths: ["/journal/**", "/news/**"],
          position: 0,
        },
        {
          name: "case-studies",
          label: "Case studies",
          paths: ["/case-study-*"],
          position: 1,
        },
      ]);
    });
  });

  test("a section a deploy drops is marked removed, never deleted, and re-adding restores it", async () => {
    await withDatabase("section-removed", async (sql) => {
      await publish(sql, definitions);

      const withoutJournal: SiteDefinitions = {
        ...definitions,
        sections: [caseStudies],
      };
      const removed = await publish(sql, withoutJournal);
      expect(removed).toMatchObject({ sections: 1, removedSections: 1 });
      expect(removed.changed).toBe(true);

      const [journalRow] = (await sql`
        SELECT removed_at FROM cms_page_sections WHERE name = 'journal'
      `) as { removed_at: Date | null }[];
      expect(journalRow?.removed_at).not.toBeNull();
      const firstRemovedAt = journalRow?.removed_at;

      // A second deploy still without it leaves the original timestamp alone.
      const removedAgain = await publish(sql, withoutJournal);
      expect(removedAgain.changed).toBe(false);
      expect(removedAgain.removedSections).toBe(0);
      const [journalAgain] = (await sql`
        SELECT removed_at FROM cms_page_sections WHERE name = 'journal'
      `) as { removed_at: Date | null }[];
      expect(journalAgain?.removed_at).toEqual(firstRemovedAt);

      // Re-adding it clears removed_at and puts it back at its config position.
      const readded = await publish(sql, definitions);
      expect(readded.changed).toBe(true);
      expect(readded.removedSections).toBe(0);
      const [journalBack] = (await sql`
        SELECT label, paths, position, removed_at
        FROM cms_page_sections WHERE name = 'journal'
      `) as {
        label: string | null;
        paths: string[];
        position: number;
        removed_at: Date | null;
      }[];
      expect(journalBack).toEqual({
        label: "Journal",
        paths: ["/journal", "/journal/**"],
        position: 1,
        removed_at: null,
      });
    });
  });

  test("publishing without a sections key marks every stored section removed", async () => {
    await withDatabase("section-absent", async (sql) => {
      await publish(sql, definitions);

      // An absent key is an empty set, not "leave the sections alone": the
      // publish is the whole truth for the site.
      const summary = await publish(sql, {
        blocks: definitions.blocks,
        pageTypes: definitions.pageTypes,
        slots: definitions.slots,
      });

      expect(summary).toMatchObject({ sections: 0, removedSections: 2 });
      expect(summary.changed).toBe(true);

      const rows = (await sql`
        SELECT removed_at FROM cms_page_sections ORDER BY name
      `) as { removed_at: Date | null }[];
      expect(rows.map((row) => row.removed_at !== null)).toEqual([true, true]);
    });
  });

  test("a page type and a slot a deploy drops are marked removed; a re-add clears them and a change rewrites the slot", async () => {
    await withDatabase("removed-others", async (sql) => {
      await publish(sql, definitions);

      // Drop the page type but keep both slots.
      const noPageTypes: SiteDefinitions = {
        blocks: [hero, cta],
        pageTypes: [],
        slots: [slot("home.hero", hero), slot("home.cta", cta)],
      };
      const droppedPageType = await publish(sql, noPageTypes);
      expect(droppedPageType.removedPageTypes).toBe(1);
      expect(droppedPageType.removedSlots).toBe(0);
      const [landingRemoved] = await sql`
        SELECT removed_at FROM cms_page_types WHERE name = 'landing'
      `;
      expect(landingRemoved?.removed_at).not.toBeNull();

      // Point home.cta at a different block and relabel it: its row is rewritten.
      const changedSlot = slot("home.cta", hero, { label: "Hero again" });
      const changed = await publish(sql, {
        blocks: [hero, cta],
        pageTypes: [],
        slots: [slot("home.hero", hero), changedSlot],
      });
      expect(changed.changed).toBe(true);
      const [ctaSlot] = await sql`
        SELECT block_name, label FROM cms_slots WHERE name = 'home.cta'
      `;
      expect(ctaSlot).toMatchObject({
        block_name: "hero",
        label: "Hero again",
      });

      // Re-add the page type and drop home.cta: one is cleared, the other removed.
      const readded = await publish(sql, {
        ...definitions,
        slots: [slot("home.hero", hero)],
      });
      expect(readded.changed).toBe(true);
      expect(readded.removedSlots).toBe(1);
      const [landingBack] = await sql`
        SELECT removed_at FROM cms_page_types WHERE name = 'landing'
      `;
      expect(landingBack?.removed_at).toBeNull();
      const [ctaRemoved] = await sql`
        SELECT removed_at FROM cms_slots WHERE name = 'home.cta'
      `;
      expect(ctaRemoved?.removed_at).not.toBeNull();
    });
  });

  test("writes a page type's child rules and each slot's place in the config", async () => {
    await withDatabase("children", async (sql) => {
      const post = pageType("post", { allowedBlocks: [hero] });
      const blog = pageType("blog", {
        allowedBlocks: [hero],
        children: { allowed: [post], order: "newest" },
      });
      await publish(sql, {
        blocks: [hero, cta],
        pageTypes: [post, blog],
        slots: [slot("site.footer", cta), slot("site.header", hero)],
      });

      const types = await sql`
        SELECT name, children FROM cms_page_types ORDER BY name
      `;
      expect(types).toEqual([
        { name: "blog", children: { allowed: ["post"], order: "newest" } },
        { name: "post", children: null },
      ]);
      const slots = await sql`
        SELECT name, position FROM cms_slots ORDER BY position
      `;
      expect(slots).toEqual([
        { name: "site.footer", position: 0 },
        { name: "site.header", position: 1 },
      ]);

      // Swapping the slots in the config rewrites their positions.
      const swapped = await publish(sql, {
        blocks: [hero, cta],
        pageTypes: [post, blog],
        slots: [slot("site.header", hero), slot("site.footer", cta)],
      });
      expect(swapped.changed).toBe(true);
      const [header] = await sql`
        SELECT position FROM cms_slots WHERE name = 'site.header'
      `;
      expect(header?.position).toBe(0);
    });
  });

  test("refuses a child page type the publish doesn't declare", async () => {
    await withDatabase("children-missing", async (sql) => {
      const blog = pageType("blog", {
        allowedBlocks: [hero],
        children: { allowed: ["post"] },
      });
      await expect(
        publish(sql, { blocks: [hero], pageTypes: [blog], slots: [] }),
      ).rejects.toThrow(
        'Page type "blog" allows "post" pages under it, but this publish doesn\'t declare a page type by that name',
      );
    });
  });

  test("a definition a deploy drops is marked removed, never deleted, and re-adding clears it", async () => {
    await withDatabase("removed", async (sql) => {
      await publish(sql, definitions);

      const withoutCta: SiteDefinitions = {
        blocks: [hero],
        pageTypes: [landingOnlyHero],
        slots: [slot("home.hero", hero)],
      };
      const removed = await publish(sql, withoutCta);

      expect(removed.removedBlocks).toBe(1);
      expect(removed.removedSlots).toBe(1);
      expect(removed.changed).toBe(true);

      const [ctaRow] = await sql`
        SELECT removed_at FROM cms_block_types WHERE name = 'cta'
      `;
      expect(ctaRow?.removed_at).not.toBeNull();
      const firstRemovedAt = ctaRow?.removed_at;

      // A second deploy still without cta leaves the original timestamp alone.
      const removedAgain = await publish(sql, withoutCta);
      expect(removedAgain.changed).toBe(false);
      const [ctaAgain] = await sql`
        SELECT removed_at FROM cms_block_types WHERE name = 'cta'
      `;
      expect(ctaAgain?.removed_at).toEqual(firstRemovedAt);

      // Re-adding it clears removed_at.
      const readded = await publish(sql, definitions);
      expect(readded.changed).toBe(true);
      const [ctaReadded] = await sql`
        SELECT removed_at FROM cms_block_types WHERE name = 'cta'
      `;
      expect(ctaReadded?.removed_at).toBeNull();
    });
  });

  test("stops with a clear message when the CMS isn't set up", async () => {
    const temp = await createTempDatabase("publish-unset");

    try {
      const sql = temp.open();
      try {
        await publish(sql, definitions);
        throw new Error("expected publish to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(CmsNotSetUpError);
        expect((error as Error).message).toMatch(/isn't set up/);
        expect((error as Error).message).toContain("cms_meta");
      }
    } finally {
      await temp.drop();
    }
  });

  test("stops with both versions named when the contract versions differ", async () => {
    await withDatabase("mismatch", async (sql) => {
      await sql`UPDATE cms_meta SET contract_version = '0.0.1' WHERE id = 1`;

      try {
        await publish(sql, definitions);
        throw new Error("expected publish to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(ContractVersionMismatchError);
        expect((error as Error).message).toContain("0.0.1");
        expect((error as Error).message).toMatch(/mismatch/i);
      }
    });
  });

  test("writes collections and a page type's own fields, and marks a dropped collection removed", async () => {
    await withDatabase("collections", async (sql) => {
      const people = collection("people", {
        fields: { name: text(), role: text({ required: false }) },
      });
      const events = collection("events", {
        fields: {
          title: text(),
          start: date({ time: true }),
          speaker: ref("people", { required: false }),
        },
        order: { field: "start" },
      });
      const article = pageType("article", {
        allowedBlocks: [hero],
        fields: {
          kind: select({ options: ["news", "guide"] }),
          author: ref("people"),
        },
      });
      const site: SiteDefinitions = {
        blocks: [hero],
        pageTypes: [article],
        slots: [],
        collections: [people, events],
      };

      const first = await publish(sql, site);
      expect(first).toMatchObject({
        collections: 2,
        removedCollections: 0,
        changed: true,
      });

      const rows = (await sql`
        SELECT name, label, title_field, order_field, order_direction,
               fields, removed_at
        FROM cms_collections ORDER BY name
      `) as {
        name: string;
        label: string;
        title_field: string;
        order_field: string | null;
        order_direction: string;
        fields: { name: string; kind: string; collection?: string }[];
        removed_at: Date | null;
      }[];
      expect(rows.map(({ fields: _fields, ...row }) => row)).toEqual([
        {
          name: "events",
          label: "Events",
          title_field: "title",
          order_field: "start",
          order_direction: "asc",
          removed_at: null,
        },
        {
          name: "people",
          label: "People",
          title_field: "name",
          order_field: null,
          order_direction: "asc",
          removed_at: null,
        },
      ]);
      expect(rows[0].fields[2]).toMatchObject({
        name: "speaker",
        kind: "ref",
        collection: "people",
      });

      const [pageTypeRow] = (await sql`
        SELECT fields, fields_json_schema FROM cms_page_types WHERE name = 'article'
      `) as { fields: { name: string }[]; fields_json_schema: unknown }[];
      expect(pageTypeRow.fields.map(({ name }) => name)).toEqual([
        "kind",
        "author",
      ]);
      expect(pageTypeRow.fields_json_schema).toMatchObject({ type: "object" });

      expect((await publish(sql, site)).changed).toBe(false);

      const dropped = await publish(sql, {
        ...site,
        pageTypes: [],
        collections: [people],
      });
      expect(dropped.removedCollections).toBe(1);
      const [removed] = (await sql`
        SELECT removed_at FROM cms_collections WHERE name = 'events'
      `) as { removed_at: Date | null }[];
      expect(removed.removed_at).not.toBeNull();
    });
  });

  test("refuses a ref to a collection the publish doesn't declare", async () => {
    await withDatabase("dangling-ref", async (sql) => {
      const faqBlock = block(
        "faq",
        { label: "FAQ" },
        { questions: ref("faqs", { many: true }) },
      );
      await expect(
        publish(sql, { blocks: [faqBlock], pageTypes: [], slots: [] }),
      ).rejects.toThrow(
        'Block "faq" has a ref to collection "faqs", which this publish doesn\'t declare',
      );
    });
  });

  test("writes menus in declaration order, rewrites a changed one and marks a dropped one removed", async () => {
    await withDatabase("menus", async (sql) => {
      const site: SiteDefinitions = {
        blocks: [],
        pageTypes: [],
        slots: [],
        menus: [
          menu("header", { label: "Top menu", depth: 2, max: 8 }),
          menu("footer", { help: "Columns of links", depth: 3 }),
        ],
      };

      const first = await publish(sql, site);
      expect(first).toMatchObject({ menus: 2, removedMenus: 0, changed: true });

      const readMenus = async () =>
        (await sql`
          SELECT name, label, help, depth, max_items, position, removed_at
          FROM cms_menus ORDER BY name
        `) as {
          name: string;
          label: string | null;
          help: string | null;
          depth: number;
          max_items: number | null;
          position: number;
          removed_at: Date | null;
        }[];
      expect(await readMenus()).toEqual([
        {
          name: "footer",
          label: null,
          help: "Columns of links",
          depth: 3,
          max_items: null,
          position: 1,
          removed_at: null,
        },
        {
          name: "header",
          label: "Top menu",
          help: null,
          depth: 2,
          max_items: 8,
          position: 0,
          removed_at: null,
        },
      ]);

      const unchanged = await publish(sql, site);
      expect(unchanged.changed).toBe(false);
      expect(unchanged.contentVersion).toBe(first.contentVersion);

      // Reordered, and the header's cap raised: both rewrite their rows.
      const reordered = await publish(sql, {
        ...site,
        menus: [
          menu("footer", { help: "Columns of links", depth: 3 }),
          menu("header", { label: "Top menu", depth: 2, max: 12 }),
        ],
      });
      expect(reordered.changed).toBe(true);
      expect(reordered.contentVersion).toBe(first.contentVersion + 1);
      expect(
        (await readMenus()).map(({ name, position, max_items }) => ({
          name,
          position,
          max_items,
        })),
      ).toEqual([
        { name: "footer", position: 0, max_items: null },
        { name: "header", position: 1, max_items: 12 },
      ]);

      // Descriptions are off until a menu declares them, and a publish that
      // turns them on or off rewrites the row.
      const readDescriptions = async () =>
        (await sql`
          SELECT name, descriptions FROM cms_menus ORDER BY name
        `) as { name: string; descriptions: boolean }[];
      expect(await readDescriptions()).toEqual([
        { name: "footer", descriptions: false },
        { name: "header", descriptions: false },
      ]);
      const described = {
        ...site,
        menus: [
          menu("footer", { help: "Columns of links", depth: 3 }),
          menu("header", {
            label: "Top menu",
            depth: 2,
            max: 12,
            descriptions: true,
          }),
        ],
      };
      expect((await publish(sql, described)).changed).toBe(true);
      expect(await readDescriptions()).toEqual([
        { name: "footer", descriptions: false },
        { name: "header", descriptions: true },
      ]);
      expect((await publish(sql, described)).changed).toBe(false);

      // A site that stops declaring menus marks them removed, never deletes.
      const dropped = await publish(sql, { ...site, menus: undefined });
      expect(dropped).toMatchObject({
        menus: 0,
        removedMenus: 2,
        changed: true,
      });
      expect((await readMenus()).every((row) => row.removed_at !== null)).toBe(
        true,
      );

      const readded = await publish(sql, site);
      expect(readded.changed).toBe(true);
      expect((await readMenus()).every((row) => row.removed_at === null)).toBe(
        true,
      );
    });
  });

  test("refuses two menus with one name", async () => {
    await withDatabase("duplicate-menu", async (sql) => {
      await expect(
        publish(sql, {
          blocks: [],
          pageTypes: [],
          slots: [],
          menus: [menu("header"), menu("header", { depth: 1 })],
        }),
      ).rejects.toThrow('Duplicate menu "header" in this publish');
    });
  });

  test("writes sidebar links in order, replaces a changed list and clears a dropped one", async () => {
    await withDatabase("sidebar-links", async (sql) => {
      const site: SiteDefinitions = {
        blocks: [],
        pageTypes: [],
        slots: [],
        sidebarLinks: [
          sidebarLink({
            label: "Editors",
            href: "/admin/editors",
            icon: "users",
          }),
          sidebarLink({ label: "Your account", href: "/account" }),
        ],
      };
      const readLinks = async () =>
        await sql`
          SELECT position, label, href, icon
          FROM cms_sidebar_links ORDER BY position
        `;

      const first = await publish(sql, site);
      expect(first).toMatchObject({ sidebarLinks: 2, changed: true });
      expect(await readLinks()).toEqual([
        {
          position: 0,
          label: "Editors",
          href: "/admin/editors",
          icon: "users",
        },
        { position: 1, label: "Your account", href: "/account", icon: "link" },
      ]);

      const unchanged = await publish(sql, site);
      expect(unchanged.changed).toBe(false);
      expect(unchanged.contentVersion).toBe(first.contentVersion);

      // Reordered: the stored list follows, and the sidebar's cache with it.
      const reordered = await publish(sql, {
        ...site,
        sidebarLinks: [...(site.sidebarLinks ?? [])].reverse(),
      });
      expect(reordered.changed).toBe(true);
      expect(reordered.contentVersion).toBe(first.contentVersion + 1);
      expect(
        ((await readLinks()) as { label: string }[]).map(({ label }) => label),
      ).toEqual(["Your account", "Editors"]);

      // A site that stops declaring them has none.
      const dropped = await publish(sql, { ...site, sidebarLinks: undefined });
      expect(dropped).toMatchObject({ sidebarLinks: 0, changed: true });
      expect(await readLinks()).toEqual([]);
    });
  });
});
