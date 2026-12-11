/**
 * The Files screens: the library list with its upload form, one file's detail
 * (rename, replace, what links to it), and the delete confirm.
 *
 * Every write goes through `services/files`, the same functions the MCP file
 * tools call, so the sniffed type, the size cap and the in-use check hold
 * whoever sent the file. Each form is a plain POST to its own path with a CSRF
 * token bound to that path alone; a success redirects, and a refusal
 * re-renders the screen with the issue beside the field. Nothing here needs
 * JavaScript.
 */
import type { BunRequest } from "bun";
import { getSessionContext, requireAuth } from "../../middleware/auth";
import { checkCsrf } from "../../middleware/csrf";
import { createCsrfToken } from "../../services/csrf";
import {
  createFile,
  deleteFile,
  type FileIssue,
  type FileRecord,
  getFileById,
  getFileUsage,
  listFiles,
  renameFile,
  replaceFile,
} from "../../services/files";
import type { SessionContext } from "../../services/sessions";
import {
  FileDeleteConfirm,
  FileDetail,
  type FileNotice,
  FilesList,
} from "../../templates/cms/files";
import { render404 } from "../../utils/errors";
import { redirect, render } from "../../utils/response";
import { UUID_PATTERN } from "./params";

/** The outcome a redirect names in its query string, as the editor reads it. */
const NOTICES: Record<string, FileNotice> = {
  uploaded: { kind: "success", message: "File uploaded." },
  reused: {
    kind: "warning",
    message:
      "The library already had this file, so nothing was uploaded. This is the existing one.",
  },
  renamed: { kind: "success", message: "Name saved." },
  replaced: {
    kind: "success",
    message: "File replaced. Every link to it now opens the new one.",
  },
  unchanged: {
    kind: "warning",
    message: "That PDF is the one this file already holds, so nothing changed.",
  },
  deleted: { kind: "success", message: "File deleted." },
};

const noticeFrom = (req: BunRequest): FileNotice | null => {
  const params = new URL(req.url).searchParams;
  const done = Object.keys(NOTICES).find((key) => params.get(key) === "1");
  return done ? NOTICES[done] : null;
};

/** The signed-in context every file route needs, or the redirect to get one. */
const context = async (req: BunRequest) => {
  const authRedirect = await requireAuth(req);
  if (authRedirect) return { redirect: authRedirect, ctx: null };
  const ctx = await getSessionContext(req);
  if (!ctx.user || !ctx.sessionId) {
    return { redirect: redirect("/sign-in"), ctx: null };
  }
  return { redirect: null, ctx };
};

const fileIdOf = (req: BunRequest): string | null => {
  const id = (req.params as { id: string }).id;
  return UUID_PATTERN.test(id) ? id : null;
};

/** The uploaded file's bytes and name, or `null` when the form carried none. */
const readUpload = async (
  form: FormData,
): Promise<{ bytes: Uint8Array; filename: string } | null> => {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return null;
  return {
    bytes: new Uint8Array(await file.arrayBuffer()),
    filename: file.name,
  };
};

const NO_FILE: FileIssue = {
  field: "file",
  message: "Choose a PDF to upload.",
};

const renderList = async (
  ctx: SessionContext,
  extras: {
    search?: string;
    notice?: FileNotice | null;
    refused?: { name: string; issues: FileIssue[] } | null;
  } = {},
): Promise<Response> => {
  const sessionId = ctx.sessionId as string;
  const search = extras.search ?? "";
  const [files, csrfToken, navCsrfToken] = await Promise.all([
    listFiles({ search }),
    createCsrfToken(sessionId, "POST", "/cms/files"),
    createCsrfToken(sessionId, "POST", "/auth/logout"),
  ]);
  return render(
    <FilesList
      user={ctx.user as NonNullable<SessionContext["user"]>}
      csrfToken={csrfToken}
      navCsrfToken={navCsrfToken}
      files={files}
      search={search}
      notice={extras.notice ?? null}
      refused={extras.refused ?? null}
    />,
  );
};

const renderDetail = async (
  ctx: SessionContext,
  file: FileRecord,
  extras: {
    notice?: FileNotice | null;
    refused?: { name?: string; issues: FileIssue[] } | null;
  } = {},
): Promise<Response> => {
  const sessionId = ctx.sessionId as string;
  const [usage, renameCsrfToken, replaceCsrfToken, navCsrfToken] =
    await Promise.all([
      getFileUsage(file.id),
      createCsrfToken(sessionId, "POST", `/cms/files/${file.id}`),
      createCsrfToken(sessionId, "POST", `/cms/files/${file.id}/replace`),
      createCsrfToken(sessionId, "POST", "/auth/logout"),
    ]);
  return render(
    <FileDetail
      user={ctx.user as NonNullable<SessionContext["user"]>}
      renameCsrfToken={renameCsrfToken}
      replaceCsrfToken={replaceCsrfToken}
      navCsrfToken={navCsrfToken}
      file={file}
      usage={usage}
      notice={extras.notice ?? null}
      refused={extras.refused ?? null}
    />,
  );
};

const renderDeleteConfirm = async (
  ctx: SessionContext,
  file: FileRecord,
  changed = false,
): Promise<Response> => {
  const sessionId = ctx.sessionId as string;
  const [usage, csrfToken, navCsrfToken] = await Promise.all([
    getFileUsage(file.id),
    createCsrfToken(sessionId, "POST", `/cms/files/${file.id}/delete`),
    createCsrfToken(sessionId, "POST", "/auth/logout"),
  ]);
  return render(
    <FileDeleteConfirm
      user={ctx.user as NonNullable<SessionContext["user"]>}
      csrfToken={csrfToken}
      navCsrfToken={navCsrfToken}
      file={file}
      usage={usage}
      changed={changed}
    />,
  );
};

export const files = {
  /** Every file, the search, and the upload form. */
  async index(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const params = new URL(req.url).searchParams;
    return renderList(ctx, {
      notice: noticeFrom(req),
      search: (params.get("q") ?? "").trim().slice(0, 200),
    });
  },

  /** Upload a PDF, then open it. Identical bytes open the existing file. */
  async upload(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const csrf = await checkCsrf(req, { method: "POST", path: "/cms/files" });
    if (!csrf.ok) return csrf.response;

    const form = await req.formData();
    const name = String(form.get("name") ?? "");
    const upload = await readUpload(form);
    if (!upload) {
      return renderList(ctx, { refused: { name, issues: [NO_FILE] } });
    }

    const result = await createFile({
      ...upload,
      name,
      actorId: ctx.user?.id ?? null,
    });
    if (!result.ok) {
      return renderList(ctx, { refused: { name, issues: result.issues } });
    }
    return redirect(
      `/cms/files/${result.file.id}?${result.reused ? "reused" : "uploaded"}=1`,
    );
  },

  /** One file's detail. */
  async show(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const fileId = fileIdOf(req);
    const file = fileId && (await getFileById(fileId));
    if (!file) return render404();
    return renderDetail(ctx, file, { notice: noticeFrom(req) });
  },

  /** Rename a file. Its address and every link stay as they are. */
  async rename(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const fileId = fileIdOf(req);
    if (!fileId) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/files/${fileId}`,
    });
    if (!csrf.ok) return csrf.response;

    const name = String((await req.formData()).get("name") ?? "");
    const result = await renameFile(fileId, name, ctx.user?.id ?? null);
    if (result.ok) return redirect(`/cms/files/${fileId}?renamed=1`);
    if (result.reason === "not-found") return render404();
    const file = await getFileById(fileId);
    if (!file) return render404();
    return renderDetail(ctx, file, {
      refused: { name, issues: result.issues },
    });
  },

  /** Give a file new bytes under the same id, so every link follows. */
  async replace(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const fileId = fileIdOf(req);
    if (!fileId) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/files/${fileId}/replace`,
    });
    if (!csrf.ok) return csrf.response;

    const upload = await readUpload(await req.formData());
    const result = upload
      ? await replaceFile(fileId, { ...upload, actorId: ctx.user?.id ?? null })
      : { ok: false as const, reason: "invalid" as const, issues: [NO_FILE] };
    if (result.ok) {
      return redirect(
        `/cms/files/${fileId}?${result.unchanged ? "unchanged" : "replaced"}=1`,
      );
    }
    if (result.reason === "not-found") return render404();
    const file = await getFileById(fileId);
    if (!file) return render404();
    return renderDetail(ctx, file, { refused: { issues: result.issues } });
  },

  /** The confirm step, listing what links to the file. */
  async confirmDelete(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const fileId = fileIdOf(req);
    const file = fileId && (await getFileById(fileId));
    if (!file) return render404();
    return renderDeleteConfirm(ctx, file);
  },

  /**
   * Delete a file. The confirm posts how many uses it showed: a delete goes
   * ahead over those, and one that finds more comes back to the confirm with
   * the new list rather than deleting over a use nobody saw.
   */
  async destroy(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const fileId = fileIdOf(req);
    if (!fileId) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/files/${fileId}/delete`,
    });
    if (!csrf.ok) return csrf.response;

    const seenUses = Number((await req.formData()).get("uses") ?? 0) || 0;
    const result = await deleteFile(fileId, { seenUses });
    if (result.ok) return redirect("/cms/files?deleted=1");
    if (result.reason === "not-found") return render404();
    const file = await getFileById(fileId);
    if (!file) return render404();
    return renderDeleteConfirm(ctx, file, true);
  },
};
