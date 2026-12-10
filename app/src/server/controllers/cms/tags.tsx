/**
 * The Tags screen: list, add, rename and delete the tags records carry.
 *
 * Every write goes through `services/content/tags`, the same functions the MCP
 * tag tools call, so a slug is checked the same way whoever sent it. Each form
 * posts to its own path with a CSRF token bound to that path alone; a success
 * redirects back to the list, and a refusal re-renders it with the editor's
 * words and the issue beside the field.
 */
import type { BunRequest } from "bun";
import { getSessionContext, requireAuth } from "../../middleware/auth";
import { checkCsrf } from "../../middleware/csrf";
import {
  countTagUses,
  createTag,
  deleteTag,
  listTags,
  type TagWriteResult,
  updateTag,
} from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import type { SessionContext } from "../../services/sessions";
import { type TagFormState, TagsPage } from "../../templates/cms/tags";
import { render404 } from "../../utils/errors";
import { redirect, render } from "../../utils/response";
import { UUID_PATTERN } from "./params";

const NOTICES: Record<string, string> = {
  added: "Tag added.",
  saved: "Tag saved.",
  deleted: "Tag deleted.",
};

const renderPage = async (
  ctx: SessionContext,
  extras: { notice?: string | null; refused?: TagFormState | null } = {},
): Promise<Response> => {
  const sessionId = ctx.sessionId as string;
  const [tags, uses] = await Promise.all([listTags(), countTagUses()]);
  const [createToken, navCsrfToken] = await Promise.all([
    createCsrfToken(sessionId, "POST", "/cms/tags"),
    createCsrfToken(sessionId, "POST", "/auth/logout"),
  ]);
  const saveCsrfTokens: Record<string, string> = {};
  const deleteCsrfTokens: Record<string, string> = {};
  for (const tag of tags) {
    saveCsrfTokens[tag.id] = await createCsrfToken(
      sessionId,
      "POST",
      `/cms/tags/${tag.id}`,
    );
    deleteCsrfTokens[tag.id] = await createCsrfToken(
      sessionId,
      "POST",
      `/cms/tags/${tag.id}/delete`,
    );
  }

  return render(
    <TagsPage
      user={ctx.user as NonNullable<SessionContext["user"]>}
      navCsrfToken={navCsrfToken}
      createCsrfToken={createToken}
      saveCsrfTokens={saveCsrfTokens}
      deleteCsrfTokens={deleteCsrfTokens}
      tags={tags}
      uses={uses}
      notice={extras.notice ?? null}
      refused={extras.refused ?? null}
    />,
  );
};

/** The signed-in context every tag route needs, or the redirect to get one. */
const context = async (req: BunRequest) => {
  const authRedirect = await requireAuth(req);
  if (authRedirect) return { redirect: authRedirect, ctx: null };
  const ctx = await getSessionContext(req);
  if (!ctx.user || !ctx.sessionId) {
    return { redirect: redirect("/sign-in"), ctx: null };
  }
  return { redirect: null, ctx };
};

const readInput = async (req: BunRequest) => {
  const form = await req.formData();
  return {
    slug: String(form.get("slug") ?? ""),
    label: String(form.get("label") ?? ""),
  };
};

/** The response to a write: back to the list, or the form with its issues. */
const answer = (
  ctx: SessionContext,
  result: TagWriteResult,
  tagId: string | null,
  input: { slug: string; label: string },
  done: string,
): Promise<Response> | Response => {
  if (result.ok) return redirect(`/cms/tags?${done}=1`);
  if (result.reason === "not-found") return render404();
  return renderPage(ctx, {
    refused: { tagId, ...input, issues: result.issues },
  });
};

export const tags = {
  /** Every tag, and the form that adds one. */
  async index(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const params = new URL(req.url).searchParams;
    const done = Object.keys(NOTICES).find((key) => params.get(key) === "1");
    return renderPage(ctx, { notice: done ? NOTICES[done] : null });
  },

  /** Add a tag. */
  async create(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const csrf = await checkCsrf(req, { method: "POST", path: "/cms/tags" });
    if (!csrf.ok) return csrf.response;

    const input = await readInput(req);
    return answer(ctx, await createTag(input), null, input, "added");
  },

  /** Rename a tag: its name, its slug, or both. */
  async save(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const tagId = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(tagId)) return render404();

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/tags/${tagId}`,
    });
    if (!csrf.ok) return csrf.response;

    const input = await readInput(req);
    return answer(ctx, await updateTag(tagId, input), tagId, input, "saved");
  },

  /** Delete a tag. Records keep the id, which simply matches nothing. */
  async remove(req: BunRequest): Promise<Response> {
    const { redirect: authRedirect, ctx } = await context(req);
    if (authRedirect || !ctx) return authRedirect ?? render404();

    const tagId = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(tagId)) return render404();

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/tags/${tagId}/delete`,
    });
    if (!csrf.ok) return csrf.response;

    if (!(await deleteTag(tagId))) return render404();
    return redirect("/cms/tags?deleted=1");
  },
};
