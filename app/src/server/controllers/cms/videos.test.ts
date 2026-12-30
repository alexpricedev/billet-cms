import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { block, text, video } from "@alexpricedev/billet-cms/fields";
import {
  createMemoryStorage,
  type MemoryStorage,
} from "@alexpricedev/billet-storage";
import { createBunRequest } from "../../test-utils/bun-request";
import { seedBlockType, seedSlot } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";
import {
  seedVideo,
  type VideoFixture,
  videoFixture,
} from "../../test-utils/videos";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { appRoutes, videoUploadRoutes } from "../../routes/app";
import { bumpContentVersion, saveSlotDraft } from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { db } from "../../services/database";
import { setMediaStorageForTest } from "../../services/media";
import { createAuthenticatedSession } from "../../services/sessions";
import { getVideoById, listVideos } from "../../services/videos";
import { slotForm } from "./slot";
import { videos } from "./videos";

const ORIGIN = process.env.APP_URL as string;
const VTT = "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n";

const original = process.env.VIDEO_UPLOADS_ENABLED;
beforeEach(() => {
  process.env.VIDEO_UPLOADS_ENABLED = "true";
});
afterEach(() => {
  if (original === undefined) delete process.env.VIDEO_UPLOADS_ENABLED;
  else process.env.VIDEO_UPLOADS_ENABLED = original;
});

describe("Videos controller", () => {
  let sessionId: string;
  let storage: MemoryStorage;

  beforeEach(async () => {
    await cleanupTestData(db);
    const editorId = (await seedIdentity(db, "editor@example.com")).id;
    sessionId = await createAuthenticatedSession(editorId);
    storage = createMemoryStorage({ publicBaseUrl: "https://media.test" });
    setMediaStorageForTest(storage);
  });

  afterEach(() => {
    setMediaStorageForTest(undefined);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const get = (path: string, params: Record<string, string> = {}) =>
    createBunRequest(
      `${ORIGIN}${path}`,
      { method: "GET", headers: { cookie: `cms_session=${sessionId}` } },
      params,
    );

  const send = async (
    path: string,
    body: Blob,
    options: {
      params?: Record<string, string>;
      name?: string;
      token?: string;
      cookie?: string;
    } = {},
  ) =>
    createBunRequest(
      `${ORIGIN}${path}`,
      {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          cookie: options.cookie ?? `cms_session=${sessionId}`,
          Accept: "application/json",
          "X-CSRF-Token":
            options.token ?? (await createCsrfToken(sessionId, "POST", path)),
          "X-Upload-Name": encodeURIComponent(options.name ?? "Démo film.mp4"),
        },
        body,
      },
      options.params ?? {},
    );

  const post = async (
    path: string,
    fields: Record<string, string | Blob>,
    params: Record<string, string> = {},
    accept = "text/html",
  ) => {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.set(key, value);
    body.set("_csrf", await createCsrfToken(sessionId, "POST", path));
    return createBunRequest(
      `${ORIGIN}${path}`,
      {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          Accept: accept,
          cookie: `cms_session=${sessionId}`,
        },
        body,
      },
      params,
    );
  };

  const upload = async (name: VideoFixture) =>
    videos.upload(await send("/cms/videos/upload", videoFixture(name)));

  test("an upload answers with what the form's player needs", async () => {
    const res = await upload("h264-aac.mp4");
    expect(res.status).toBe(200);
    const [stored] = await listVideos();
    expect(await res.json()).toEqual({
      id: stored.id,
      name: "Démo film",
      url: stored.url,
      meta: expect.stringMatching(/^0:\d\d · \d+×\d+ · \d+ KB$/),
      captions: null,
      outcome: "uploaded",
    });
    expect(await (await upload("h264-aac.mp4")).json()).toMatchObject({
      id: stored.id,
      outcome: "reused",
    });
  });

  test("a refused video says what to do and stores nothing", async () => {
    const hevc = await upload("hevc.mp4");
    expect(hevc.status).toBe(400);
    expect(await hevc.json()).toEqual({
      errors: [
        {
          field: "file",
          message:
            "This video's format won't play in every browser. Export it as an H.264 MP4 and try again.",
        },
      ],
    });
    expect(storage.objects.size).toBe(0);
  });

  test("nobody signed out, and no bad token, gets the body read", async () => {
    let read = false;
    const body = new Blob(["x"]);
    const watched = (req: Awaited<ReturnType<typeof send>>) => {
      Object.defineProperty(req, "body", {
        get: () => {
          read = true;
          return body.stream();
        },
      });
      return req;
    };
    const path = "/cms/videos/upload";
    const signedOut = await videos.upload(
      watched(await send(path, body, { cookie: "" })),
    );
    expect(signedOut.status).toBe(401);
    const forged = await videos.upload(
      watched(await send(path, body, { token: "nope" })),
    );
    expect(forged.status).toBe(403);
    // A token for another of the CMS's own forms is no better.
    const elsewhere = await videos.upload(
      watched(
        await send(path, body, {
          token: await createCsrfToken(sessionId, "POST", "/cms/media"),
        }),
      ),
    );
    expect(elsewhere.status).toBe(403);
    expect(read).toBe(false);
  });

  test("the list, the detail, rename, and replace", async () => {
    expect(await (await videos.index(get("/cms/videos"))).text()).toContain(
      "No videos yet",
    );
    const { id, url } = await seedVideo(storage);
    const list = await (await videos.index(get("/cms/videos"))).text();
    expect(list).toContain(`href="/cms/videos/${id}"`);

    const detail = await (
      await videos.show(get(`/cms/videos/${id}?uploaded=1`, { id }))
    ).text();
    expect(detail).toContain("Video uploaded.");
    expect(detail).toContain(`src="${url}"`);
    expect(detail).toContain("Nothing uses it.");

    const renamed = await videos.rename(
      await post(`/cms/videos/${id}`, { name: "Calculator" }, { id }),
    );
    expect(renamed.headers.get("location")).toBe(`/cms/videos/${id}?renamed=1`);
    const blank = await videos.rename(
      await post(`/cms/videos/${id}`, { name: " " }, { id }),
    );
    expect(await blank.text()).toContain("Give the video a name.");

    const replaced = await videos.replace(
      await send(`/cms/videos/${id}/replace`, videoFixture("h264-silent.mp4"), {
        params: { id },
      }),
    );
    expect(await replaced.json()).toMatchObject({ id, outcome: "replaced" });
    expect((await getVideoById(id))?.version).toBe(2);
  });

  test("captions: a plain form redirects, the form's control gets JSON", async () => {
    const { id } = await seedVideo(storage);
    const path = "/cms/videos/captions";
    const file = new File([VTT], "demo.vtt");
    const plain = await videos.captions(
      await post(path, { video: id, language: "en", captions: file }),
    );
    expect(plain.headers.get("location")).toBe(`/cms/videos/${id}?captioned=1`);
    const refused = await videos.captions(
      await post(path, {
        video: id,
        language: "fr",
        captions: new File(["1\n00:00"], "demo.srt"),
      }),
    );
    expect(await refused.text()).toContain("a WebVTT captions file");
    const json = await videos.captions(
      await post(path, { video: id, remove: "1" }, {}, "application/json"),
    );
    expect(await json.json()).toMatchObject({ id, captions: null });
    expect((await getVideoById(id))?.captions).toBe(null);
  });

  test("a form offers uploads only where the field asks for them", async () => {
    const stored = await seedVideo(storage);
    const form = async (name: string, upload: boolean) => {
      await seedBlockType(
        db,
        block(
          name,
          { label: name },
          { heading: text(), clip: upload ? video({ upload }) : video() },
          () => null,
        ),
      );
      // The sidebar reads the schema again when the version moves.
      await bumpContentVersion(db);
      const slotId = await seedSlot(db, {
        name: `home.${name}`,
        blockName: name,
      });
      const show = async () =>
        (
          await slotForm.index(get(`/cms/slots/${slotId}`, { id: slotId }))
        ).text();
      return { slotId, show };
    };
    const plain = await (await form("plain", false)).show();
    expect(plain).toContain("data-video-url");
    expect(plain).not.toContain("data-video-upload");
    expect(plain).not.toContain("video-upload.js");
    expect(plain).not.toContain("/cms/videos");

    const { slotId, show } = await form("uploads", true);
    const empty = await show();
    expect(empty).toContain("video-upload.js");
    expect(empty).toContain(`value="${stored.id}"`);
    expect(empty).toContain('href="/cms/videos"');

    const saved = await saveSlotDraft({
      slotId,
      content: {
        heading: "Hi",
        clip: { provider: "upload", id: stored.id, title: "Demo" },
      },
      baseRevisionId: null,
      actorId: null,
    });
    expect(saved.ok).toBe(true);
    const chosen = await show();
    expect(chosen).toContain(`src="${stored.url}"`);
    expect(chosen).toMatch(/data-video-link-part[^>]*hidden/);
  });

  test("delete lists the uses and needs the confirm to cover them", async () => {
    const stored = await seedVideo(storage);
    await seedBlockType(
      db,
      block(
        "demo",
        { label: "Demo" },
        { clip: video({ upload: true }) },
        () => null,
      ),
    );
    const slotId = await seedSlot(db, { name: "home.demo", blockName: "demo" });
    await saveSlotDraft({
      slotId,
      content: { clip: { provider: "upload", id: stored.id, title: "Demo" } },
      baseRevisionId: null,
      actorId: null,
    });
    const params = { id: stored.id };
    const path = `/cms/videos/${stored.id}/delete`;
    expect(
      await (await videos.confirmDelete(get(path, params))).text(),
    ).toContain("Used by 1 slot");
    const unseen = await videos.destroy(
      await post(path, { uses: "0" }, params),
    );
    expect(await unseen.text()).toContain("Something started using this video");
    const done = await videos.destroy(await post(path, { uses: "1" }, params));
    expect(done.headers.get("location")).toBe("/cms/videos?deleted=1");
    expect(storage.objects.size).toBe(0);
  });

  test("with uploads off, every route is a 404 and nothing is stored", async () => {
    const { id } = await seedVideo(storage);
    process.env.VIDEO_UPLOADS_ENABLED = "false";
    const routes = Object.entries({ ...appRoutes, ...videoUploadRoutes })
      .filter(([path]) => path.startsWith("/cms/videos"))
      .map(([path, handler]) => [path.replace(":id", id), handler] as const);
    expect(routes).toHaveLength(6);
    for (const [path, handler] of routes) {
      expect((await handler(get(path, { id }))).status).toBe(404);
      expect((await handler(await post(path, {}, { id }))).status).toBe(404);
    }
    expect(await listVideos()).toHaveLength(1);
  });

  test("with uploads off, a form keeps its saved video but offers no upload", async () => {
    const { id } = await seedVideo(storage);
    await seedBlockType(
      db,
      block(
        "demo",
        { label: "Demo" },
        { clip: video({ upload: true }) },
        () => null,
      ),
    );
    const slotId = await seedSlot(db, { name: "home.demo", blockName: "demo" });
    await saveSlotDraft({
      slotId,
      content: { clip: { provider: "upload", id, title: "Demo" } },
      baseRevisionId: null,
      actorId: null,
    });
    const form = async () =>
      (
        await slotForm.index(get(`/cms/slots/${slotId}`, { id: slotId }))
      ).text();
    expect(await form()).toContain("Upload a video");

    process.env.VIDEO_UPLOADS_ENABLED = "false";
    const html = await form();
    expect(html).toContain("data-video-url");
    expect(html).toContain("data-video-kept-id");
    expect(html).toContain(id);
    expect(html).not.toContain("Upload a video");
    expect(html).not.toContain("/assets/video-upload.js");
  });

  test("an unknown or malformed id is a 404", async () => {
    for (const id of ["nope", "00000000-0000-4000-8000-000000000000"]) {
      expect((await videos.show(get(`/cms/videos/${id}`, { id }))).status).toBe(
        404,
      );
    }
  });
});
