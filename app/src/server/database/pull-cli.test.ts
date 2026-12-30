import { afterEach, describe, expect, test } from "bun:test";
import { PullRefusedError, pullFrom } from "@alexpricedev/billet-cms/cli/pull";
import {
  type CmsExport,
  CONTRACT_VERSION,
  EXPORT_FORMAT,
  EXPORT_FORMAT_VERSION,
} from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { createTempDatabase } from "../test-utils/migration-helpers";
import { runMigrations } from "./migrate";

/**
 * `cms:pull` against a real database and a stand-in CMS.
 *
 * The stand-in is a `Bun.serve` that answers `GET /export` with a fixed
 * document, so the test proves the two things the pull owns: it replaces local
 * content with what came back (not merges, not appends) and it refuses the two
 * conditions where running would be wrong — production, and a bad token.
 */
const document: CmsExport = {
  format: EXPORT_FORMAT,
  version: EXPORT_FORMAT_VERSION,
  contractVersion: CONTRACT_VERSION,
  contentVersion: 9,
  exportedAt: "2026-10-14T00:00:00.000Z",
  pages: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      pageType: "landing",
      url: "/pulled",
      title: "Pulled page",
      seoDescription: null,
      socialImageId: null,
      publishedRevisionId: "22222222-2222-4222-8222-222222222222",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-02T00:00:00.000Z",
    },
  ],
  slots: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      name: "home.hero",
      blockName: "hero",
      label: null,
      help: null,
      publishedRevisionId: "44444444-4444-4444-8444-444444444444",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-02T00:00:00.000Z",
    },
  ],
  menus: [
    {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      name: "header",
      label: "Header",
      help: null,
      depth: 2,
      maxItems: 8,
      descriptions: false,
      position: 0,
      removedAt: null,
      publishedRevisionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-02T00:00:00.000Z",
    },
    {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      name: "old",
      label: null,
      help: null,
      depth: 1,
      maxItems: null,
      descriptions: false,
      position: 1,
      removedAt: "2026-10-03T00:00:00.000Z",
      publishedRevisionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-03T00:00:00.000Z",
    },
  ],
  records: [
    {
      id: "77777777-7777-4777-8777-777777777777",
      collection: "faqs",
      title: "Pulled question?",
      position: 1,
      publishedRevisionId: "88888888-8888-4888-8888-888888888888",
      createdBy: null,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-02T00:00:00.000Z",
    },
  ],
  tags: [
    {
      id: "99999999-9999-4999-8999-999999999999",
      slug: "planning",
      label: "Planning",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-02T00:00:00.000Z",
    },
  ],
  revisions: [
    {
      id: "88888888-8888-4888-8888-888888888888",
      targetType: "record",
      targetId: "77777777-7777-4777-8777-777777777777",
      content: { question: "Pulled question?" },
      createdBy: null,
      createdAt: "2026-10-02T00:00:00.000Z",
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      targetType: "page",
      targetId: "11111111-1111-4111-8111-111111111111",
      content: { blocks: [{ type: "hero", heading: "From production" }] },
      createdBy: null,
      createdAt: "2026-10-02T00:00:00.000Z",
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      targetType: "slot",
      targetId: "33333333-3333-4333-8333-333333333333",
      content: { heading: "Pulled hero" },
      createdBy: null,
      createdAt: "2026-10-02T00:00:00.000Z",
    },
    {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      targetType: "menu",
      targetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      content: {
        items: [
          {
            label: "Contact",
            link: { type: "url", url: "/contact" },
          },
        ],
      },
      createdBy: null,
      createdAt: "2026-10-02T00:00:00.000Z",
    },
    {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      targetType: "menu",
      targetId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      content: { items: [] },
      createdBy: null,
      createdAt: "2026-10-03T00:00:00.000Z",
    },
  ],
  redirects: [
    {
      id: "55555555-5555-4555-8555-555555555555",
      fromPath: "/pulled-old",
      toPageId: "11111111-1111-4111-8111-111111111111",
      createdAt: "2026-10-02T00:00:00.000Z",
    },
  ],
  media: [
    {
      id: "66666666-6666-4666-8666-666666666666",
      objectKey: "media/x/original.webp",
      contentType: "image/webp",
      byteSize: 1234,
      width: 1920,
      height: 1080,
      alt: "A field",
      focalX: 0.5,
      focalY: 0.5,
      variants: [
        {
          width: 960,
          height: 540,
          webpKey: "media/x/960.webp",
          webpUrl: "https://bucket.example/media/x/960.webp",
          fallbackKey: "media/x/960.jpg",
          fallbackUrl: "https://bucket.example/media/x/960.jpg",
        },
      ],
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  ],
  files: [
    {
      id: "77777777-7777-4777-8777-777777777777",
      name: "Annual report",
      filename: "annual-report.pdf",
      contentType: "application/pdf",
      byteSize: 2048,
      contentSha256: "a".repeat(64),
      objectKey:
        "files/77777777-7777-4777-8777-777777777777/2/annual-report.pdf",
      url: "https://bucket.example/files/77777777-7777-4777-8777-777777777777/2/annual-report.pdf",
      version: 2,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-03T00:00:00.000Z",
    },
  ],
  videos: [
    {
      id: "88888888-8888-4888-8888-888888888888",
      name: "Demo",
      filename: "demo.mp4",
      contentType: "video/mp4",
      byteSize: 4096,
      contentSha256: "c".repeat(64),
      objectKey: "videos/88888888-8888-4888-8888-888888888888/1/demo.mp4",
      url: "https://bucket.example/videos/demo.mp4",
      version: 1,
      width: 1920,
      height: 1080,
      durationSeconds: 61.5,
      captions: {
        objectKey:
          "videos/88888888-8888-4888-8888-888888888888/captions/1/en.vtt",
        url: "https://bucket.example/videos/en.vtt",
        language: "en",
        label: "English",
      },
      captionsVersion: 3,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-03T00:00:00.000Z",
    },
  ],
};

const servers: ReturnType<typeof Bun.serve>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

/** A stand-in CMS: /export requires the token and answers with `body`. */
const startCms = (body: unknown, token = "good-token"): string => {
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== "/export") {
        return new Response("Not found", { status: 404 });
      }
      if (req.headers.get("authorization") !== `Bearer ${token}`) {
        return Response.json(
          { error: { code: "invalid_token" } },
          {
            status: 401,
          },
        );
      }
      return Response.json(body);
    },
  });
  servers.push(server);
  return `http://localhost:${server.port}`;
};

/** A local-only page, so a failed pull has something it should not have lost. */
const seedLocalRows = async (sql: SQL): Promise<void> => {
  await sql`
    INSERT INTO cms_pages (page_type, url, title)
    VALUES ('landing', '/local-only', 'Local only')
  `;
};

/** The local page URLs, in order. */
const localPageUrls = async (sql: SQL): Promise<string[]> => {
  const rows = (await sql`SELECT url FROM cms_pages ORDER BY url`) as {
    url: string;
  }[];
  return rows.map((row) => row.url);
};

/** The local `cms_meta.content_version`. */
const localContentVersion = async (sql: SQL): Promise<number> => {
  const rows = (await sql`
    SELECT content_version FROM cms_meta WHERE id = 1
  `) as { content_version: number | string }[];
  return Number(rows[0].content_version);
};

describe("cms:pull", () => {
  test("replaces local content with the export, and keeps production image URLs", async () => {
    const temp = await createTempDatabase("pull");
    try {
      const sql = temp.open();
      await runMigrations(sql);

      // Content that must be gone after the pull: a page, a menu and a media
      // row the export does not mention.
      await sql`
        INSERT INTO cms_pages (page_type, url, title)
        VALUES ('landing', '/local-only', 'Local only')
      `;
      await sql`
        INSERT INTO cms_menus (name, depth) VALUES ('local-only', 1)
      `;
      await sql`
        INSERT INTO cms_media (object_key, content_type, byte_size, width,
          height, alt, variants)
        VALUES ('local/original.webp', 'image/webp', 10, 10, 10, 'Local',
          '[]'::jsonb)
      `;
      await sql`
        INSERT INTO cms_tags (slug, label) VALUES ('local-only', 'Local only')
      `;
      await sql`
        INSERT INTO cms_files (name, filename, content_type, byte_size,
          content_sha256, object_key, url)
        VALUES ('Local', 'local.pdf', 'application/pdf', 10, ${"b".repeat(64)},
          'files/local/1/local.pdf', 'http://local/local.pdf')
      `;
      const before = (await sql`
        SELECT content_version FROM cms_meta WHERE id = 1
      `) as { content_version: number }[];

      const from = startCms(document);
      const summary = await pullFrom({
        from,
        token: "good-token",
        sql,
        fetchImpl: Bun.fetch,
      });

      expect(summary).toEqual({
        pages: 1,
        slots: 1,
        menus: 2,
        records: 1,
        tags: 1,
        revisions: 5,
        redirects: 1,
        media: 1,
        files: 1,
        videos: 1,
        contentVersion: Number(before[0].content_version) + 1,
      });

      // The local-only rows are gone; the pulled ones are present. A pull
      // replaces, it does not merge.
      const pages = (await sql`SELECT url FROM cms_pages`) as {
        url: string;
      }[];
      expect(pages.map((page) => page.url)).toEqual(["/pulled"]);

      const slots = (await sql`SELECT name FROM cms_slots`) as {
        name: string;
      }[];
      expect(slots.map((slot) => slot.name)).toEqual(["home.hero"]);

      // The menus came across with their ids, settings and removed_at, each
      // pointing at its published revision.
      const menus = (await sql`
        SELECT id, name, label, depth, max_items, position, removed_at,
               published_revision_id
        FROM cms_menus ORDER BY position
      `) as Record<string, unknown>[];
      expect(menus).toEqual([
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          name: "header",
          label: "Header",
          depth: 2,
          max_items: 8,
          position: 0,
          removed_at: null,
          published_revision_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        },
        {
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          name: "old",
          label: null,
          depth: 1,
          max_items: null,
          position: 1,
          removed_at: new Date("2026-10-03T00:00:00.000Z"),
          published_revision_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        },
      ]);
      const menuRevisions = (await sql`
        SELECT id, target_id, content FROM cms_revisions
        WHERE target_type = 'menu' ORDER BY id
      `) as Record<string, unknown>[];
      expect(menuRevisions).toEqual([
        {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          target_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          content: {
            items: [
              { label: "Contact", link: { type: "url", url: "/contact" } },
            ],
          },
        },
        {
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          target_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          content: { items: [] },
        },
      ]);

      // The published record came across, pointing at its revision.
      const records = (await sql`
        SELECT title, published_revision_id FROM cms_records
      `) as { title: string; published_revision_id: string }[];
      expect(records).toEqual([
        {
          title: "Pulled question?",
          published_revision_id: "88888888-8888-4888-8888-888888888888",
        },
      ]);

      // The tags came across with their ids, which records' tag fields hold.
      const tags = (await sql`SELECT id, slug FROM cms_tags`) as {
        id: string;
        slug: string;
      }[];
      expect(tags).toEqual([
        { id: "99999999-9999-4999-8999-999999999999", slug: "planning" },
      ]);

      // Images keep pointing at the production bucket.
      const media = (await sql`SELECT variants FROM cms_media`) as {
        variants: { fallbackUrl: string }[];
      }[];
      expect(media).toHaveLength(1);
      expect(media[0].variants[0].fallbackUrl).toBe(
        "https://bucket.example/media/x/960.jpg",
      );

      // Files keep their ids, which links hold, their version and their
      // production URL; the local-only one is gone.
      const files = (await sql`SELECT id, url, version FROM cms_files`) as {
        id: string;
        url: string;
        version: number;
      }[];
      expect(files).toEqual([
        {
          id: "77777777-7777-4777-8777-777777777777",
          url: "https://bucket.example/files/77777777-7777-4777-8777-777777777777/2/annual-report.pdf",
          version: 2,
        },
      ]);

      const videos = (await sql`
        SELECT id, url, width, height, duration_seconds, captions_url,
               captions_label, captions_version
        FROM cms_videos
      `) as Record<string, unknown>[];
      expect(videos).toEqual([
        {
          id: "88888888-8888-4888-8888-888888888888",
          url: "https://bucket.example/videos/demo.mp4",
          width: 1920,
          height: 1080,
          duration_seconds: 61.5,
          captions_url: "https://bucket.example/videos/en.vtt",
          captions_label: "English",
          captions_version: 3,
        },
      ]);

      // The redirect came across.
      const redirects = (await sql`SELECT from_path FROM cms_redirects`) as {
        from_path: string;
      }[];
      expect(redirects.map((redirect) => redirect.from_path)).toEqual([
        "/pulled-old",
      ]);
    } finally {
      await temp.drop();
    }
  });

  test("refuses to run under NODE_ENV=production", async () => {
    const temp = await createTempDatabase("pull-prod");
    try {
      const sql = temp.open();
      await runMigrations(sql);

      const previous = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      try {
        await expect(
          pullFrom({ from: "https://cms.example.com", token: "x", sql }),
        ).rejects.toBeInstanceOf(PullRefusedError);
      } finally {
        process.env.NODE_ENV = previous;
      }
    } finally {
      await temp.drop();
    }
  });

  test("reports a refused token rather than writing", async () => {
    const temp = await createTempDatabase("pull-token");
    try {
      const sql = temp.open();
      await runMigrations(sql);

      const from = startCms(document);
      await expect(
        pullFrom({ from, token: "wrong-token", sql, fetchImpl: Bun.fetch }),
      ).rejects.toThrow(/answered 401/);
    } finally {
      await temp.drop();
    }
  });

  test("refuses a --from that is not a URL, or plain http off localhost", async () => {
    const temp = await createTempDatabase("pull-from");
    try {
      const sql = temp.open();
      await runMigrations(sql);

      // No scheme at all: a typo, not a host.
      await expect(
        pullFrom({
          from: "cms.example.com",
          token: "x",
          sql,
          fetchImpl: Bun.fetch,
        }),
      ).rejects.toThrow(/must be a full URL/);

      // http carries the whole site and the bearer token in the clear, so it is
      // refused for anything but loopback (the positive case is every other test
      // here, all of which use http://localhost).
      await expect(
        pullFrom({
          from: "http://cms.example.com",
          token: "x",
          sql,
          fetchImpl: Bun.fetch,
        }),
      ).rejects.toThrow(/must be https/);
    } finally {
      await temp.drop();
    }
  });

  test("refuses a contract-version mismatch without touching local content", async () => {
    const temp = await createTempDatabase("pull-version");
    try {
      const sql = temp.open();
      await runMigrations(sql);
      await seedLocalRows(sql);
      const before = await localContentVersion(sql);

      const from = startCms({ ...document, contractVersion: "0.0.1" });
      await expect(
        pullFrom({ from, token: "good-token", sql, fetchImpl: Bun.fetch }),
      ).rejects.toThrow(/Contract version mismatch/);

      expect(await localPageUrls(sql)).toEqual(["/local-only"]);
      expect(await localContentVersion(sql)).toBe(before);
    } finally {
      await temp.drop();
    }
  });

  test("refuses an export that names no contract version", async () => {
    const temp = await createTempDatabase("pull-no-version");
    try {
      const sql = temp.open();
      await runMigrations(sql);
      await seedLocalRows(sql);
      const before = await localContentVersion(sql);

      const from = startCms({ ...document, contractVersion: "" });
      await expect(
        pullFrom({ from, token: "good-token", sql, fetchImpl: Bun.fetch }),
      ).rejects.toThrow(/does not name a contract version/);

      expect(await localPageUrls(sql)).toEqual(["/local-only"]);
      expect(await localContentVersion(sql)).toBe(before);
    } finally {
      await temp.drop();
    }
  });

  test("refuses a local cms_meta on another contract without touching local content", async () => {
    const temp = await createTempDatabase("pull-local-version");
    try {
      const sql = temp.open();
      await runMigrations(sql);
      await seedLocalRows(sql);

      // The source document is fine; the *local* database is on another
      // contract. The check runs before the first DELETE.
      await sql`UPDATE cms_meta SET contract_version = '0.0.1' WHERE id = 1`;
      const before = await localContentVersion(sql);

      const from = startCms(document);
      await expect(
        pullFrom({ from, token: "good-token", sql, fetchImpl: Bun.fetch }),
      ).rejects.toThrow(/cms_meta speaks 0\.0\.1/);

      expect(await localPageUrls(sql)).toEqual(["/local-only"]);
      expect(await localContentVersion(sql)).toBe(before);
    } finally {
      await temp.drop();
    }
  });

  test("refuses a response that is not an export document without writing", async () => {
    const temp = await createTempDatabase("pull-not-export");
    try {
      const sql = temp.open();
      await runMigrations(sql);
      await seedLocalRows(sql);
      const before = await localContentVersion(sql);

      const from = startCms({ hello: "world" });
      await expect(
        pullFrom({ from, token: "good-token", sql, fetchImpl: Bun.fetch }),
      ).rejects.toThrow(/not a billet-cms export document/);

      expect(await localPageUrls(sql)).toEqual(["/local-only"]);
      expect(await localContentVersion(sql)).toBe(before);
    } finally {
      await temp.drop();
    }
  });

  // Version 3 had no menus. A document in it would pull as a site with no
  // menus, so it is refused as not-an-export before anything is written.
  test("refuses an export in an older format without writing", async () => {
    const temp = await createTempDatabase("pull-old-format");
    try {
      const sql = temp.open();
      await runMigrations(sql);
      await seedLocalRows(sql);
      const before = await localContentVersion(sql);

      const { menus: _menus, ...older } = document;
      const from = startCms({ ...older, version: 3 });
      await expect(
        pullFrom({ from, token: "good-token", sql, fetchImpl: Bun.fetch }),
      ).rejects.toThrow(/not a billet-cms export document/);

      expect(await localPageUrls(sql)).toEqual(["/local-only"]);
      expect(await localContentVersion(sql)).toBe(before);
    } finally {
      await temp.drop();
    }
  });

  test("a failure mid-insert rolls the whole pull back", async () => {
    const temp = await createTempDatabase("pull-rollback");
    try {
      const sql = temp.open();
      await runMigrations(sql);
      await seedLocalRows(sql);
      const before = await localContentVersion(sql);

      // The page names a published revision that is not in the document, so the
      // insert into `cms_pages` breaks its foreign key — after the deletes and
      // the earlier inserts have already run inside the transaction.
      const broken = {
        ...document,
        pages: [
          {
            ...document.pages[0],
            publishedRevisionId: "99999999-9999-4999-8999-999999999999",
          },
        ],
      };
      const from = startCms(broken);
      await expect(
        pullFrom({ from, token: "good-token", sql, fetchImpl: Bun.fetch }),
      ).rejects.toThrow();

      // The local page survived the delete (rolled back), and the partial
      // inserts — the media row and the revisions — are not there either.
      expect(await localPageUrls(sql)).toEqual(["/local-only"]);
      expect(await localContentVersion(sql)).toBe(before);
      const media = (await sql`SELECT id FROM cms_media`) as { id: string }[];
      expect(media).toHaveLength(0);
      const revisions = (await sql`SELECT id FROM cms_revisions`) as {
        id: string;
      }[];
      expect(revisions).toHaveLength(0);
    } finally {
      await temp.drop();
    }
  });
});
