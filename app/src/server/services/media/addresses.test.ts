import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  createCmsFiles,
  createCmsMedia,
  pageSeo,
  renderCmsImage,
  resolveFileLinks,
} from "@alexpricedev/billet-cms/server";
import {
  createMemoryStorage,
  type MemoryStorage,
} from "@alexpricedev/billet-storage";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";
import { makeJpeg } from "../../test-utils/images";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

import { seedVideo } from "../../test-utils/videos";
import { db } from "../database";
import { createFile, getFileById, replaceFile } from "../files";
import { getVideoById, setVideoCaptions } from "../videos";
import { updateMediaAddresses } from "./addresses";
import { createMedia, getMediaById, type MediaRecord } from "./media";

const OLD = "https://site-production.up.railway.app/cms-media";
const LIVE = "https://www.example.com/cms-media";

const pdf = (words: string) => new TextEncoder().encode(`%PDF-1.7 ${words}`);

/** The same bucket, served from another address. */
const servedFrom = (publicBaseUrl: string, bucket: MemoryStorage) => {
  const storage = createMemoryStorage({ publicBaseUrl });
  for (const [key, object] of bucket.objects) storage.objects.set(key, object);
  return storage;
};

const uploadImage = async (storage: MemoryStorage): Promise<MediaRecord> => {
  const result = await createMedia({
    bytes: await makeJpeg(1000, 500),
    alt: "A red field",
    actorId: null,
    storage,
  });
  if (!result.ok) throw new Error("upload failed");
  return result.media;
};

const uploadPdf = async (storage: MemoryStorage, words = "one") => {
  const result = await createFile({
    bytes: pdf(words),
    filename: `${words}.pdf`,
    actorId: null,
    storage,
  });
  if (!result.ok) throw new Error("upload failed");
  return result.file;
};

const urlsOf = (media: MediaRecord | null): string[] =>
  (media?.variants ?? []).flatMap((v) => [v.webpUrl, v.fallbackUrl]);

const contentVersion = async (): Promise<number> => {
  const [row] = (await db`
    SELECT content_version FROM cms_meta WHERE id = 1
  `) as { content_version: string }[];
  return Number(row.content_version);
};

describe("updateMediaAddresses", () => {
  let old: MemoryStorage;

  beforeEach(async () => {
    await cleanupTestData(db);
    old = createMemoryStorage({ publicBaseUrl: OLD });
  });

  test("moves every image rendition and PDF to the new domain, once", async () => {
    const media = await uploadImage(old);
    const file = await uploadPdf(old);
    const live = servedFrom(LIVE, old);
    const before = await contentVersion();

    expect(
      await updateMediaAddresses({ starting: true, storage: live }),
    ).toEqual({
      images: 1,
      files: 1,
      videos: 0,
      left: 0,
    });

    const moved = await getMediaById(media.id);
    expect(moved?.variants).toEqual(
      media.variants.map((variant) => ({
        ...variant,
        webpUrl: `${LIVE}/${variant.webpKey}`,
        fallbackUrl: `${LIVE}/${variant.fallbackKey}`,
      })),
    );
    const movedFile = await getFileById(file.id);
    expect(movedFile?.url).toBe(`${LIVE}/${file.objectKey}`);
    // Moving a file isn't editing it.
    expect(movedFile?.updatedAt).toEqual(file.updatedAt);
    expect(await contentVersion()).toBe(before + 1);

    expect(
      await updateMediaAddresses({ starting: true, storage: live }),
    ).toEqual({
      images: 0,
      files: 0,
      videos: 0,
      left: 0,
    });
    expect(await contentVersion()).toBe(before + 1);
  });

  test("moves a video and its captions together", async () => {
    const video = await seedVideo(old);
    const captioned = await setVideoCaptions(video.id, {
      bytes: new TextEncoder().encode(
        "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n",
      ),
      language: "en",
      actorId: null,
      storage: old,
    });
    if (!captioned.ok) throw new Error("captions failed");
    const live = servedFrom(LIVE, old);

    expect(
      await updateMediaAddresses({ starting: true, storage: live }),
    ).toEqual({ images: 0, files: 0, videos: 1, left: 0 });

    const moved = await getVideoById(video.id);
    expect(moved?.url).toBe(`${LIVE}/${video.objectKey}`);
    expect(moved?.captions?.url).toBe(
      `${LIVE}/${captioned.video.captions?.objectKey}`,
    );
    expect(moved?.updatedAt).toEqual(captioned.video.updatedAt);
  });

  test("leaves a video whose bytes aren't in this bucket", async () => {
    const video = await seedVideo(old);
    const elsewhere = createMemoryStorage({ publicBaseUrl: LIVE });
    expect(
      await updateMediaAddresses({ starting: true, storage: elsewhere }),
    ).toEqual({ images: 0, files: 0, videos: 0, left: 1 });
    expect((await getVideoById(video.id))?.url).toBe(video.url);
  });

  test("a running site shows the new domain without a republish", async () => {
    const media = await uploadImage(old);
    const file = await uploadPdf(old);
    const reader = createCmsMedia({ sql: db, versionPollMs: 0 });
    const files = createCmsFiles({ sql: db, versionPollMs: 0 });
    const shown = async () => {
      const item = await reader.getMedia(media.id);
      if (!item) throw new Error("no media");
      const seo = await pageSeo(
        {
          title: "Home",
          url: "/",
          socialImageId: media.id,
          seoDescription: null,
        } as Parameters<typeof pageSeo>[0],
        { media: reader },
      );
      const words = await resolveFileLinks(
        {
          type: "text",
          text: "Report",
          marks: [{ type: "link", attrs: { fileId: file.id } }],
        },
        (id) => files.getFile(id),
      );
      return JSON.stringify([renderCmsImage(item), seo.socialImage, words]);
    };

    // Read first, so the site has the old address cached.
    expect(await shown()).toContain(OLD);
    await updateMediaAddresses({
      starting: true,
      storage: servedFrom(LIVE, old),
    });

    const after = await shown();
    expect(after).toContain(LIVE);
    expect(after).not.toContain(OLD);
  });

  test("leaves media whose bytes aren't in this CMS's bucket", async () => {
    // A `cms:pull` copy, or a copied database: rows here, bytes elsewhere.
    const elsewhere = createMemoryStorage({
      publicBaseUrl: "https://cdn.example.org",
    });
    const media = await uploadImage(elsewhere);
    const file = await uploadPdf(elsewhere, "elsewhere");
    const mine = await uploadImage(old);
    const before = urlsOf(media);

    expect(
      await updateMediaAddresses({
        starting: true,
        storage: servedFrom(LIVE, old),
      }),
    ).toEqual({ images: 1, files: 0, videos: 0, left: 2 });

    expect(urlsOf(await getMediaById(media.id))).toEqual(before);
    expect((await getFileById(file.id))?.url).toBe(file.url);
    expect(
      urlsOf(await getMediaById(mine.id)).every((url) => url.startsWith(LIVE)),
    ).toBe(true);
  });

  test("leaves an image when any one of its renditions is missing", async () => {
    const media = await uploadImage(old);
    const live = servedFrom(LIVE, old);
    live.objects.delete(media.variants[0].webpKey);

    expect(
      await updateMediaAddresses({ starting: true, storage: live }),
    ).toEqual({
      images: 0,
      files: 0,
      videos: 0,
      left: 1,
    });
    expect(urlsOf(await getMediaById(media.id))).toEqual(urlsOf(media));
  });

  test("works for media served from a CDN, and back again", async () => {
    const media = await uploadImage(old);
    const cdn = servedFrom("https://cdn.example.net/assets/", old);

    await updateMediaAddresses({ starting: true, storage: cdn });
    expect(urlsOf(await getMediaById(media.id))[0]).toBe(
      `https://cdn.example.net/assets/${media.variants[0].webpKey}`,
    );
    await updateMediaAddresses({
      starting: true,
      storage: servedFrom(OLD, old),
    });
    expect(urlsOf(await getMediaById(media.id))).toEqual(urlsOf(media));
  });

  test("one object the bucket won't answer for doesn't hold back the rest", async () => {
    const refused = await uploadPdf(old, "refused");
    const fine = await uploadPdf(old, "fine");
    const live = servedFrom(LIVE, old);
    const storage = {
      ...live,
      get: async (key: string) => {
        if (key === refused.objectKey) throw new Error("AccessDenied");
        return live.get(key);
      },
    };

    expect(await updateMediaAddresses({ starting: true, storage })).toEqual({
      images: 0,
      files: 1,
      videos: 0,
      left: 1,
    });
    expect((await getFileById(fine.id))?.url.startsWith(LIVE)).toBe(true);
    expect((await getFileById(refused.id))?.url).toBe(refused.url);
  });

  test("a file replaced while it is being checked keeps its new address", async () => {
    const file = await uploadPdf(old);
    const live = servedFrom(LIVE, old);
    const storage = {
      ...live,
      get: async (key: string) => {
        const found = await live.get(key);
        await replaceFile(file.id, {
          bytes: pdf("two"),
          filename: "two.pdf",
          actorId: null,
          storage: live,
        });
        return found;
      },
    };

    await updateMediaAddresses({ starting: true, storage });
    const now = await getFileById(file.id);
    expect(now?.version).toBe(2);
    expect(now?.url).toBe(`${LIVE}/${now?.objectKey}`);
  });

  test("an old instance can't move media back during a deploy", async () => {
    const media = await uploadImage(old);
    await updateMediaAddresses({ starting: true, storage: old });
    const live = servedFrom(LIVE, old);
    await updateMediaAddresses({ starting: true, storage: live });

    // The old instance's hourly run, with the old setting and the same bucket.
    expect(await updateMediaAddresses({ storage: old })).toEqual({
      images: 0,
      files: 0,
      videos: 0,
      left: 0,
    });
    expect(urlsOf(await getMediaById(media.id))[0]).toStartWith(LIVE);

    // The new one's still picks up what the old one stored meanwhile.
    const late = await uploadImage(old);
    for (const [key, object] of old.objects) live.objects.set(key, object);
    expect((await updateMediaAddresses({ storage: live })).images).toBe(1);
    expect(urlsOf(await getMediaById(late.id))[0]).toStartWith(LIVE);
  });

  test("a move already under way stops when a new instance starts", async () => {
    const media = await uploadImage(old);
    const live = servedFrom(LIVE, old);
    const slow = servedFrom("https://slow.example.com", old);
    const storage = {
      ...slow,
      get: async (key: string) => {
        await updateMediaAddresses({ starting: true, storage: live });
        return slow.get(key);
      },
    };

    expect(await updateMediaAddresses({ starting: true, storage })).toEqual({
      images: 0,
      files: 0,
      videos: 0,
      left: 0,
    });
    expect(urlsOf(await getMediaById(media.id))[0]).toStartWith(LIVE);
  });

  test("moving media while images are locked in id order doesn't deadlock", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push((await uploadImage(old)).id);
    ids.sort();
    const live = servedFrom(LIVE, old);
    // The bucket answers for the highest id first, the worst order to write in.
    const storage = {
      ...live,
      get: async (key: string) => {
        await Bun.sleep(ids.findIndex((id) => key.includes(id)) === 0 ? 10 : 0);
        return live.get(key);
      },
    };
    // What a publish does: lock its images in id order. It holds the first
    // until the move is waiting on it, then asks for the rest.
    let holding: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      holding = resolve;
    });
    const publish = db.begin(async (tx) => {
      for (const [index, id] of ids.entries()) {
        await tx`SELECT id FROM cms_media WHERE id = ${id} FOR SHARE`;
        if (index > 0) continue;
        holding();
        await Bun.sleep(500);
      }
    });
    await held;

    const [moved] = await Promise.all([
      updateMediaAddresses({ starting: true, storage }),
      publish,
    ]);
    expect(moved.images).toBe(4);
  });

  test("does nothing with no bucket, and skips a hand-broken row", async () => {
    const media = await uploadImage(old);
    expect(
      await updateMediaAddresses({ starting: true, storage: null }),
    ).toEqual({
      images: 0,
      files: 0,
      videos: 0,
      left: 0,
    });
    await db`UPDATE cms_media SET variants = '[{"width": 480}]'::jsonb WHERE id = ${media.id}`;
    expect(
      await updateMediaAddresses({
        starting: true,
        storage: servedFrom(LIVE, old),
      }),
    ).toEqual({ images: 0, files: 0, videos: 0, left: 0 });
  });
});
