import { narrowImagesSentence } from "@shared/image-guidance";
import type { BunRequest } from "bun";
import { getSessionContext, requireAuth } from "../../middleware/auth";
import { checkCsrf, isRecoverableCsrfFailure } from "../../middleware/csrf";
import {
  type DraftRef,
  discardPendingDraft,
  formatDraftRef,
  getPageById,
  listPendingDrafts,
  type PendingDraft,
  parseDraftRef,
  publishDraft,
} from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import type { SessionContext } from "../../services/sessions";
import {
  countDrafts,
  DraftsConfirm,
  DraftsList,
  type DraftsNotice,
  type DraftsView,
  draftKey,
  draftsHref,
  draftsView,
} from "../../templates/cms/drafts";
import { redirect, render } from "../../utils/response";
import { warningsFrom, warningsParam } from "./params";
import { previewRedirect } from "./preview";

type SignedIn = SessionContext & {
  user: NonNullable<SessionContext["user"]>;
  sessionId: string;
};

const signedIn = async (req: BunRequest): Promise<SignedIn | Response> => {
  const authRedirect = await requireAuth(req);
  if (authRedirect) return authRedirect;
  const ctx = await getSessionContext(req);
  if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");
  return ctx as SignedIn;
};

const ACTIONS = ["confirm", "publish", "discard", "preview"] as const;
type Action = (typeof ACTIONS)[number];

const actionPath = (action: Action) => `/cms/drafts/${action}`;

const mint = (ctx: SignedIn, path: string): Promise<string> =>
  createCsrfToken(ctx.sessionId, "POST", path);

/** The banner after a publish that refused something. */
const refusedNotice = (
  published: number,
  refusals: ReadonlyMap<string, string>,
  waiting: readonly PendingDraft[],
): DraftsNotice => {
  // A refused draft that has since left the list has no row to carry its
  // reason, so the banner accounts for it.
  const onPage = waiting.filter((draft) =>
    refusals.has(draftKey(draft)),
  ).length;
  const left = refusals.size - onPage;
  const details = [
    ...(onPage > 0
      ? [
          `${countDrafts(onPage)} couldn't be published. ${onPage === 1 ? "The reason is on it" : "The reasons are on them"} below.`,
        ]
      : []),
    ...(left > 0
      ? [
          `${countDrafts(left)} left this list while the page was open: someone published, discarded or deleted ${left === 1 ? "it" : "them"}.`,
        ]
      : []),
  ];
  return {
    tone: "warning",
    title:
      published > 0
        ? `${countDrafts(published)} published.`
        : "Nothing was published.",
    detail: details.join(" "),
  };
};

const renderList = async (
  ctx: SignedIn,
  view: DraftsView,
  extras: {
    notice?: DraftsNotice | null;
    /** Why each draft was refused, and how many others were published. */
    refusals?: ReadonlyMap<string, string>;
    published?: number;
  } = {},
): Promise<Response> => {
  const [drafts, nav, ...minted] = await Promise.all([
    listPendingDrafts(),
    mint(ctx, "/auth/logout"),
    ...ACTIONS.map((action) => mint(ctx, actionPath(action))),
  ]);
  const [confirm, publish, discard, preview] = minted;

  const refusals = extras.refusals ?? new Map<string, string>();
  return render(
    <DraftsList
      // The count was read before this request published or discarded anything.
      user={{ ...ctx.user, draftCount: drafts.length }}
      navCsrfToken={nav}
      drafts={drafts}
      view={view}
      tokens={{ confirm, publish, discard, preview }}
      notice={
        refusals.size > 0
          ? refusedNotice(extras.published ?? 0, refusals, drafts)
          : extras.notice
      }
      refusals={refusals}
    />,
  );
};

/**
 * The confirm page for these refs, or the list when none is still waiting. Each
 * keeps the revision it was posted with, so a draft someone saved again since
 * is refused by Publish rather than published unread.
 */
const renderConfirm = async (
  ctx: SignedIn,
  view: DraftsView,
  refs: readonly DraftRef[],
  notice: DraftsNotice | null = null,
): Promise<Response> => {
  const posted = new Map(refs.map((ref) => [draftKey(ref), ref]));
  const drafts = (await listPendingDrafts()).flatMap((draft) => {
    const ref = posted.get(draftKey(draft));
    return ref ? [{ draft, ref: formatDraftRef(ref) }] : [];
  });
  if (drafts.length === 0) {
    return renderList(ctx, view, {
      notice: {
        tone: "warning",
        title:
          refs.length === 0
            ? "Tick a draft first, then publish."
            : "Those drafts are no longer waiting.",
      },
    });
  }
  const [csrfToken, nav] = await Promise.all([
    mint(ctx, actionPath("publish")),
    mint(ctx, "/auth/logout"),
  ]);
  return render(
    <DraftsConfirm
      user={ctx.user}
      navCsrfToken={nav}
      csrfToken={csrfToken}
      drafts={drafts}
      view={view}
      notice={notice}
    />,
  );
};

interface Posted {
  ctx: SignedIn;
  view: DraftsView;
  /** The drafts named, once each; a malformed one is dropped. */
  refs: DraftRef[];
  /** The page sat open past its token's life: nothing may be written. */
  expired: boolean;
}

/** Everything a POST here checks before it does anything. */
const readPost = async (
  req: BunRequest,
  action: Action,
): Promise<Posted | Response> => {
  const ctx = await signedIn(req);
  if (ctx instanceof Response) return ctx;
  const csrf = await checkCsrf(req, {
    method: "POST",
    path: actionPath(action),
  });
  if (!csrf.ok && !isRecoverableCsrfFailure(csrf)) return csrf.response;

  const formData = await req.formData();
  const refs = new Map<string, DraftRef>();
  for (const value of formData.getAll("draft")) {
    const ref = parseDraftRef(value);
    if (ref) refs.set(draftKey(ref), ref);
  }
  return {
    ctx,
    view: draftsView(formData),
    refs: [...refs.values()],
    expired: !csrf.ok,
  };
};

const EXPIRED = "This page was open for a while, so nothing was";

const positive = (params: URLSearchParams, name: string): number => {
  const raw = params.get(name);
  return raw !== null && /^\d{1,5}$/.test(raw) ? Number(raw) : 0;
};

const PICKED_UP = "The site picks the changes up within seconds.";

const listNotice = (params: URLSearchParams): DraftsNotice | null => {
  const published = positive(params, "published");
  if (published > 0) {
    const narrow = warningsFrom(params);
    return {
      tone: narrow > 0 ? "warning" : "success",
      title: `${countDrafts(published)} published.`,
      detail:
        narrow > 0 ? `${PICKED_UP} ${narrowImagesSentence(narrow)}` : PICKED_UP,
    };
  }
  if (params.get("discarded") === "1") {
    return {
      tone: "success",
      title: "Draft discarded.",
      detail: "The live version stays as it is.",
    };
  }
  if (params.get("discard") === "stale") {
    return {
      tone: "warning",
      title: "Nothing was discarded.",
      detail:
        "Someone saved a newer draft while this page was open. Review it first.",
    };
  }
  if (params.get("discard") === "none") {
    return { tone: "warning", title: "There was no draft to discard." };
  }
  if (params.get("preview") === "failed") {
    return {
      tone: "error",
      title: "The preview couldn't be opened.",
      detail: "Try again in a moment.",
    };
  }
  return null;
};

/** The Drafts page: everything waiting for Publish, and publishing it. */
export const drafts = {
  async index(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const params = new URL(req.url).searchParams;
    return renderList(ctx, draftsView(params), { notice: listNotice(params) });
  },

  /** List the ticked drafts and ask. Writes nothing. */
  async confirm(req: BunRequest): Promise<Response> {
    const post = await readPost(req, "confirm");
    if (post instanceof Response) return post;
    return renderConfirm(post.ctx, post.view, post.refs);
  },

  /**
   * Publish each draft named, in turn. One that is refused doesn't stop the
   * others: they are separate pages, and the refusal is shown on its row.
   */
  async publish(req: BunRequest): Promise<Response> {
    const post = await readPost(req, "publish");
    if (post instanceof Response) return post;
    const { ctx, view, refs } = post;
    if (post.expired) {
      return renderConfirm(ctx, view, refs, {
        tone: "warning",
        title: `${EXPIRED} published. Check the list and publish again.`,
      });
    }
    if (refs.length === 0) return renderConfirm(ctx, view, refs);

    const refusals = new Map<string, string>();
    let warnings = 0;
    for (const ref of refs) {
      const result = await publishDraft(ref);
      if (result.ok) warnings += result.warnings;
      else refusals.set(draftKey(ref), result.reason);
    }

    const published = refs.length - refusals.size;
    if (refusals.size === 0) {
      return redirect(
        `${draftsHref(view, { published: String(published) })}${warningsParam(warnings)}`,
      );
    }
    return renderList(ctx, view, { refusals, published });
  },

  /** Put one draft back to what is live. */
  async discard(req: BunRequest): Promise<Response> {
    const post = await readPost(req, "discard");
    if (post instanceof Response) return post;
    const { ctx, view, refs } = post;
    if (post.expired) {
      return renderList(ctx, view, {
        notice: { tone: "warning", title: `${EXPIRED} discarded. Try again.` },
      });
    }
    const result = refs[0]
      ? await discardPendingDraft(refs[0], ctx.user.id)
      : null;
    return redirect(
      draftsHref(
        view,
        result?.ok
          ? { discarded: "1" }
          : { discard: result?.reason === "stale" ? "stale" : "none" },
      ),
    );
  },

  /** Open a page's draft on the site. Other kinds have no page to show. */
  async preview(req: BunRequest): Promise<Response> {
    const post = await readPost(req, "preview");
    if (post instanceof Response) return post;
    const { ctx, view, refs } = post;
    if (post.expired) {
      return renderList(ctx, view, {
        notice: { tone: "warning", title: `${EXPIRED} opened. Try again.` },
      });
    }
    const page =
      refs[0]?.kind === "page" ? await getPageById(refs[0].id) : null;
    if (!page) return redirect("/cms/drafts?preview=failed");
    return previewRedirect({
      subjectType: "page",
      subjectId: page.id,
      path: page.url,
      createdBy: ctx.user.id,
      returnTo: "/cms/drafts",
    });
  },
};
