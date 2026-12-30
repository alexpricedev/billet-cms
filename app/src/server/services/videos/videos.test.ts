import { beforeEach, describe, expect, mock, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  block,
  collection,
  list,
  pageType,
  text,
  video,
} from "@alexpricedev/billet-cms/fields";
import { createCmsVideos } from "@alexpricedev/billet-cms/server";
import {
  createMemoryStorage,
  type MemoryStorage,
} from "@alexpricedev/billet-storage";
import {
  seedBlockType,
  seedCollection,
  seedPageType,
  seedSlot,
} from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";
import {
  seedVideo,
  type VideoFixture,
  withReceived,
} from "../../test-utils/videos";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

import {
  createPage,
  getCollectionByName,
  publishPage,
  publishRecord,
  publishSlot,
  savePageDraft,
  saveRecordDraft,
  saveSlotDraft,
} from "../content";
import { db } from "../database";
import {
  cleanVideoFilename,
  createVideo,
  deleteVideo,
  getVideoById,
  getVideoUsage,
  listVideos,
  MISSING_VIDEO_MESSAGE,
  missingVideoIssues,
  receiveVideo,
  removeVideoCaptions,
  renameVideo,
  replaceVideo,
  setVideoCaptions,
  videoObjectKey,
} from ".";

const demo = block(
  "demo",
  { label: "Demo" },
  {
    heading: text(),
    clip: video({ required: false, upload: true }),
    more: list(video({ upload: true }), { required: false }),
  },
  () => null,
);

const VTT = "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n";
const bytesOf = (value: string) => new TextEncoder().encode(value);
const uploaded = (id: string) => ({
  provider: "upload",
  id,
  title: "How it works",
});
const UNKNOWN = "00000000-0000-4000-8000-000000000000";

const upload = (storage: MemoryStorage, source: VideoFixture | Blob) =>
  withReceived(source, (file) =>
    createVideo({ file, filename: "clip.mp4", actorId: null, storage }),
  );

const temporaryDirectories = async () =>
  (await readdir(tmpdir())).filter((name) => name.startsWith("cms-video-"));

describe("video names and keys", () => {
  test("a filename keeps its last segment and always ends .mp4", () => {
    expect(cleanVideoFilename("C:\\clips\\Demo.MP4")).toBe("Demo.mp4");
    expect(cleanVideoFilename("../../etc/passwd")).toBe("passwd.mp4");
    expect(cleanVideoFilename("")).toBe("video.mp4");
  });

  test("a key holds the id, the version and a readable name", () => {
    expect(videoObjectKey("abc", 3, "Café démo (final).mp4")).toBe(
      "videos/abc/3/cafe-demo-final.mp4",
    );
  });
});

describe("the video library", () => {
  let storage: MemoryStorage;

  beforeEach(async () => {
    await cleanupTestData(db);
    storage = createMemoryStorage({ publicBaseUrl: "https://media.test" });
  });

  test("stores an MP4 with what was read from it", async () => {
    const stored = await seedVideo(storage);
    expect(stored).toMatchObject({
      name: "Demo film",
      filename: "Demo film.mp4",
      contentType: "video/mp4",
      objectKey: `videos/${stored.id}/1/demo-film.mp4`,
      url: `https://media.test/videos/${stored.id}/1/demo-film.mp4`,
      captions: null,
    });
    expect(stored.width).toBeGreaterThan(0);
    expect(stored.durationSeconds).toBeGreaterThan(0);
    expect([...storage.objects.keys()]).toEqual([stored.objectKey]);
    expect(await getVideoById(stored.id.toUpperCase())).toEqual(stored);
    expect(await temporaryDirectories()).toEqual([]);
  });

  test("the same bytes twice are one video", async () => {
    const first = await seedVideo(storage);
    const again = await upload(storage, "h264-aac.mp4");
    expect(again).toMatchObject({ ok: true, reused: true });
    expect(again.ok && again.video.id).toBe(first.id);
    expect(storage.objects.size).toBe(1);
  });

  test("two of the same upload at once are one video and one object", async () => {
    const both = await Promise.all([
      upload(storage, "h264-aac.mp4"),
      upload(storage, "h264-aac.mp4"),
    ]);
    expect(both.every((result) => result.ok)).toBe(true);
    expect(await listVideos()).toHaveLength(1);
    expect(storage.objects.size).toBe(1);
  });

  for (const [what, source] of [
    ["HEVC", "hevc.mp4"],
    ["MP3 sound", "h264-mp3.mp4"],
    ["a MOV", "quicktime.mov"],
    ["a renamed PDF", new Blob(["%PDF-1.7 not a video at all"])],
  ] as const) {
    test(`${what} is refused and leaves nothing behind`, async () => {
      const result = await upload(storage, source);
      expect(result.ok).toBe(false);
      expect(storage.objects.size).toBe(0);
      expect(await listVideos()).toEqual([]);
      expect(await temporaryDirectories()).toEqual([]);
    });
  }

  test("a failed upload to the bucket leaves no row", async () => {
    const broken: MemoryStorage = {
      ...storage,
      put: () => Promise.reject(new Error("bucket is down")),
    };
    const result = await upload(broken, "h264-aac.mp4");
    expect(result.ok).toBe(false);
    expect(await listVideos()).toEqual([]);
  });

  test("receiving stops at the limit, and on a body that breaks off", async () => {
    let used = false;
    const use = async () => {
      used = true;
    };
    expect(
      await receiveVideo(new Blob(["x".repeat(20)]).stream(), use, 10),
    ).toEqual({ ok: false, reason: "too-large" });
    const broken = new ReadableStream<Uint8Array>({
      start: (controller) => controller.error(new Error("gone")),
    });
    expect(await receiveVideo(broken, use)).toEqual({
      ok: false,
      reason: "interrupted",
    });
    expect(await receiveVideo(new Blob([]).stream(), use)).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(used).toBe(false);
    expect(await temporaryDirectories()).toEqual([]);
  });

  test("replace keeps the id, name and captions, and drops the old bytes", async () => {
    const first = await seedVideo(storage);
    await setVideoCaptions(first.id, {
      bytes: bytesOf(VTT),
      language: "en",
      actorId: null,
      storage,
    });
    const result = await withReceived("h264-silent.mp4", (file) =>
      replaceVideo(first.id, {
        file,
        filename: "v2.mp4",
        actorId: null,
        storage,
      }),
    );
    if (!result.ok) throw new Error("replace failed");
    expect(result.video).toMatchObject({
      id: first.id,
      name: first.name,
      version: 2,
      objectKey: `videos/${first.id}/2/v2.mp4`,
    });
    expect(result.video.captions?.label).toBe("English");
    expect(storage.objects.has(first.objectKey)).toBe(false);
    expect(storage.objects.has(result.video.objectKey)).toBe(true);

    const same = await withReceived("h264-silent.mp4", (file) =>
      replaceVideo(first.id, {
        file,
        filename: "v3.mp4",
        actorId: null,
        storage,
      }),
    );
    expect(same).toMatchObject({ ok: true, unchanged: true });
  });

  test("a refused replace leaves the video as it was", async () => {
    const first = await seedVideo(storage);
    const result = await withReceived("hevc.mp4", (file) =>
      replaceVideo(first.id, {
        file,
        filename: "v2.mp4",
        actorId: null,
        storage,
      }),
    );
    expect(result).toMatchObject({ ok: false, reason: "invalid" });
    expect(await getVideoById(first.id)).toEqual(first);
    expect([...storage.objects.keys()]).toEqual([first.objectKey]);
  });

  test("rename, and search by name or filename", async () => {
    const stored = await seedVideo(storage);
    await renameVideo(stored.id, "Calculator 100%", null);
    expect(await listVideos({ search: "100%" })).toHaveLength(1);
    expect(await listVideos({ search: "demo film" })).toHaveLength(1);
    expect(await listVideos({ search: "nothing" })).toHaveLength(0);
    expect((await renameVideo(stored.id, "  ", null)).ok).toBe(false);
  });

  test("captions are checked, replaced and removed", async () => {
    const { id } = await seedVideo(storage);
    const set = (value: string | Uint8Array, language = "en") =>
      setVideoCaptions(id, {
        bytes: typeof value === "string" ? bytesOf(value) : value,
        language,
        actorId: null,
        storage,
      });
    const srt = "1\n00:00:00,000 --> 00:00:01,000\nHello\n";
    for (const bad of [srt, "", "WEBVTT\n", new Uint8Array([0xff, 0xfe])]) {
      expect((await set(bad)).ok).toBe(false);
    }
    expect((await set(VTT, "tlh")).ok).toBe(false);
    expect(storage.objects.size).toBe(1);

    const first = await set(`\uFEFF${VTT}`);
    const second = await set(VTT, "cy");
    if (!first.ok || !second.ok) throw new Error("captions failed");
    expect(second.video.captions).toEqual({
      objectKey: `videos/${id}/captions/2/cy.vtt`,
      url: `https://media.test/videos/${id}/captions/2/cy.vtt`,
      language: "cy",
      label: "Welsh",
    });
    expect(storage.objects.size).toBe(2);

    const removed = await removeVideoCaptions(id, null, { storage });
    expect(removed.ok && removed.video.captions).toBe(null);
    expect(storage.objects.size).toBe(1);
  });

  describe("in content", () => {
    let slotId: string;

    beforeEach(async () => {
      await seedBlockType(db, demo);
      slotId = await seedSlot(db, { name: "home.demo", blockName: "demo" });
    });

    const save = (
      content: Record<string, unknown>,
      baseRevisionId: string | null = null,
    ) => saveSlotDraft({ slotId, content, baseRevisionId, actorId: null });

    test("a save refuses an id that isn't in the library, on its own field", async () => {
      const refused = await save({
        heading: "Hi",
        clip: uploaded(UNKNOWN),
        more: [uploaded(UNKNOWN)],
      });
      expect(refused).toMatchObject({
        ok: false,
        reason: "invalid",
        issues: [
          { path: "clip.id", message: MISSING_VIDEO_MESSAGE },
          { path: "more.0.id", message: MISSING_VIDEO_MESSAGE },
        ],
      });
    });

    test("usage finds a draft and a published use, and delete waits for them", async () => {
      const stored = await seedVideo(storage);
      const saved = await save({ heading: "Hi", clip: uploaded(stored.id) });
      if (!saved.ok) throw new Error("save failed");
      expect(await getVideoUsage(stored.id)).toMatchObject([
        { kind: "slot", id: slotId, published: false, draft: true },
      ]);
      const published = await publishSlot({ slotId });
      expect(published.ok).toBe(true);

      const refused = await deleteVideo(stored.id, { storage });
      expect(refused).toMatchObject({ ok: false, reason: "in-use" });
      expect(storage.objects.size).toBe(1);

      // The site reads it, then reads nothing once it is gone: no error.
      const site = createCmsVideos({ sql: db, versionPollMs: 0 });
      expect((await site.resolveVideos([stored.id])).get(stored.id)?.url).toBe(
        stored.url,
      );
      const deleted = await deleteVideo(stored.id, { force: true, storage });
      expect(deleted.ok).toBe(true);
      expect(storage.objects.size).toBe(0);
      expect((await site.resolveVideos([stored.id])).size).toBe(0);
    });

    test("a delete waits for a save that is using the video", async () => {
      const { id } = await seedVideo(storage);
      let deleting: ReturnType<typeof deleteVideo> | undefined;
      let settled = false;
      await db.begin(async (tx) => {
        const issues = await missingVideoIssues(
          [
            {
              fields: [
                { name: "clip", kind: "video", required: true, upload: true },
              ],
              content: { clip: { provider: "upload", id, title: "Demo" } },
            },
          ],
          tx,
        );
        expect(issues).toEqual([]);
        deleting = deleteVideo(id, { storage });
        deleting.then(() => {
          settled = true;
        });
        await Bun.sleep(150);
        expect(settled).toBe(false);
      });
      expect((await deleting)?.ok).toBe(true);
    });

    test("a publish refuses a draft whose video was deleted since", async () => {
      const stored = await seedVideo(storage);
      await save({ heading: "Hi", clip: uploaded(stored.id) });
      await deleteVideo(stored.id, { force: true, storage });
      expect(await publishSlot({ slotId })).toMatchObject({
        ok: false,
        reason: "invalid",
        issues: [{ path: "clip.id", message: MISSING_VIDEO_MESSAGE }],
      });
    });

    test("a page and a record are held to the same rule", async () => {
      await seedPageType(db, pageType("landing", { allowedBlocks: [demo] }));
      const created = await createPage({
        pageType: "landing",
        url: "/demo",
        title: "Demo",
      });
      if (!created.ok) throw new Error("no page");
      const savePage = (id: string) =>
        savePageDraft({
          pageId: created.page.id,
          content: {
            blocks: [{ type: "demo", heading: "Hi", clip: uploaded(id) }],
          },
          baseRevisionId: null,
          actorId: null,
        });
      expect(await savePage(UNKNOWN)).toMatchObject({
        issues: [{ path: "blocks.0.clip.id" }],
      });
      const stored = await seedVideo(storage);
      expect((await savePage(stored.id)).ok).toBe(true);

      await seedCollection(
        db,
        collection("films", {
          fields: { name: text(), clip: video({ upload: true }) },
        }),
      );
      const films = await getCollectionByName("films");
      if (!films) throw new Error("no collection");
      const saveRecord = (id: string) =>
        saveRecordDraft({
          collection: films,
          recordId: null,
          content: { name: "One", clip: uploaded(id) },
          baseRevisionId: null,
          actorId: null,
        });
      expect(await saveRecord(UNKNOWN)).toMatchObject({
        issues: [{ path: "clip.id" }],
      });
      const record = await saveRecord(stored.id);
      if (!record.ok) throw new Error("record failed");

      expect((await getVideoUsage(stored.id)).map(({ kind }) => kind)).toEqual(
        expect.arrayContaining(["page", "record"]),
      );
      await deleteVideo(stored.id, { force: true, storage });
      for (const result of [
        await publishPage({ pageId: created.page.id }),
        await publishRecord({ collection: films, recordId: record.recordId }),
      ]) {
        expect(result).toMatchObject({ ok: false, reason: "invalid" });
      }
    });
  });
});
