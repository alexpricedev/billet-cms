import type { BunRequest } from "bun";
import { getSessionContext, requireAuth } from "../../middleware/auth";
import { checkCsrf, isRecoverableCsrfFailure } from "../../middleware/csrf";
import {
  applyRowAction,
  discardMenuDraft,
  getLatestRevision,
  getMenuById,
  getRevisionById,
  itemsFromRows,
  listMenuHistory,
  listMenuStates,
  listMenus,
  listPageOptions,
  type MenuRecord,
  type MenuRow,
  menuItemsOf,
  type PlacedIssues,
  parseRowAction,
  placeIssues,
  publishMenu,
  type RevisionConflict,
  readMenuRows,
  restoreMenuRevision,
  rowsFromItems,
  saveMenuDraft,
} from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { listFileOptions } from "../../services/files";
import type { SessionContext } from "../../services/sessions";
import { MenuForm, MenuUnavailable } from "../../templates/cms/menu-form";
import { MenuHistory } from "../../templates/cms/menu-history";
import { MenusList } from "../../templates/cms/menus";
import { render404 } from "../../utils/errors";
import { redirect, render } from "../../utils/response";
import { historyNotice } from "./history";
import { nonEmpty, UUID_PATTERN } from "./params";
import { formNotice, type Notice } from "./slot";

interface MenuFormExtras {
  issues?: PlacedIssues | null;
  formErrors?: string[];
  conflict?: RevisionConflict | null;
  refusedPublish?: boolean;
  notice?: Notice | null;
  /** The row a row action left the editor at. */
  openRow?: number | null;
  /** The rows came from a row action, so no revision holds them. */
  unsavedRows?: boolean;
}

/**
 * Render the menu editor around a set of rows.
 *
 * The GET, every row action, a refused save and a refused publish all come
 * through here, so the status line and the Publish button always describe the
 * newest revision rather than what the editor posted, and every render mints a
 * fresh CSRF token.
 */
const renderMenuForm = async (
  ctx: SessionContext,
  menu: MenuRecord,
  rows: MenuRow[],
  baseRevisionId: string | null,
  extras: MenuFormExtras = {},
): Promise<Response> => {
  const sessionId = ctx.sessionId as string;
  const latest = await getLatestRevision("menu", menu.id);
  const published = menu.publishedRevisionId
    ? await getRevisionById(menu.publishedRevisionId)
    : null;

  const [
    formCsrfToken,
    publishCsrfToken,
    discardCsrfToken,
    navCsrfToken,
    pages,
    files,
  ] = await Promise.all([
    createCsrfToken(sessionId, "POST", `/cms/menus/${menu.id}`),
    createCsrfToken(sessionId, "POST", `/cms/menus/${menu.id}/publish`),
    createCsrfToken(sessionId, "POST", `/cms/menus/${menu.id}/discard`),
    createCsrfToken(sessionId, "POST", "/auth/logout"),
    listPageOptions(),
    listFileOptions(),
  ]);

  return render(
    <MenuForm
      user={ctx.user as NonNullable<SessionContext["user"]>}
      formCsrfToken={formCsrfToken}
      publishCsrfToken={publishCsrfToken}
      discardCsrfToken={discardCsrfToken}
      navCsrfToken={navCsrfToken}
      menu={menu}
      rows={rows}
      pages={pages}
      files={files}
      baseRevisionId={baseRevisionId}
      latestRevisionId={latest?.id ?? null}
      latestRevisionAt={latest?.createdAt ?? null}
      publishedRevisionId={menu.publishedRevisionId}
      publishedRevisionAt={published?.createdAt ?? null}
      issues={extras.issues ?? null}
      formErrors={extras.formErrors}
      conflict={extras.conflict ?? null}
      refusedPublish={extras.refusedPublish ?? false}
      notice={extras.notice ?? null}
      openRow={extras.openRow ?? null}
      unsavedRows={extras.unsavedRows ?? false}
    />,
  );
};

/** A menu the site no longer declares: kept, flagged, read-only. */
const renderUnavailable = async (
  ctx: SessionContext,
  menu: MenuRecord,
): Promise<Response> => {
  const navCsrfToken = await createCsrfToken(
    ctx.sessionId as string,
    "POST",
    "/auth/logout",
  );
  return render(
    <MenuUnavailable
      user={ctx.user as NonNullable<SessionContext["user"]>}
      menu={menu}
      navCsrfToken={navCsrfToken}
    />,
  );
};

/** The signed-in context and the menu a `/cms/menus/:id…` route names. */
const loadMenu = async (
  req: BunRequest,
): Promise<
  | { response: Response }
  | { ctx: SessionContext; menu: MenuRecord | null; menuId: string }
> => {
  const authRedirect = await requireAuth(req);
  if (authRedirect) return { response: authRedirect };

  const ctx = await getSessionContext(req);
  if (!ctx.user || !ctx.sessionId) return { response: redirect("/sign-in") };

  const menuId = (req.params as { id: string }).id;
  if (!UUID_PATTERN.test(menuId)) return { response: render404() };

  return { ctx, menu: await getMenuById(menuId), menuId };
};

export const menus = {
  /** Every menu the site still declares, in its order. */
  async index(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const ctx = await getSessionContext(req);
    if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");

    const [all, states, navCsrfToken] = await Promise.all([
      listMenus(),
      listMenuStates(),
      createCsrfToken(ctx.sessionId, "POST", "/auth/logout"),
    ]);

    return render(
      <MenusList
        user={ctx.user}
        navCsrfToken={navCsrfToken}
        menus={all.filter((menu) => menu.removedAt === null)}
        states={states}
      />,
    );
  },
};

export const menuForm = {
  async index(req: BunRequest): Promise<Response> {
    const loaded = await loadMenu(req);
    if ("response" in loaded) return loaded.response;
    const { ctx, menu } = loaded;
    if (!menu) return render404();
    if (menu.removedAt) return renderUnavailable(ctx, menu);

    const latest = await getLatestRevision("menu", menu.id);
    return renderMenuForm(
      ctx,
      menu,
      rowsFromItems(menuItemsOf(latest?.content)),
      latest?.id ?? null,
      { notice: formNotice(new URL(req.url).searchParams) },
    );
  },

  /**
   * Save the draft, or apply one row action and show the result unsaved.
   *
   * Both are this one POST: the row buttons are submit buttons of the same
   * form, so a row action carries everything the editor has typed and gives it
   * straight back. Only a post without an action writes a revision.
   */
  async create(req: BunRequest): Promise<Response> {
    const loaded = await loadMenu(req);
    if ("response" in loaded) return loaded.response;
    const { ctx, menuId } = loaded;

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/menus/${menuId}`,
    });
    if (!csrf.ok && !isRecoverableCsrfFailure(csrf)) return csrf.response;

    const menu = loaded.menu;
    if (!menu) return render404();
    if (menu.removedAt) return renderUnavailable(ctx, menu);

    const formData = await req.formData();
    const baseRevisionId = nonEmpty(formData.get("base_revision"));
    const posted = readMenuRows(formData);

    // The page expired while it was open: show what they posted behind a
    // fresh token, and do nothing else with it.
    if (!csrf.ok) {
      return renderMenuForm(ctx, menu, posted, baseRevisionId, {
        formErrors: [
          "This page expired while it was open. Your menu is shown below — save again to keep it.",
        ],
      });
    }

    const action = parseRowAction(formData.get("row_action"));
    if (action) {
      const { rows, focus } = applyRowAction(posted, action, menu);
      return renderMenuForm(ctx, menu, rows, baseRevisionId, {
        // What is left after a removal is a neighbour nobody asked to edit.
        openRow: action.kind === "remove" ? null : focus,
        unsavedRows: true,
      });
    }

    const built = itemsFromRows(posted, menu.depth);
    if (!built.ok) {
      const byRow = new Map(
        built.issues.map((issue) => [
          issue.row,
          new Map([["row", [issue.message]]]),
        ]),
      );
      return renderMenuForm(ctx, menu, posted, baseRevisionId, {
        issues: { byRow, menu: [] },
      });
    }

    const result = await saveMenuDraft({
      menuId: menu.id,
      menu,
      content: { items: built.items },
      baseRevisionId,
      actorId: ctx.user?.id ?? null,
    });

    if (!result.ok && result.reason === "invalid") {
      return renderMenuForm(ctx, menu, posted, baseRevisionId, {
        issues: placeIssues(result.issues, built.paths),
      });
    }
    if (!result.ok) {
      // A newer revision exists. Point the form at it, so a second save is an
      // overwrite of the version the editor has now been told about.
      return renderMenuForm(ctx, menu, posted, result.newer.revisionId, {
        conflict: result.newer,
      });
    }

    return redirect(`/cms/menus/${menu.id}?saved=1`);
  },
};

export const menuPublish = {
  /** Make the draft the editor saw live, refusing if a newer one exists. */
  async publish(req: BunRequest): Promise<Response> {
    const loaded = await loadMenu(req);
    if ("response" in loaded) return loaded.response;
    const { ctx, menuId } = loaded;

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/menus/${menuId}/publish`,
    });
    if (!csrf.ok) return csrf.response;

    const menu = loaded.menu;
    if (!menu) return render404();
    if (menu.removedAt) return redirect(`/cms/menus/${menuId}`);

    const formData = await req.formData();
    const revisionId = nonEmpty(formData.get("revision"));
    if (revisionId && !UUID_PATTERN.test(revisionId)) {
      return redirect(`/cms/menus/${menuId}?publish=stale`);
    }

    const result = await publishMenu({
      menuId,
      menu,
      ...(revisionId ? { revisionId, requireLatest: true } : {}),
    });
    if (result.ok) return redirect(`/cms/menus/${menuId}?published=1`);
    if (result.reason === "stale") {
      return redirect(`/cms/menus/${menuId}?publish=stale`);
    }
    if (result.reason === "invalid") {
      // The draft no longer fits the menu (a deploy tightened its depth or
      // cap): show it with the issues on its rows, as a refused save does.
      const revision = revisionId
        ? await getRevisionById(revisionId)
        : await getLatestRevision("menu", menuId);
      const rows = rowsFromItems(menuItemsOf(revision?.content));
      const built = itemsFromRows(rows, Number.POSITIVE_INFINITY);
      return renderMenuForm(ctx, menu, rows, revision?.id ?? null, {
        issues: placeIssues(result.issues, built.ok ? built.paths : []),
        refusedPublish: true,
      });
    }
    return redirect(`/cms/menus/${menuId}?publish=empty`);
  },

  /** Go back to the live revision, keeping the draft in History. */
  async discard(req: BunRequest): Promise<Response> {
    const loaded = await loadMenu(req);
    if ("response" in loaded) return loaded.response;
    const { ctx, menuId } = loaded;

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/menus/${menuId}/discard`,
    });
    if (!csrf.ok) return csrf.response;

    const menu = loaded.menu;
    if (!menu) return render404();
    if (menu.removedAt) return redirect(`/cms/menus/${menuId}`);

    const result = await discardMenuDraft({
      menuId,
      actorId: ctx.user?.id ?? null,
    });
    return redirect(
      `/cms/menus/${menuId}?${result.ok ? "discarded=1" : "discard=none"}`,
    );
  },

  /** Copy a historical revision into a new draft. */
  async restore(req: BunRequest): Promise<Response> {
    const loaded = await loadMenu(req);
    if ("response" in loaded) return loaded.response;
    const { ctx, menuId } = loaded;

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/menus/${menuId}/restore`,
    });
    if (!csrf.ok) return csrf.response;

    const menu = loaded.menu;
    if (!menu) return render404();
    if (menu.removedAt) return redirect(`/cms/menus/${menuId}`);

    const formData = await req.formData();
    const revisionId = nonEmpty(formData.get("revision"));
    if (!revisionId) {
      return redirect(`/cms/menus/${menuId}/history?error=missing`);
    }
    if (!UUID_PATTERN.test(revisionId)) {
      return redirect(`/cms/menus/${menuId}/history?error=not-found`);
    }

    const result = await restoreMenuRevision({
      menuId,
      menu,
      revisionId,
      actorId: ctx.user?.id ?? null,
    });
    if (!result.ok) {
      return redirect(`/cms/menus/${menuId}/history?error=not-found`);
    }
    return redirect(`/cms/menus/${menuId}?restored=1`);
  },
};

export const menuHistory = {
  async index(req: BunRequest): Promise<Response> {
    const loaded = await loadMenu(req);
    if ("response" in loaded) return loaded.response;
    const { ctx, menu } = loaded;
    if (!menu) return render404();

    const params = new URL(req.url).searchParams;
    const beforeParam = params.get("before");
    const before =
      beforeParam && UUID_PATTERN.test(beforeParam) ? beforeParam : null;
    const page = await listMenuHistory(menu, { before });

    const [restoreCsrfToken, navCsrfToken] = await Promise.all([
      createCsrfToken(
        ctx.sessionId as string,
        "POST",
        `/cms/menus/${menu.id}/restore`,
      ),
      createCsrfToken(ctx.sessionId as string, "POST", "/auth/logout"),
    ]);

    const oldest = page.revisions[page.revisions.length - 1];
    const olderHref =
      page.hasOlder && oldest
        ? `/cms/menus/${menu.id}/history?before=${oldest.id}`
        : null;

    return render(
      <MenuHistory
        user={ctx.user as NonNullable<SessionContext["user"]>}
        menu={menu}
        revisions={page.revisions}
        olderHref={olderHref}
        restoreCsrfToken={restoreCsrfToken}
        navCsrfToken={navCsrfToken}
        notice={historyNotice(params)}
      />,
    );
  },
};
