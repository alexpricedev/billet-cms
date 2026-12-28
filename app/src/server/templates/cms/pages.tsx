import { ListTools } from "../../components/cms/list-tools";
import { StateBadge } from "../../components/cms/state-badge";
import { Flash } from "../../components/flash";
import { Icon } from "../../components/icons";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type {
  PageGroup,
  PageRecord,
  PageState,
  PageTreeNode,
  PageTypeRecord,
  RedirectRecord,
} from "../../services/content";
import { flattenTree } from "../../services/content/page-tree";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";

/** A group of the Pages list: its heading, if any, and its pages as a tree. */
export interface PageTreeGroup {
  group: PageGroup;
  tree: PageTreeNode[];
}

export interface PagesListProps {
  user: User;
  navCsrfToken?: string;
  /** Every page, for resolving the redirects list's titles. */
  pages: PageRecord[];
  /** The pages under their section headings, each as a tree, in display order. */
  groups: PageTreeGroup[];
  pageTypes: PageTypeRecord[];
  /** Whether each page's newest edit is live. */
  pageStates: Map<string, PageState>;
  redirects: RedirectRecord[];
  /** The CSRF token bound to `POST /cms/pages/move`. */
  moveCsrfToken: string;
  view?: PagesView;
  /** A one-line outcome shown above the list, e.g. after a delete. */
  notice?: string | null;
}

/** What the list shows: pages in one state, or all of them, matching a search. */
export interface PagesView {
  state: PageState["kind"] | null;
  search: string;
  /** The group whose Move buttons show, by `groupId`. */
  reorder: string | null;
}

const TABS: readonly { state: PageState["kind"] | null; label: string }[] = [
  { state: null, label: "All" },
  { state: "draft", label: "Draft changes" },
  { state: "never", label: "Never published" },
  { state: "live", label: "Live" },
];

/** The view a query string names; anything unknown shows every page. */
export const pagesView = (params: URLSearchParams): PagesView => ({
  state:
    TABS.find((tab) => tab.state !== null && tab.state === params.get("state"))
      ?.state ?? null,
  search: (params.get("q") ?? "").trim(),
  reorder: params.get("reorder"),
});

const groupId = (group: PageGroup): string => `${group.kind}:${group.key}`;

/** The Pages list showing this view. A filtered list has nothing to reorder. */
export const pagesHref = (view: Partial<PagesView>): string => {
  const params = new URLSearchParams();
  if (view.state) params.set("state", view.state);
  if (view.search) params.set("q", view.search);
  if (view.reorder) params.set("reorder", view.reorder);
  const query = params.toString();
  return query === "" ? "/cms/pages" : `/cms/pages?${query}`;
};

// A branch with more pages than this starts folded, so a blog's hundred posts
// don't push every other page off the screen.
const OPEN_UP_TO = 10;

const MoveForm = ({
  ctx,
  pageId,
  direction,
  label,
  disabled,
}: {
  ctx: TreeContext;
  pageId: string;
  direction: "up" | "down";
  label: string;
  disabled: boolean;
}) => (
  <form method="POST" action="/cms/pages/move">
    <input type="hidden" name="_csrf" value={ctx.moveCsrfToken} />
    <input type="hidden" name="page" value={pageId} />
    <input type="hidden" name="direction" value={direction} />
    <input type="hidden" name="reorder" value={ctx.reorder ?? ""} />
    <button
      type="submit"
      className="btn btn-icon"
      aria-label={label}
      title={direction === "up" ? "Move up" : "Move down"}
      disabled={disabled}
    >
      <Icon name={direction === "up" ? "arrow-up" : "arrow-down"} />
    </button>
  </form>
);

interface TreeContext {
  types: Map<string, PageTypeRecord>;
  states: Map<string, PageState>;
  moveCsrfToken: string;
  /** Set while this group's order is being changed. */
  reorder: string | null;
}

const count = (n: number, noun: string): string =>
  `${n} ${noun}${n === 1 ? "" : "s"}`;

/** The pages at a level that can change place: the home page always leads. */
const movablePages = (nodes: PageTreeNode[]) =>
  nodes.filter((node) => node.page.url !== "/");

/** Whether any level of this tree is in manual order with something to move. */
const canReorder = (nodes: PageTreeNode[], movable = true): boolean =>
  (movable && movablePages(nodes).length > 1) ||
  nodes.some((node) => canReorder(node.children, node.childOrder === "manual"));

/** How many pages under this one have something waiting for Publish. */
const waitingUnder = (
  node: PageTreeNode,
  states: Map<string, PageState>,
): number =>
  flattenTree(node.children).filter((page) => {
    const state = states.get(page.id);
    return state !== undefined && state.kind !== "live";
  }).length;

const PageName = ({ page }: { page: PageRecord }) => (
  <span className="cms-tree-name">
    <a className="cms-page-link" href={`/cms/pages/${page.id}`}>
      {page.title}
    </a>
    <code>{page.url}</code>
  </span>
);

/**
 * One level of the tree. `movable` is whether its order is the manual one, so
 * Move up and Move down mean something.
 */
const TreeLevel = ({
  nodes,
  movable,
  depth = 0,
  ctx,
}: {
  nodes: PageTreeNode[];
  movable: boolean;
  depth?: number;
  ctx: TreeContext;
}) => {
  const moving = movablePages(nodes);
  return (
    <ul
      className={depth === 0 ? "cms-page-tree cms-tree-card" : "cms-page-tree"}
      data-depth={Math.min(depth, MAX_INDENT)}
    >
      {nodes.map((node) => {
        const { page } = node;
        const type = ctx.types.get(page.pageType);
        const state = ctx.states.get(page.id);
        const index = moving.indexOf(node);
        const takesChildren =
          (type?.children ?? null) !== null || node.children.length > 0;
        const waiting = waitingUnder(node, ctx.states);
        return (
          <li key={page.id} className="cms-tree-node" id={`page-${page.id}`}>
            <div className="cms-tree-row">
              <PageName page={page} />
              <span className="cms-tree-state">
                {waiting > 0 && (
                  <span className="cms-slot-state cms-slot-state-never cms-tree-waiting">
                    {count(waiting, "draft")} inside
                  </span>
                )}
                {state && <StateBadge state={state} short />}
              </span>
              {ctx.reorder !== null ? (
                movable &&
                index !== -1 &&
                moving.length > 1 && (
                  <span className="cms-record-move">
                    <MoveForm
                      ctx={ctx}
                      pageId={page.id}
                      direction="up"
                      label={`Move ${page.title} up`}
                      disabled={index === 0}
                    />
                    <MoveForm
                      ctx={ctx}
                      pageId={page.id}
                      direction="down"
                      label={`Move ${page.title} down`}
                      disabled={index === moving.length - 1}
                    />
                  </span>
                )
              ) : (
                <span className="cms-tree-add">
                  {takesChildren && (
                    <a
                      className="btn btn-ghost btn-icon"
                      href={`/cms/pages/new?parent=${page.id}`}
                      aria-label={`Add a page under ${page.title}`}
                      title={`Add a page under ${page.title}`}
                    >
                      <Icon name="plus" />
                    </a>
                  )}
                </span>
              )}
            </div>
            {node.children.length > 0 && (
              <details
                className="cms-tree-children"
                open={
                  ctx.reorder !== null || node.children.length <= OPEN_UP_TO
                }
              >
                <summary title="Show or hide the pages under this one">
                  <Icon name="chevron-right" className="cms-tree-chevron" />
                  <span className="sr-only">
                    {count(node.children.length, "page")} under {page.title}
                  </span>
                </summary>
                <TreeLevel
                  nodes={node.children}
                  movable={node.childOrder === "manual"}
                  depth={depth + 1}
                  ctx={ctx}
                />
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
};

// Rows stop stepping in after this many levels, so a deep page keeps its title.
const MAX_INDENT = 5;

const matches = (
  page: PageRecord,
  view: PagesView,
  states: Map<string, PageState>,
): boolean =>
  (view.state === null || states.get(page.id)?.kind === view.state) &&
  `${page.title} ${page.url}`.toLowerCase().includes(view.search.toLowerCase());

/** What a filter found, as a flat list: a match's parents may not match. */
const Found = ({
  pages,
  states,
}: {
  pages: PageRecord[];
  states: Map<string, PageState>;
}) => (
  <ul className="cms-page-tree cms-tree-card cms-tree-flat">
    {pages.map((page) => {
      const state = states.get(page.id);
      return (
        <li key={page.id} className="cms-tree-node">
          <div className="cms-tree-row">
            <PageName page={page} />
            <span className="cms-tree-state">
              {state && <StateBadge state={state} short />}
            </span>
          </div>
        </li>
      );
    })}
  </ul>
);

/**
 * The site's pages, under its sections.
 *
 * Pages nest by URL, so a blog's posts sit under the blog. A section's Reorder
 * link puts Move up and Move down on the rows whose order is manual: plain
 * forms, since a move writes the order the site reads, and the redirect lands
 * back on the row, still reordering. A search or a state tab swaps the trees
 * for flat lists of what matched, under the same headings.
 */
export const PagesList = ({
  user,
  navCsrfToken,
  pages,
  groups,
  pageTypes,
  pageStates,
  redirects,
  moveCsrfToken,
  view = { state: null, search: "", reorder: null },
  notice,
}: PagesListProps) => {
  const types = new Map(pageTypes.map((type) => [type.name, type]));
  const finding = view.state !== null || view.search !== "";
  const shown = groups
    .map(({ group, tree }) => ({
      group,
      tree,
      found: finding
        ? flattenTree(tree).filter((page) => matches(page, view, pageStates))
        : null,
    }))
    .filter(({ found }) => found === null || found.length > 0);
  const livePageTypes = pageTypes.filter((type) => type.removedAt === null);
  return (
    <Layout
      title={`Pages - ${SITE_NAME}`}
      name="cms"
      description="Manage the site's pages."
      canonicalPath="/cms/pages"
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        title="Pages"
        actions={
          livePageTypes.length > 0 ? (
            <a className="btn btn-primary" href="/cms/pages/new">
              New page
            </a>
          ) : undefined
        }
      />

      {notice && <Flash tone="success" title={notice} dismissible />}

      {pages.length === 0 ? (
        pageTypes.length === 0 ? (
          <Flash
            tone="warning"
            title="Nothing is published yet."
            detail="Deploy the site, or check that its publish step ran against this database."
          />
        ) : (
          <div className="cms-empty-card" role="status">
            No pages yet. Create one to add content the site serves at its own
            URL.
          </div>
        )
      ) : (
        <>
          <ListTools
            action="/cms/pages"
            tabs={TABS.map(({ state, label }) => ({
              label,
              href: pagesHref({ state, search: view.search }),
              count:
                state === null
                  ? pages.length
                  : pages.filter(
                      (page) => pageStates.get(page.id)?.kind === state,
                    ).length,
              current: state === view.state,
            }))}
            search={view.search}
            searchLabel="Search pages"
            keep={view.state && { name: "state", value: view.state }}
          />
          {shown.length === 0 && (
            <div className="cms-empty-card" role="status">
              No pages match. <a href="/cms/pages">Show all pages</a>
            </div>
          )}
          <div className="cms-page-groups">
            {shown.map(({ group, tree, found }) => {
              const id = groupId(group);
              const reordering = view.reorder === id;
              const anchor = `pages-${group.kind}-${group.key}`;
              return (
                <section className="cms-page-group" key={id} id={anchor}>
                  <div className="cms-page-group-head">
                    {group.label !== "" && (
                      <h2 className="cms-page-group-heading">{group.label}</h2>
                    )}
                    {found === null && canReorder(tree) && (
                      <a
                        className="btn btn-ghost btn-sm"
                        href={`${pagesHref({ reorder: reordering ? null : id })}#${encodeURIComponent(anchor)}`}
                      >
                        {reordering ? "Done" : "Reorder"}
                        {group.label !== "" && (
                          <span className="sr-only"> {group.label}</span>
                        )}
                      </a>
                    )}
                  </div>
                  {found ? (
                    <Found pages={found} states={pageStates} />
                  ) : (
                    <TreeLevel
                      nodes={tree}
                      movable
                      ctx={{
                        types,
                        states: pageStates,
                        moveCsrfToken,
                        reorder: reordering ? id : null,
                      }}
                    />
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}

      {!finding && (
        <section className="cms-page">
          <h2>Redirects</h2>
          {redirects.length === 0 ? (
            <p className="cms-intro">
              No redirects. Renaming a page's URL adds a 301 from the old URL
              here.
            </p>
          ) : (
            <ul className="cms-redirect-list">
              {redirects.map((redirect) => {
                const target = pages.find(
                  (page) => page.id === redirect.toPageId,
                );
                return (
                  <li key={redirect.id}>
                    <code>{redirect.fromPath}</code> →{" "}
                    <a href={`/cms/pages/${redirect.toPageId}`}>
                      {target?.title ?? redirect.toPageId}
                    </a>
                    {target && (
                      <code className="cms-redirect-target">{target.url}</code>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </Layout>
  );
};
