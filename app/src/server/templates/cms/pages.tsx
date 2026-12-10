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
  SlotPageGroup,
} from "../../services/content";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { humanise } from "../../utils/humanise";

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
  /** The slots a site still declares, grouped, for the Site-wide list. */
  slotGroups: SlotPageGroup[];
  slotStates: Map<string, PageState>;
  redirects: RedirectRecord[];
  /** The CSRF token bound to `POST /cms/pages/move`. */
  moveCsrfToken: string;
  /** A one-line outcome shown above the list, e.g. after a delete. */
  notice?: string | null;
}

// A branch with more pages than this starts folded, so a blog's hundred posts
// don't push every other page off the screen.
const OPEN_UP_TO = 10;

const MoveForm = ({
  csrfToken,
  pageId,
  direction,
  label,
  disabled,
}: {
  csrfToken: string;
  pageId: string;
  direction: "up" | "down";
  label: string;
  disabled: boolean;
}) => (
  <form method="POST" action="/cms/pages/move">
    <input type="hidden" name="_csrf" value={csrfToken} />
    <input type="hidden" name="page" value={pageId} />
    <input type="hidden" name="direction" value={direction} />
    <button
      type="submit"
      className="cms-block-move cms-row-control"
      aria-label={label}
      title={direction === "up" ? "Move up" : "Move down"}
      disabled={disabled}
    >
      <Icon name={direction === "up" ? "arrow-up" : "arrow-down"} size={14} />
    </button>
  </form>
);

interface TreeContext {
  types: Map<string, PageTypeRecord>;
  states: Map<string, PageState>;
  moveCsrfToken: string;
}

const pageCount = (count: number) =>
  count === 1 ? "1 page" : `${count} pages`;

/**
 * One level of the tree. `movable` is whether its order is the manual one, so
 * Move up and Move down mean something; the home page never moves, since it
 * always leads.
 */
const TreeLevel = ({
  nodes,
  movable,
  ctx,
}: {
  nodes: PageTreeNode[];
  movable: boolean;
  ctx: TreeContext;
}) => {
  const moving = nodes.filter((node) => node.page.url !== "/");
  return (
    <ul className="cms-page-tree">
      {nodes.map((node) => {
        const { page } = node;
        const type = ctx.types.get(page.pageType);
        const state = ctx.states.get(page.id);
        const index = moving.indexOf(node);
        const takesChildren =
          (type?.children ?? null) !== null || node.children.length > 0;
        return (
          <li key={page.id} className="cms-tree-node" id={`page-${page.id}`}>
            <div className="cms-tree-row">
              <a className="cms-page-link" href={`/cms/pages/${page.id}`}>
                {page.title}
              </a>
              <span className="cms-page-meta">
                <code>{page.url}</code>
                <span className="cms-page-type">
                  {type?.label ?? humanise(page.pageType)}
                </span>
                {state && <StateBadge state={state} />}
                {takesChildren && (
                  <a
                    className="cms-tree-add"
                    href={`/cms/pages/new?parent=${page.id}`}
                  >
                    Add page here
                  </a>
                )}
                {movable && index !== -1 && moving.length > 1 && (
                  <span className="cms-record-move">
                    <MoveForm
                      csrfToken={ctx.moveCsrfToken}
                      pageId={page.id}
                      direction="up"
                      label={`Move ${page.title} up`}
                      disabled={index === 0}
                    />
                    <MoveForm
                      csrfToken={ctx.moveCsrfToken}
                      pageId={page.id}
                      direction="down"
                      label={`Move ${page.title} down`}
                      disabled={index === moving.length - 1}
                    />
                  </span>
                )}
              </span>
            </div>
            {node.children.length > 0 && (
              <details
                className="cms-tree-children"
                open={node.children.length <= OPEN_UP_TO}
              >
                <summary>
                  {pageCount(node.children.length)} under {page.title}
                </summary>
                <TreeLevel
                  nodes={node.children}
                  movable={node.childOrder === "manual"}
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

/**
 * Everything on the site an editor can change, in one place.
 *
 * Pages nest by URL, so a blog's posts sit under the blog. A level in manual
 * order shows Move up and Move down on each row: plain forms, since a move
 * writes the order the site reads, and the redirect lands back on the row.
 * Slots — parts of the site that are no one page, such as a header — follow
 * under Site-wide, in the order the site declares them.
 */
export const PagesList = ({
  user,
  navCsrfToken,
  pages,
  groups,
  pageTypes,
  pageStates,
  slotGroups,
  slotStates,
  redirects,
  moveCsrfToken,
  notice,
}: PagesListProps) => {
  const ctx: TreeContext = {
    types: new Map(pageTypes.map((type) => [type.name, type])),
    states: pageStates,
    moveCsrfToken,
  };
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
        description="Everything on the site you can edit. Pages sit under the page their URL starts with, and changes stay drafts until you publish them."
        actions={
          livePageTypes.length > 0 ? (
            <a className="btn btn-primary" href="/cms/pages/new">
              New page
            </a>
          ) : undefined
        }
      />

      {notice && <Flash tone="success" title={notice} dismissible />}

      {pages.length === 0 && slotGroups.length === 0 ? (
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
        <div className="cms-page-groups">
          {groups.map(({ group, tree }) => (
            <section
              className="cms-page-group"
              key={`${group.kind}-${group.key}`}
            >
              {group.label !== "" && (
                <h2 className="cms-page-group-heading">{group.label}</h2>
              )}
              <TreeLevel nodes={tree} movable ctx={ctx} />
            </section>
          ))}
        </div>
      )}

      {slotGroups.length > 0 && (
        <section className="cms-page" id="site-wide">
          <h2>Site-wide</h2>
          <p className="cms-intro">
            Parts of the site that aren't one page, in the order the site
            declares them.
          </p>
          {slotGroups.map((group) => (
            <div className="cms-slot-group" key={group.page}>
              <h3>{humanise(group.page)}</h3>
              <ul className="cms-slot-list">
                {group.slots.map((slot) => {
                  const state = slotStates.get(slot.id);
                  return (
                    <li key={slot.id}>
                      <a
                        className="cms-slot-link"
                        href={`/cms/slots/${slot.id}`}
                      >
                        {slot.label ?? humanise(slot.name)}
                      </a>
                      {state && (
                        <span className="cms-slot-meta">
                          <StateBadge state={state} />
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </section>
      )}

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

      {pageTypes.length > 0 && (
        <section className="cms-page">
          <h2>Page types</h2>
          <ul className="cms-page-type-list">
            {pageTypes.map((pageType) => (
              <li key={pageType.id}>
                {pageType.label ?? pageType.name}
                {pageType.label &&
                  pageType.label.toLowerCase() !==
                    pageType.name.toLowerCase() && <code>{pageType.name}</code>}
                {pageType.removedAt && (
                  <span className="cms-removed"> (no longer declared)</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Layout>
  );
};
