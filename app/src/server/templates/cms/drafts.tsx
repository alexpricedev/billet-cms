import type { DraftPicker } from "@client/components/draft-picker";
import { bindings } from "@shared/attributes";
import { StateBadge } from "../../components/cms/state-badge";
import { CsrfField } from "../../components/csrf-field";
import { Flash, type FlashTone } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import {
  type DraftChange,
  formatDraftRef,
  type PendingDraft,
} from "../../services/content";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";

/** What the list shows: one kind of draft, or all of them, matching a search. */
export type DraftsShow = "pages" | "shared" | "menus" | "collections";

export interface DraftsView {
  show: DraftsShow | null;
  search: string;
}

const TABS: readonly {
  show: DraftsShow | null;
  label: string;
  kind: PendingDraft["kind"] | null;
}[] = [
  { show: null, label: "All", kind: null },
  { show: "pages", label: "Pages", kind: "page" },
  { show: "shared", label: "Shared content", kind: "slot" },
  { show: "menus", label: "Menus", kind: "menu" },
  { show: "collections", label: "Collections", kind: "record" },
];

/** The view a query string or a form names; anything unknown shows all. */
export const draftsView = (values: {
  get(name: string): unknown;
}): DraftsView => {
  const show = values.get("show");
  const search = values.get("q");
  return {
    show:
      TABS.find((tab) => tab.show !== null && tab.show === show)?.show ?? null,
    search: typeof search === "string" ? search.trim() : "",
  };
};

/** The Drafts page showing this view, with any extra parameters. */
export const draftsHref = (
  view: DraftsView,
  extra: Record<string, string> = {},
): string => {
  const params = new URLSearchParams(extra);
  if (view.show) params.set("show", view.show);
  if (view.search) params.set("q", view.search);
  const query = params.toString();
  return query === "" ? "/cms/drafts" : `/cms/drafts?${query}`;
};

const matchesSearch = (draft: PendingDraft, search: string): boolean =>
  `${draft.title} ${draft.address}`
    .toLowerCase()
    .includes(search.toLowerCase());

export interface DraftsNotice {
  tone: FlashTone;
  title: string;
  detail?: string;
}

export interface DraftsListProps {
  user: User;
  navCsrfToken?: string;
  /** Every draft waiting, in display order; the view filters them. */
  drafts: PendingDraft[];
  view: DraftsView;
  /** CSRF tokens, each bound to its own POST. */
  tokens: Record<"confirm" | "publish" | "discard" | "preview", string>;
  notice?: DraftsNotice | null;
  /** Why a draft was just refused, by `kind:id`. */
  refusals?: ReadonlyMap<string, string>;
}

export const draftKey = (draft: Pick<PendingDraft, "kind" | "id">): string =>
  `${draft.kind}:${draft.id}`;

const editorHref = ({ kind, id }: PendingDraft): string =>
  `/cms/${{ page: "pages", slot: "slots", menu: "menus", record: "records" }[kind]}/${id}`;

export const countDrafts = (count: number): string =>
  count === 1 ? "1 draft" : `${count} drafts`;

/** The form every tick box belongs to, wherever it sits on the page. */
const PICK_FORM = "drafts-pick";

const picker = bindings<DraftPicker>("draft-picker");

const ViewFields = ({ view }: { view: DraftsView }) => (
  <>
    {view.show && <input type="hidden" name="show" value={view.show} />}
    {view.search && <input type="hidden" name="q" value={view.search} />}
  </>
);

/** "title, SEO description, content": the labels mid-sentence. */
const changedWords = (changes: readonly DraftChange[]): string =>
  changes
    .map(({ label }) =>
      /^(SEO|URL)/.test(label) ? label : label.toLowerCase(),
    )
    .join(", ");

const Badge = ({ draft }: { draft: PendingDraft }) =>
  // A record taken off the site has no published revision either, so "Never
  // published" could be untrue of it.
  draft.kind === "record" && draft.state.kind === "never" ? (
    <span className="cms-slot-state cms-slot-state-never">Not published</span>
  ) : (
    <StateBadge state={draft.state} />
  );

const Changes = ({ draft }: { draft: PendingDraft }) =>
  draft.changes.length === 0 ? (
    <p className="drafts-same">
      This draft says the same as the live version. Publishing it changes
      nothing on the site.
    </p>
  ) : (
    <dl className="drafts-changes">
      {draft.changes.map((change) => (
        <div key={change.label}>
          <dt>{change.label}</dt>
          {change.live === undefined ? (
            <dd className="drafts-whole">{change.draft}</dd>
          ) : (
            <>
              <dd className="drafts-live">
                <span className="drafts-side">Live now</span>
                {change.live}
              </dd>
              <dd>
                <span className="drafts-side">Draft</span>
                {change.draft}
              </dd>
            </>
          )}
        </div>
      ))}
    </dl>
  );

const Row = ({
  draft,
  view,
  tokens,
  refusal,
}: {
  draft: PendingDraft;
  view: DraftsView;
  tokens: DraftsListProps["tokens"];
  refusal: string | undefined;
}) => {
  const ref = formatDraftRef({
    kind: draft.kind,
    id: draft.id,
    revisionId: draft.revisionId,
  });
  const fields = (token: string) => (
    <>
      <CsrfField token={token} />
      <input type="hidden" name="draft" value={ref} />
      <ViewFields view={view} />
    </>
  );
  return (
    <li className="drafts-row" id={`draft-${draft.id}`}>
      <label className="drafts-pick">
        <input
          type="checkbox"
          name="draft"
          value={ref}
          form={PICK_FORM}
          aria-label={`Select ${draft.title}`}
          {...picker.on({ change: "recount" })}
        />
      </label>
      <details className="drafts-review">
        <summary>
          <span className="drafts-what">
            <span className="drafts-title">{draft.title}</span>
            <span className="drafts-meta">
              <code>{draft.address}</code>
              {draft.state.kind === "draft" && (
                <span>
                  {draft.changes.length === 0
                    ? "No changes"
                    : `Changed: ${changedWords(draft.changes)}`}
                </span>
              )}
            </span>
          </span>
          <Badge draft={draft} />
          <span className="drafts-toggle btn btn-secondary">
            <span className="drafts-when-closed">Review</span>
            <span className="drafts-when-open">Close</span>
          </span>
        </summary>
        <div className="drafts-panel">
          <Changes draft={draft} />
          <div className="drafts-actions">
            {/* Only a page has a place on the site to be previewed at. */}
            {draft.kind === "page" && (
              <form
                method="POST"
                action="/cms/drafts/preview"
                target="_blank"
                rel="noopener"
              >
                {fields(tokens.preview)}
                <button type="submit" className="btn btn-secondary">
                  Preview draft
                  <span className="sr-only"> (opens in a new tab)</span>
                </button>
              </form>
            )}
            <a className="btn btn-secondary" href={editorHref(draft)}>
              Open in editor
            </a>
            {draft.state.kind === "draft" && (
              <form
                method="POST"
                action="/cms/drafts/discard"
                data-confirm={
                  draft.kind === "record"
                    ? "This goes back to the version that is live, and the draft is lost."
                    : "This goes back to the version that is live. The draft stays in History, where you can restore it."
                }
                data-confirm-title={`Discard the draft of '${draft.title}'?`}
                data-confirm-label="Discard draft"
                data-confirm-danger="true"
              >
                {fields(tokens.discard)}
                <button type="submit" className="btn btn-ghost">
                  Discard draft
                </button>
              </form>
            )}
            <form
              className="drafts-publish"
              method="POST"
              action="/cms/drafts/publish"
              data-confirm={`The site picks it up within seconds.${
                draft.movesFrom
                  ? ` The old address ${draft.movesFrom} will redirect to ${draft.address}.`
                  : ""
              }`}
              data-confirm-title={`Publish '${draft.title}'?`}
              data-confirm-label="Publish"
              data-confirm-danger="false"
            >
              {fields(tokens.publish)}
              <button type="submit" className="btn btn-primary">
                Publish
              </button>
            </form>
          </div>
        </div>
      </details>
      {refusal && (
        <p className="drafts-refusal" role="alert">
          Not published. {refusal}
        </p>
      )}
    </li>
  );
};

/** Consecutive drafts under one heading; the service lists them that way. */
const groupDrafts = (drafts: readonly PendingDraft[]) => {
  const groups: { key: string; label: string; drafts: PendingDraft[] }[] = [];
  for (const draft of drafts) {
    const last = groups.at(-1);
    if (last?.key === draft.group.key) last.drafts.push(draft);
    else groups.push({ ...draft.group, drafts: [draft] });
  }
  return groups;
};

/**
 * Everything waiting for Publish, wherever it sits on the site.
 *
 * Each draft opens to show what it changes against what is live, and can be
 * published there. Ticking several posts them to a confirm page first
 * (`DraftsConfirm`), because a dialog has no room to list them and a page works
 * without JavaScript. Filters and search are links and a GET form.
 */
export const DraftsList = ({
  user,
  navCsrfToken,
  drafts,
  view,
  tokens,
  notice,
  refusals,
}: DraftsListProps) => {
  const kind = TABS.find((tab) => tab.show === view.show)?.kind ?? null;
  const shown = drafts.filter(
    (draft) =>
      (kind === null || draft.kind === kind) &&
      matchesSearch(draft, view.search),
  );
  return (
    <Layout
      title={`Drafts - ${SITE_NAME}`}
      name="cms"
      description="Review and publish the drafts waiting across the site."
      canonicalPath="/cms/drafts"
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        title="Drafts"
        description="Everything with changes that aren't live yet, wherever it sits on the site. Review a draft to see what changed, then publish it."
      />

      {notice && (
        <Flash
          tone={notice.tone}
          title={notice.title}
          detail={notice.detail}
          dismissible
        />
      )}

      {drafts.length > 0 && (
        <div className="drafts-tools">
          <nav className="drafts-tabs" aria-label="Show">
            {TABS.map((tab) => (
              <a
                key={tab.label}
                href={draftsHref({ ...view, show: tab.show })}
                aria-current={tab.show === view.show ? "true" : undefined}
              >
                {tab.label}{" "}
                <span>
                  {tab.kind === null
                    ? drafts.length
                    : drafts.filter((draft) => draft.kind === tab.kind).length}
                </span>
              </a>
            ))}
          </nav>
          <form method="GET" action="/cms/drafts" className="drafts-search">
            {view.show && <input type="hidden" name="show" value={view.show} />}
            <label className="sr-only" htmlFor="drafts-search">
              Search drafts
            </label>
            <input
              type="search"
              id="drafts-search"
              name="q"
              value={view.search}
              placeholder="Search by title or URL"
            />
            <button type="submit" className="btn btn-secondary">
              Search
            </button>
          </form>
        </div>
      )}

      {shown.length === 0 ? (
        <div className="cms-empty-card" role="status">
          {drafts.length === 0
            ? "No drafts. Everything saved in the CMS is live."
            : "No drafts match."}
        </div>
      ) : (
        <div className="drafts" {...picker.root}>
          {groupDrafts(shown).map((group) => (
            <section
              key={group.key}
              className="drafts-group"
              data-draft-group
              aria-label={group.label}
            >
              <div className="drafts-group-head">
                <h2>{group.label}</h2>
                <span>{countDrafts(group.drafts.length)}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  hidden
                  {...picker.show("ready")}
                  {...picker.text("groupAction")}
                  {...picker.on({ click: "toggleGroup" })}
                >
                  Select all
                </button>
              </div>
              <ul className="drafts-rows">
                {group.drafts.map((draft) => (
                  <Row
                    key={draftKey(draft)}
                    draft={draft}
                    view={view}
                    tokens={tokens}
                    refusal={refusals?.get(draftKey(draft))}
                  />
                ))}
              </ul>
            </section>
          ))}
          <form
            id={PICK_FORM}
            className="cms-actions drafts-bar"
            method="POST"
            action="/cms/drafts/confirm"
            aria-label="Selected drafts"
            {...picker.show("any")}
          >
            <CsrfField token={tokens.confirm} />
            <ViewFields view={view} />
            <p role="status" {...picker.text("summary")}>
              Tick the drafts to publish together.
            </p>
            <button
              type="button"
              className="btn btn-ghost"
              hidden
              {...picker.show("ready")}
              {...picker.on({ click: "clear" })}
            >
              Clear
            </button>
            <button type="submit" className="btn btn-primary">
              Publish selected
            </button>
          </form>
        </div>
      )}
    </Layout>
  );
};

export interface DraftsConfirmProps {
  user: User;
  navCsrfToken?: string;
  /** The CSRF token bound to `POST /cms/drafts/publish`. */
  csrfToken: string;
  /** What will go live, each with the revision the editor reviewed. */
  drafts: { draft: PendingDraft; ref: string }[];
  view: DraftsView;
  notice?: DraftsNotice | null;
}

/** The confirm step between ticking several drafts and publishing them. */
export const DraftsConfirm = ({
  user,
  navCsrfToken,
  csrfToken,
  drafts,
  view,
  notice,
}: DraftsConfirmProps) => (
  <Layout
    title={`Publish drafts - ${SITE_NAME}`}
    name="cms"
    description="Confirm publishing the selected drafts."
    canonicalPath="/cms/drafts/confirm"
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      breadcrumb={
        <>
          <a href={draftsHref(view)}>Drafts</a> / <span>Publish</span>
        </>
      }
      title={`Publish ${countDrafts(drafts.length)}?`}
    />
    {notice && (
      <Flash tone={notice.tone} title={notice.title} detail={notice.detail} />
    )}
    <form
      className="drafts-confirm"
      method="POST"
      action="/cms/drafts/publish"
      aria-label="Confirm publish"
    >
      <CsrfField token={csrfToken} />
      <ViewFields view={view} />
      <p>
        {drafts.length === 1 ? "This goes" : "These go"} live on the site
        straight away.
      </p>
      <ul>
        {drafts.map(({ draft, ref }) => (
          <li key={ref}>
            <input type="hidden" name="draft" value={ref} />
            <span className="drafts-title">{draft.title}</span>
            <code>{draft.address}</code>
            {draft.movesFrom && (
              <span className="drafts-move">
                The old address {draft.movesFrom} will redirect here.
              </span>
            )}
          </li>
        ))}
      </ul>
      <div className="drafts-confirm-actions">
        <button type="submit" className="btn btn-primary">
          Publish {drafts.length}
        </button>
        <a className="btn btn-secondary" href={draftsHref(view)}>
          Cancel
        </a>
      </div>
    </form>
  </Layout>
);
