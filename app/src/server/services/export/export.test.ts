import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { applyExport } from "@alexpricedev/billet-cms/cli/pull";
import {
  CONTRACT_VERSION,
  type MediaVariant,
} from "@alexpricedev/billet-cms/contract";
import { block, image, text } from "@alexpricedev/billet-cms/fields";
import type { SQL } from "bun";
import {
  seedBlockType,
  seedMenu,
  seedPageType,
  seedSlot,
} from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";
import { jsonbValue } from "../../utils/sql";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
  closeDatabase: async () => {},
}));

import { db } from "../database";
import { buildExport } from "./export";
import {
  createExportToken,
  createExportTokenNonce,
  ExportTokenLabelError,
  hashExportTokenNonce,
  listExportTokens,
  MAX_EXPORT_TOKEN_LABEL_LENGTH,
  revokeExportToken,
  verifyExportToken,
} from "./tokens";

/**
 * Create with a fresh nonce, failing loudly rather than narrowing at every
 * call site. Tests about the nonce itself call `createExportToken` directly.
 */
const create = async (label: string, actorId: string) => {
  const created = await createExportToken({
    label,
    nonce: createExportTokenNonce(),
    actorId,
  });
  if (!created.ok) {
    throw new Error(
      `createExportToken refused a fresh nonce: ${created.reason}`,
    );
  }
  return created;
};

const hero = block(
  "hero",
  { label: "Hero" },
  { heading: text({ max: 80 }), photo: image() },
  () => null,
);

interface Inserted {
  slotId: string;
  pageId: string;
  mediaId: string;
  publishedSlotRevision: string;
  draftSlotRevision: string;
  publishedPageRevision: string;
  draftPageRevision: string;
}

const VARIANT: MediaVariant = {
  width: 960,
  height: 540,
  webpKey: "media/x/960.webp",
  webpUrl: "https://bucket.example/media/x/960.webp",
  fallbackKey: "media/x/960.jpg",
  fallbackUrl: "https://bucket.example/media/x/960.jpg",
};

const seed = async (actorId: string): Promise<Inserted> => {
  await seedBlockType(db, hero);
  await seedPageType(db, {
    kind: "pageType",
    name: "landing",
    allowedBlocks: [hero],
    requiredBlocks: [],
    limits: { hero: { max: 1 } },
  });
  const slotId = await seedSlot(db, {
    name: "home.hero",
    blockName: "hero",
  });

  const mediaRows = (await db`
    INSERT INTO cms_media
      (object_key, content_type, byte_size, width, height, alt, variants)
    VALUES (
      'media/x/original.webp', 'image/webp', 1234, 1920, 1080, 'A field',
      ${jsonbValue([VARIANT])}
    )
    RETURNING id
  `) as { id: string }[];
  const mediaId = mediaRows[0].id;

  const content = {
    heading: "Hello",
    photo: { mediaId, alt: "Override alt" },
  };

  const insertRevision = async (
    targetType: "page" | "slot",
    targetId: string,
    body: Record<string, unknown>,
  ): Promise<string> => {
    const rows = (await db`
      INSERT INTO cms_revisions (target_type, target_id, content, created_by)
      VALUES (${targetType}, ${targetId}, ${jsonbValue(body)}, ${actorId})
      RETURNING id
    `) as { id: string }[];
    return rows[0].id;
  };

  const publishedSlotRevision = await insertRevision("slot", slotId, content);
  const draftSlotRevision = await insertRevision("slot", slotId, {
    heading: "Draft change",
    photo: { mediaId },
  });
  await db`
    UPDATE cms_slots SET published_revision_id = ${publishedSlotRevision}
    WHERE id = ${slotId}
  `;

  const pageRows = (await db`
    INSERT INTO cms_pages
      (page_type, url, title, seo_description, social_image_id)
    VALUES ('landing', '/about', 'About', 'About us', ${mediaId})
    RETURNING id
  `) as { id: string }[];
  const pageId = pageRows[0].id;
  const publishedPageRevision = await insertRevision("page", pageId, {
    blocks: [{ type: "hero", heading: "About", photo: { mediaId } }],
  });
  const draftPageRevision = await insertRevision("page", pageId, {
    blocks: [{ type: "hero", heading: "Draft about" }],
  });
  await db`
    UPDATE cms_pages SET published_revision_id = ${publishedPageRevision}
    WHERE id = ${pageId}
  `;

  // A page that only ever had drafts: no published revision, so it must not
  // appear in the export at all.
  await db`
    INSERT INTO cms_pages (page_type, url, title)
    VALUES ('landing', '/never-published', 'Never published')
  `;

  await db`
    INSERT INTO cms_redirects (from_path, to_page_id)
    VALUES ('/old-about', ${pageId})
  `;

  // A file the library holds, linked or not: the library travels whole, since
  // a link names a file by id and a pulled draft may name any of them.
  await db`
    INSERT INTO cms_files (name, filename, content_type, byte_size,
      content_sha256, object_key, url, version)
    VALUES ('Price list', 'price-list.pdf', 'application/pdf', 2048,
      ${"c".repeat(64)}, 'files/x/3/price-list.pdf',
      'https://bucket.example/files/x/3/price-list.pdf', 3)
  `;

  // Videos are exported on the same terms, captions and all.
  await db`
    INSERT INTO cms_videos (name, filename, content_type, byte_size,
      content_sha256, object_key, url, width, height, duration_seconds,
      captions_key, captions_url, captions_language, captions_label,
      captions_version)
    VALUES ('Demo', 'demo.mp4', 'video/mp4', 4096, ${"d".repeat(64)},
      'videos/x/1/demo.mp4', 'https://bucket.example/videos/x/1/demo.mp4',
      1920, 1080, 61.5, 'videos/x/captions/1/en.vtt',
      'https://bucket.example/videos/x/captions/1/en.vtt', 'en', 'English', 3)
  `;

  return {
    slotId,
    pageId,
    mediaId,
    publishedSlotRevision,
    draftSlotRevision,
    publishedPageRevision,
    draftPageRevision,
  };
};

describe("export document", () => {
  let actorId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    actorId = (await seedIdentity(db, "editor@example.com")).id;
  });

  test("carries published content only", async () => {
    const ids = await seed(actorId);
    const document = await buildExport();

    // Envelope.
    expect(document.format).toBe("billet-cms/export");
    expect(document.version).toBe(6);
    // The constant, not a literal: the assertion is that the export stamps the
    // contract it was written against, and pinning the number here only means
    // a bump fails a test about something else.
    expect(document.contractVersion).toBe(CONTRACT_VERSION);
    // The keys are exactly the scope guarantee: there is nowhere for a draft,
    // a user, a session or a token to hide.
    expect(Object.keys(document).sort()).toEqual([
      "contentVersion",
      "contractVersion",
      "exportedAt",
      "files",
      "format",
      "media",
      "menus",
      "pages",
      "records",
      "redirects",
      "revisions",
      "slots",
      "tags",
      "version",
      "videos",
    ]);

    // Only the published page, not the draft-only one.
    expect(document.pages.map((page) => page.url)).toEqual(["/about"]);
    expect(document.pages[0].publishedRevisionId).toBe(
      ids.publishedPageRevision,
    );
    // The social image travels as the media id the plugin resolves on the site.
    expect(document.pages[0].socialImageId).toBe(ids.mediaId);

    // Only the published slot.
    expect(document.slots.map((slot) => slot.name)).toEqual(["home.hero"]);
    expect(document.slots[0].publishedRevisionId).toBe(
      ids.publishedSlotRevision,
    );

    // Revisions are exactly the two published ones: no draft leaked.
    const revisionIds = document.revisions
      .map((revision) => revision.id)
      .sort();
    expect(revisionIds).toEqual(
      [ids.publishedPageRevision, ids.publishedSlotRevision].sort(),
    );
    expect(revisionIds).not.toContain(ids.draftSlotRevision);
    expect(revisionIds).not.toContain(ids.draftPageRevision);

    // The redirect and the media row ride along; images keep their bucket URLs.
    expect(document.redirects.map((redirect) => redirect.fromPath)).toEqual([
      "/old-about",
    ]);
    expect(document.media).toHaveLength(1);
    expect(document.media[0].variants[0].fallbackUrl).toBe(
      "https://bucket.example/media/x/960.jpg",
    );

    // Files ride along with their version and their bucket URL.
    expect(document.files).toEqual([
      expect.objectContaining({
        name: "Price list",
        filename: "price-list.pdf",
        byteSize: 2048,
        version: 3,
        url: "https://bucket.example/files/x/3/price-list.pdf",
      }),
    ]);
    expect(document.videos).toEqual([
      expect.objectContaining({
        name: "Demo",
        url: "https://bucket.example/videos/x/1/demo.mp4",
        width: 1920,
        height: 1080,
        durationSeconds: 61.5,
        captions: {
          objectKey: "videos/x/captions/1/en.vtt",
          url: "https://bucket.example/videos/x/captions/1/en.vtt",
          language: "en",
          label: "English",
        },
        captionsVersion: 3,
      }),
    ]);
  });

  test("leaves out a redirect to a page that is off the site", async () => {
    const ids = await seed(actorId);
    await db`
      UPDATE cms_pages SET published_revision_id = NULL WHERE id = ${ids.pageId}
    `;
    const document = await buildExport();
    expect(document.pages).toEqual([]);
    expect(document.redirects).toEqual([]);
  });

  test("carries published records and their revisions, never a draft record", async () => {
    const rows = (await db`
      INSERT INTO cms_records (collection, title, position)
      VALUES ('faqs', 'Live?', 1), ('faqs', 'Draft?', 2)
      RETURNING id, title
    `) as { id: string; title: string }[];
    const live = rows.find((row) => row.title === "Live?") as { id: string };
    const draft = rows.find((row) => row.title === "Draft?") as { id: string };
    const published = (await db`
      INSERT INTO cms_revisions (target_type, target_id, content)
      VALUES ('record', ${live.id}, ${jsonbValue({ question: "Live?" })})
      RETURNING id
    `) as { id: string }[];
    await db`
      INSERT INTO cms_revisions (target_type, target_id, content)
      VALUES ('record', ${draft.id}, ${jsonbValue({ question: "Draft?" })})
    `;
    await db`
      UPDATE cms_records SET published_revision_id = ${published[0].id}
      WHERE id = ${live.id}
    `;

    const document = await buildExport();

    expect(document.records.map((record) => record.title)).toEqual(["Live?"]);
    expect(document.records[0].publishedRevisionId).toBe(published[0].id);
    expect(document.revisions.map((revision) => revision.id)).toEqual([
      published[0].id,
    ]);
  });

  test("carries published menus and their revisions, never a draft menu", async () => {
    const headerId = await seedMenu(db, {
      name: "header",
      label: "Header",
      depth: 2,
      max: 8,
      position: 0,
    });
    const footerId = await seedMenu(db, { name: "footer", position: 1 });
    // A menu a deploy stopped declaring, still published: it travels with its
    // removed_at, as the site's reader needs the row to stay unread.
    const oldId = await seedMenu(db, {
      name: "old",
      position: 2,
      removed: true,
    });

    const publish = async (menuId: string, label: string) => {
      const rows = (await db`
        INSERT INTO cms_revisions (target_type, target_id, content)
        VALUES ('menu', ${menuId}, ${jsonbValue({
          items: [{ label, link: { type: "url", url: "/contact" } }],
        })})
        RETURNING id
      `) as { id: string }[];
      await db`
        UPDATE cms_menus SET published_revision_id = ${rows[0].id}
        WHERE id = ${menuId}
      `;
      return rows[0].id;
    };
    const headerRevision = await publish(headerId, "Contact");
    const oldRevision = await publish(oldId, "Gone");
    // The footer only ever had a draft.
    await db`
      INSERT INTO cms_revisions (target_type, target_id, content)
      VALUES ('menu', ${footerId}, ${jsonbValue({ items: [] })})
    `;

    const document = await buildExport();

    expect(document.menus.map((menu) => menu.name)).toEqual(["header", "old"]);
    expect(document.menus[0]).toMatchObject({
      id: headerId,
      label: "Header",
      depth: 2,
      maxItems: 8,
      position: 0,
      removedAt: null,
      publishedRevisionId: headerRevision,
    });
    expect(document.menus[1].removedAt).not.toBeNull();
    expect(document.revisions.map((revision) => revision.id).sort()).toEqual(
      [headerRevision, oldRevision].sort(),
    );
    expect(
      document.revisions.every((revision) => revision.targetType === "menu"),
    ).toBe(true);
  });

  // Export, then pull that document back over the same database: the menu rows
  // and their revisions come back exactly, ids and removed_at included.
  test("a menu survives an export and pull round trip", async () => {
    await seed(actorId);
    const menuId = await seedMenu(db, {
      name: "header",
      label: "Header",
      help: "The links across the top",
      depth: 3,
      max: 12,
      position: 1,
    });
    const removedId = await seedMenu(db, {
      name: "old",
      position: 2,
      removed: true,
    });
    for (const id of [menuId, removedId]) {
      const rows = (await db`
        INSERT INTO cms_revisions (target_type, target_id, content, created_by)
        VALUES ('menu', ${id}, ${jsonbValue({
          items: [
            {
              label: "Studio",
              children: [{ link: { type: "url", url: "https://example.com" } }],
            },
          ],
        })}, ${actorId})
        RETURNING id
      `) as { id: string }[];
      await db`
        UPDATE cms_menus SET published_revision_id = ${rows[0].id}
        WHERE id = ${id}
      `;
    }

    const readMenus = async () =>
      (await db`
        SELECT id, name, label, help, depth, max_items, position, removed_at,
               published_revision_id, created_at, updated_at
        FROM cms_menus ORDER BY position
      `) as Record<string, unknown>[];
    const readMenuRevisions = async () =>
      (await db`
        SELECT id, target_id, content, created_by, created_at
        FROM cms_revisions WHERE target_type = 'menu' ORDER BY id
      `) as Record<string, unknown>[];

    const menusBefore = await readMenus();
    const revisionsBefore = await readMenuRevisions();
    const exported = await buildExport();

    const summary = await applyExport(db, exported);
    expect(summary.menus).toBe(2);

    expect(await readMenus()).toEqual(menusBefore);
    expect(await readMenuRevisions()).toEqual(revisionsBefore);
    const again = await buildExport();
    expect(again.menus).toEqual(exported.menus);
    expect(again.revisions).toEqual(exported.revisions);
  });

  // The whole document is one snapshot: every read runs in a single read-only
  // REPEATABLE READ transaction, so a publish landing mid-read can't show
  // half-old, half-new content.
  test("reads the document in one read-only, repeatable-read transaction", async () => {
    await seed(actorId);

    let begins = 0;
    let isolation: string | undefined;
    let readOnly: string | undefined;
    const wrapped = new Proxy(connection, {
      get(target, property, receiver) {
        if (property === "begin") {
          return (options: string, fn: (tx: SQL) => Promise<unknown>) => {
            begins += 1;
            return target.begin(options, async (tx) => {
              const iso = (await tx.unsafe("SHOW transaction_isolation")) as {
                transaction_isolation: string;
              }[];
              const ro = (await tx.unsafe("SHOW transaction_read_only")) as {
                transaction_read_only: string;
              }[];
              isolation = iso[0].transaction_isolation;
              readOnly = ro[0].transaction_read_only;
              return fn(tx);
            });
          };
        }
        return Reflect.get(target, property, receiver);
      },
    }) as SQL;

    const document = await buildExport(wrapped);

    expect(begins).toBe(1);
    expect(isolation).toBe("repeatable read");
    expect(readOnly).toBe("on");
    expect(document.pages.map((page) => page.url)).toEqual(["/about"]);
  });

  // Without an ORDER BY, Postgres may return the revision rows in any order and
  // two exports of the same content would diff. The order is the id.
  test("orders the revisions by id, deterministically", async () => {
    const ids = await seed(actorId);

    const first = await buildExport();
    const second = await buildExport();
    const expected = [
      ids.publishedPageRevision,
      ids.publishedSlotRevision,
    ].sort();

    expect(first.revisions.map((revision) => revision.id)).toEqual(expected);
    expect(second.revisions.map((revision) => revision.id)).toEqual(expected);
  });

  test("exports no user, session or token rows", async () => {
    await seed(actorId);
    await create("laptop", actorId);

    const document = await buildExport();
    const json = JSON.stringify(document);
    // Secrets of the CMS's auth surface never appear, by key or by value.
    expect(json).not.toContain("cms_sessions");
    expect(json).not.toContain("cms_export_tokens");
    expect(json).not.toContain("editor@example.com");
  });
});

describe("export tokens", () => {
  let actorId: string;

  beforeEach(async () => {
    await cleanupTestData(db);
    actorId = (await seedIdentity(db, "editor@example.com")).id;
  });

  test("creates a token, returns the raw value once, and stores only its hash", async () => {
    const created = await create("Alex's laptop", actorId);
    expect(created.rawToken).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(created.token.label).toBe("Alex's laptop");

    // The raw token never comes back from a read.
    const listed = await listExportTokens();
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.rawToken);

    // A created audit row names it.
    const audit = (await db`
      SELECT action FROM cms_audit ORDER BY created_at
    `) as { action: string }[];
    expect(audit.map((row) => row.action)).toEqual(["export_token.created"]);
  });

  test("verifies a live token, stamps last-used, and refuses a revoked one", async () => {
    const created = await create("laptop", actorId);

    const verified = await verifyExportToken(created.rawToken);
    expect(verified?.id).toBe(created.token.id);
    expect(verified?.lastUsedAt).not.toBeNull();

    const revoked = await revokeExportToken(created.token.id, actorId);
    expect(revoked.ok).toBe(true);

    expect(await verifyExportToken(created.rawToken)).toBeNull();
    // The row is retained so the audit keeps a name for it.
    const listed = await listExportTokens();
    expect(listed[0].revokedAt).not.toBeNull();
  });

  test("refuses an unknown token", async () => {
    expect(await verifyExportToken("not-a-real-token")).toBeNull();
  });

  test("refuses an empty or over-long label before writing", async () => {
    await expect(
      createExportToken({
        label: "   ",
        nonce: createExportTokenNonce(),
        actorId,
      }),
    ).rejects.toBeInstanceOf(ExportTokenLabelError);
    await expect(
      createExportToken({
        label: "x".repeat(MAX_EXPORT_TOKEN_LABEL_LENGTH + 1),
        nonce: createExportTokenNonce(),
        actorId,
      }),
    ).rejects.toBeInstanceOf(ExportTokenLabelError);

    // A label of exactly the limit is fine, and nothing was written by the
    // refusals above.
    const allowed = await create(
      "x".repeat(MAX_EXPORT_TOKEN_LABEL_LENGTH),
      actorId,
    );
    expect(allowed.token.label).toHaveLength(MAX_EXPORT_TOKEN_LABEL_LENGTH);
    expect(await listExportTokens()).toHaveLength(1);
  });

  // Migration 022's column and index. The service catches the violation by the
  // index name, so the name is part of the contract between the two.
  test("stores the nonce's HMAC in a uniquely indexed column", async () => {
    const nonce = createExportTokenNonce();
    await createExportToken({ label: "laptop", nonce, actorId });

    const columns = (await db`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'cms_export_tokens'
    `) as { column_name: string }[];
    expect(columns.map((column) => column.column_name)).toContain(
      "create_nonce_hash",
    );

    const indexes = (await db`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'cms_export_tokens'
    `) as { indexname: string }[];
    expect(indexes.map((index) => index.indexname)).toContain(
      "cms_export_tokens_create_nonce_hash_idx",
    );

    // The raw nonce is not stored; only its HMAC is.
    const rows = (await db`
      SELECT create_nonce_hash FROM cms_export_tokens
    `) as { create_nonce_hash: string }[];
    expect(rows[0].create_nonce_hash).toBe(hashExportTokenNonce(nonce));
    expect(JSON.stringify(rows)).not.toContain(nonce);
  });

  test("a replayed nonce creates nothing and writes no audit row", async () => {
    const nonce = createExportTokenNonce();
    const first = await createExportToken({ label: "first", nonce, actorId });
    expect(first.ok).toBe(true);

    const replay = await createExportToken({
      label: "second",
      nonce,
      actorId,
    });
    expect(replay).toEqual({ ok: false, reason: "nonce-used" });

    // Exactly the one token and one created-audit row from the first post.
    expect(await listExportTokens()).toHaveLength(1);
    expect((await listExportTokens())[0].label).toBe("first");
    const audit = (await db`
      SELECT action FROM cms_audit WHERE action = 'export_token.created'
    `) as { action: string }[];
    expect(audit).toHaveLength(1);
  });

  // A reload is a replay, but two requests can also arrive together. The unique
  // index settles that race; a pre-check SELECT would let both through.
  test("two concurrent creates with one nonce insert one row", async () => {
    const nonce = createExportTokenNonce();
    const results = await Promise.all([
      createExportToken({ label: "first", nonce, actorId }),
      createExportToken({ label: "second", nonce, actorId }),
    ]);

    const outcomes = results
      .map((result) => (result.ok ? "created" : result.reason))
      .sort();
    expect(outcomes).toEqual(["created", "nonce-used"]);
    expect(await listExportTokens()).toHaveLength(1);
  });

  test("refuses a missing or blank nonce before writing", async () => {
    expect(
      await createExportToken({ label: "laptop", nonce: "", actorId }),
    ).toEqual({ ok: false, reason: "nonce-missing" });
    expect(
      await createExportToken({ label: "laptop", nonce: "   ", actorId }),
    ).toEqual({ ok: false, reason: "nonce-missing" });

    expect(await listExportTokens()).toHaveLength(0);
  });
});

afterAll(async () => {
  await connection.end();
  mock.restore();
});
