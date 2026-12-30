/**
 * The Videos screens: the library list with its upload form, one video's detail
 * (play, rename, captions, replace, where it's used), and the delete confirm.
 *
 * Renaming, captions and deleting are plain forms, as on the Files screens. The
 * two routes that take a video are not: their body is the file itself, so it can
 * go to the disk as it arrives (`services/videos/receive`), and a form can't send
 * that. They answer JSON to `video-upload.ts`, and they are the only routes
 * mounted without the small body limit (`main.ts`), so both check who is asking,
 * and the token, before they read a byte.
 */
import { MAX_CAPTIONS_UPLOAD_BYTES } from "@alexpricedev/billet-cms/contract";
import { CSRF_HEADER, UPLOAD_NAME_HEADER } from "@shared/protocol";
import type { BunRequest } from "bun";
import { videoOption } from "../../components/cms/video-upload";
import { getSessionContext, requireAuth } from "../../middleware/auth";
import {
  type CsrfCheckResult,
  checkCsrf,
  isRecoverableCsrfFailure,
} from "../../middleware/csrf";
import { allowSlowResponse } from "../../middleware/idle-timeout";
import { createCsrfToken } from "../../services/csrf";
import type { SessionContext } from "../../services/sessions";
import {
  createVideo,
  deleteVideo,
  getVideoById,
  getVideoUsage,
  listVideos,
  RECEIVE_MESSAGES,
  type ReceivedVideo,
  type ReceiveRefusal,
  receiveVideo,
  removeVideoCaptions,
  renameVideo,
  replaceVideo,
  setVideoCaptions,
  type UpdateVideoResult,
  type VideoIssue,
  type VideoRecord,
} from "../../services/videos";
import {
  VideoDeleteConfirm,
  VideoDetail,
  type VideoNotice,
  VideosList,
} from "../../templates/cms/videos";
import { render404 } from "../../utils/errors";
import { redirect, render } from "../../utils/response";
import { UUID_PATTERN } from "./params";

/** The outcome a redirect names in its query string, as the editor reads it. */
const NOTICES: Record<string, VideoNotice> = {
  uploaded: { kind: "success", message: "Video uploaded." },
  reused: {
    kind: "warning",
    message:
      "The library already had this video, so nothing was uploaded. This is the existing one.",
  },
  renamed: { kind: "success", message: "Name saved." },
  replaced: {
    kind: "success",
    message: "Video replaced. Everywhere it's used now plays the new one.",
  },
  unchanged: {
    kind: "warning",
    message: "That is the video already here, so nothing changed.",
  },
  captioned: { kind: "success", message: "Captions saved." },
  uncaptioned: { kind: "success", message: "Captions removed." },
  deleted: { kind: "success", message: "Video deleted." },
};

const noticeFrom = (req: BunRequest): VideoNotice | null => {
  const params = new URL(req.url).searchParams;
  const done = Object.keys(NOTICES).find((key) => params.get(key) === "1");
  return done ? NOTICES[done] : null;
};

/** The signed-in context every video route needs, or the redirect to get one. */
const context = async (req: BunRequest) => {
  const authRedirect = await requireAuth(req);
  if (authRedirect) return { redirect: authRedirect, ctx: null };
  const ctx = await getSessionContext(req);
  if (!ctx.user || !ctx.sessionId) {
    return { redirect: redirect("/sign-in"), ctx: null };
  }
  return { redirect: null, ctx };
};

const videoIdOf = (req: BunRequest): string | null => {
  const id = (req.params as { id: string }).id;
  return UUID_PATTERN.test(id) ? id : null;
};

const acceptsJson = (req: BunRequest): boolean =>
  (req.headers.get("accept") ?? "").toLowerCase().includes("application/json");

const refuse = (
  issues: VideoIssue[],
  status = 400,
  headers: Record<string, string> = {},
): Response =>
  Response.json(
    { errors: issues },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );

/**
 * Turn a failed token check into an answer the script can use. A stale but
 * authentic token gets a fresh one in the header, which the script spends once,
 * so an editor who left the form open all morning doesn't lose what they typed.
 */
const refuseCsrf = async (
  csrf: CsrfCheckResult & { ok: false },
  sessionId: string,
  path: string,
): Promise<Response> =>
  isRecoverableCsrfFailure(csrf)
    ? refuse(
        [
          {
            field: "file",
            message: "This page expired. Reload it and try again.",
          },
        ],
        403,
        { [CSRF_HEADER]: await createCsrfToken(sessionId, "POST", path) },
      )
    : csrf.response;

const RECEIVE_STATUS: Record<ReceiveRefusal, number> = {
  empty: 400,
  "too-large": 413,
  busy: 503,
  interrupted: 400,
};

/** The name the script sent beside the bytes, or a plain one if it is unreadable. */
const sentName = (req: BunRequest): string => {
  try {
    return decodeURIComponent(req.headers.get(UPLOAD_NAME_HEADER) ?? "");
  } catch {
    return "";
  }
};

/**
 * The shared half of both upload routes: who is asking, then the token, then
 * the body, in that order, so nobody signed out can fill the disk.
 */
const receive = async (
  req: BunRequest,
  path: string,
  store: (upload: {
    file: ReceivedVideo;
    filename: string;
    actorId: string | null;
  }) => Promise<Response>,
): Promise<Response> => {
  const { redirect: authRedirect, ctx } = await context(req);
  if (authRedirect || !ctx) {
    return refuse(
      [{ field: "file", message: "You're signed out. Sign in and try again." }],
      401,
    );
  }
  const csrf = await checkCsrf(req, { method: "POST", path });
  if (!csrf.ok) return refuseCsrf(csrf, ctx.sessionId as string, path);

  allowSlowResponse(req);
  const received = await receiveVideo(req.body, (file) =>
    store({ file, filename: sentName(req), actorId: ctx.user?.id ?? null }),
  );
  return received.ok
    ? received.value
    : refuse(
        [{ field: "file", message: RECEIVE_MESSAGES[received.reason] }],
        RECEIVE_STATUS[received.reason],
      );
};

/** A stored video as the script reads it, with where its own page is. */
const stored = (video: VideoRecord, outcome: string): Response =>
  Response.json(
    { ...videoOption(video), outcome },
    { headers: { "Cache-Control": "no-store" } },
  );

const GONE: VideoIssue = {
  field: "file",
  message: "This video has been deleted. Reload the page.",
};

const renderList = async (
  ctx: SessionContext,
  extras: { search?: string; notice?: VideoNotice | null } = {},
): Promise<Response> => {
  const sessionId = ctx.sessionId as string;
  const search = extras.search ?? "";
  const [videos, uploadCsrfToken, navCsrfToken] = await Promise.all([
    listVideos({ search }),
    createCsrfToken(sessionId, "POST", "/cms/videos/upload"),
    createCsrfToken(sessionId, "POST", "/auth/logout"),
  ]);
  return render(
    <VideosList
      user={ctx.user as NonNullable<SessionContext["user"]>}
      uploadCsrfToken={uploadCsrfToken}
      navCsrfToken={navCsrfToken}
      videos={videos}
      search={search}
      notice={extras.notice ?? null}
    />,
  );
};

const renderDetail = async (
  ctx: SessionContext,
  video: VideoRecord,
  extras: {
    notice?: VideoNotice | null;
    refused?: { name?: string; language?: string; issues: VideoIssue[] } | null;
  } = {},
): Promise<Response> => {
  const sessionId = ctx.sessionId as string;
  const token = (path: string) => createCsrfToken(sessionId, "POST", path);
  const [usage, rename, captions, replace, navCsrfToken] = await Promise.all([
    getVideoUsage(video.id),
    token(`/cms/videos/${video.id}`),
    token("/cms/videos/captions"),
    token(`/cms/videos/${video.id}/replace`),
    token("/auth/logout"),
  ]);
  return render(
    <VideoDetail
      user={ctx.user as NonNullable<SessionContext["user"]>}
      tokens={{ rename, captions, replace }}
      navCsrfToken={navCsrfToken}
      video={video}
      usage={usage}
      notice={extras.notice ?? null}
      refused={extras.refused ?? null}
    />,
  );
};

const renderDeleteConfirm = async (
  ctx: SessionContext,
  video: VideoRecord,
  changed = false,
): Promise<Response> => {
  const sessionId = ctx.sessionId as string;
  const [usage, csrfToken, navCsrfToken] = await Promise.all([
    getVideoUsage(video.id),
    createCsrfToken(sessionId, "POST", `/cms/videos/${video.id}/delete`),
    createCsrfToken(sessionId, "POST", "/auth/logout"),
  ]);
  return render(
    <VideoDeleteConfirm
      user={ctx.user as NonNullable<SessionContext["user"]>}
      csrfToken={csrfToken}
      navCsrfToken={navCsrfToken}
      video={video}
      usage={usage}
      changed={changed}
    />,
  );
};

export const videos = {
  /** Every video, the search, and the upload form. */
  async index(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const params = new URL(req.url).searchParams;
    return renderList(ctx, {
      notice: noticeFrom(req),
      search: (params.get("q") ?? "").trim().slice(0, 200),
    });
  },

  /** Store one video. Identical bytes answer with the video already here. */
  upload(req: BunRequest): Promise<Response> {
    return receive(req, "/cms/videos/upload", async (upload) => {
      const result = await createVideo(upload);
      return result.ok
        ? stored(result.video, result.reused ? "reused" : "uploaded")
        : refuse(result.issues);
    });
  },

  /** Give a video new bytes under the same id, so everywhere it's used follows. */
  async replace(req: BunRequest): Promise<Response> {
    const id = videoIdOf(req);
    if (!id) return refuse([GONE], 404);
    return receive(req, `/cms/videos/${id}/replace`, async (upload) => {
      const result = await replaceVideo(id, upload);
      if (result.ok) {
        return stored(
          result.video,
          result.unchanged ? "unchanged" : "replaced",
        );
      }
      return result.reason === "not-found"
        ? refuse([GONE], 404)
        : refuse(result.issues);
    });
  },

  /** One video's detail. */
  async show(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const id = videoIdOf(req);
    const video = id && (await getVideoById(id));
    if (!video) return render404();
    return renderDetail(ctx, video, { notice: noticeFrom(req) });
  },

  /** Rename a video. Only editors see the name. */
  async rename(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const id = videoIdOf(req);
    if (!id) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/videos/${id}`,
    });
    if (!csrf.ok) return csrf.response;

    const name = String((await req.formData()).get("name") ?? "");
    const result = await renameVideo(id, name, ctx.user?.id ?? null);
    if (result.ok) return redirect(`/cms/videos/${id}?renamed=1`);
    const video = result.reason === "invalid" ? await getVideoById(id) : null;
    if (result.reason === "not-found" || !video) return render404();
    return renderDetail(ctx, video, {
      refused: { name, issues: result.issues },
    });
  },

  /**
   * Set or remove a video's captions. The video is named in the body so that a
   * form holding many videos needs one token. The detail page posts here as a
   * plain form and is redirected; a form's upload control asks for JSON.
   */
  async captions(req: BunRequest): Promise<Response> {
    const json = acceptsJson(req);
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const path = "/cms/videos/captions";
    const csrf = await checkCsrf(req, { method: "POST", path });
    if (!csrf.ok) {
      return json
        ? refuseCsrf(csrf, ctx.sessionId as string, path)
        : csrf.response;
    }

    const form = await req.formData();
    const id = String(form.get("video") ?? "");
    const language = String(form.get("language") ?? "");
    const removing = form.get("remove") === "1";
    const file = form.get("captions");
    const actorId = ctx.user?.id ?? null;

    let result: UpdateVideoResult;
    if (!UUID_PATTERN.test(id)) {
      result = { ok: false, reason: "not-found" };
    } else if (removing) {
      result = await removeVideoCaptions(id, actorId);
    } else {
      // One byte past the cap is enough for the check to refuse it.
      const bytes =
        file instanceof File
          ? await file.slice(0, MAX_CAPTIONS_UPLOAD_BYTES + 1).bytes()
          : new Uint8Array();
      result = await setVideoCaptions(id, { bytes, language, actorId });
    }

    if (result.ok) {
      const outcome = removing ? "uncaptioned" : "captioned";
      return json
        ? stored(result.video, outcome)
        : redirect(`/cms/videos/${id}?${outcome}=1`);
    }
    if (result.reason === "not-found") {
      return json ? refuse([GONE], 404) : render404();
    }
    if (json) return refuse(result.issues);
    const video = await getVideoById(id);
    if (!video) return render404();
    return renderDetail(ctx, video, {
      refused: { language, issues: result.issues },
    });
  },

  /** The confirm step, listing where the video is used. */
  async confirmDelete(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const id = videoIdOf(req);
    const video = id && (await getVideoById(id));
    if (!video) return render404();
    return renderDeleteConfirm(ctx, video);
  },

  /** Delete a video, on the same terms as a file: see `files.destroy`. */
  async destroy(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const id = videoIdOf(req);
    if (!id) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/videos/${id}/delete`,
    });
    if (!csrf.ok) return csrf.response;

    const seenUses = Number((await req.formData()).get("uses") ?? 0) || 0;
    const result = await deleteVideo(id, { seenUses });
    if (result.ok) return redirect("/cms/videos?deleted=1");
    const video = result.reason === "in-use" ? await getVideoById(id) : null;
    return video ? renderDeleteConfirm(ctx, video, true) : render404();
  },
};
