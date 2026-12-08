import { Flash } from "../../components/flash";
import { Icon } from "../../components/icons";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type {
  CollectionRecord,
  RecordState,
  RecordSummary,
} from "../../services/content";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";

export interface CollectionsListProps {
  user: User;
  navCsrfToken?: string;
  collections: CollectionRecord[];
  /** How many records each collection holds, keyed by name. */
  counts: Map<string, number>;
}

/** Every collection the site declares, each with how many records it holds. */
export const CollectionsList = ({
  user,
  navCsrfToken,
  collections,
  counts,
}: CollectionsListProps) => (
  <Layout
    title={`Collections - ${SITE_NAME}`}
    name="cms"
    description="Records many pages share."
    canonicalPath="/cms/collections"
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      breadcrumb={
        <>
          <a href="/cms">Content</a> / <span>Collections</span>
        </>
      }
      title="Collections"
      description="Records many pages share, such as FAQs, people and events. Each record is drafted and published on its own."
    />

    {collections.length === 0 ? (
      <div className="cms-empty-card" role="status">
        The site declares no collections yet.
      </div>
    ) : (
      <ul className="cms-page-list">
        {collections.map((collection) => {
          const count = counts.get(collection.name) ?? 0;
          return (
            <li key={collection.id} className="cms-page-list-item">
              <a
                className="cms-page-link"
                href={`/cms/collections/${collection.name}`}
              >
                {collection.label}
              </a>
              <span className="cms-page-meta">
                {count} {count === 1 ? "record" : "records"}
              </span>
            </li>
          );
        })}
      </ul>
    )}
  </Layout>
);

const STATE_BADGES: Record<RecordState, { className: string; label: string }> =
  {
    draft: { className: "cms-draft-badge", label: "Draft" },
    published: { className: "cms-published-badge", label: "Published" },
    changed: { className: "cms-draft-badge", label: "Unpublished changes" },
  };

export interface RecordsListProps {
  user: User;
  navCsrfToken?: string;
  collection: CollectionRecord;
  records: RecordSummary[];
  /** The search the list is filtered by, echoed into the box. */
  search: string;
  /** The CSRF token bound to `POST /cms/collections/:name/move`. */
  moveCsrfToken: string;
  notice?: string | null;
}

/**
 * One collection's records, searchable by title.
 *
 * A manual collection shows Up and Down on each row. They are plain forms: a
 * move writes the order the site reads, so it is a mutation, and the redirect
 * brings the editor back to the same list. A search hides them, since moving a
 * record past rows the search left out would be a move the editor can't see.
 */
export const RecordsList = ({
  user,
  navCsrfToken,
  collection,
  records,
  search,
  moveCsrfToken,
  notice,
}: RecordsListProps) => {
  const base = `/cms/collections/${collection.name}`;
  const manual = collection.order.field === null && search === "";
  return (
    <Layout
      title={`${collection.label} - ${SITE_NAME}`}
      name="cms"
      description={`The ${collection.label} collection.`}
      canonicalPath={base}
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        breadcrumb={
          <>
            <a href="/cms">Content</a> /{" "}
            <a href="/cms/collections">Collections</a> /{" "}
            <span>{collection.label}</span>
          </>
        }
        title={collection.label}
        description={collection.help ?? undefined}
        actions={
          collection.removedAt ? undefined : (
            <a className="btn btn-primary" href={`${base}/new`}>
              New record
            </a>
          )
        }
      />

      {collection.removedAt && (
        <Flash
          tone="warning"
          title="The site no longer declares this collection. Its records are kept, but can't be edited or published."
        />
      )}
      {notice && <Flash tone="success" title={notice} dismissible />}

      <form method="GET" action={base} className="cms-record-search">
        <label className="sr-only" htmlFor="record-search">
          Search {collection.label}
        </label>
        <input
          type="search"
          id="record-search"
          name="q"
          value={search}
          placeholder={`Search ${collection.label.toLowerCase()}`}
        />
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
        {search !== "" && (
          <a className="btn btn-ghost" href={base}>
            Clear
          </a>
        )}
      </form>

      {records.length === 0 ? (
        <div className="cms-empty-card" role="status">
          {search === "" ? "No records yet." : `No records match "${search}".`}
        </div>
      ) : (
        <ol className="cms-page-list cms-record-list">
          {records.map((record, index) => {
            const badge = STATE_BADGES[record.state];
            const title = record.title || "Untitled";
            return (
              <li key={record.id} className="cms-page-list-item">
                <a className="cms-page-link" href={`/cms/records/${record.id}`}>
                  {title}
                </a>
                <span className="cms-page-meta">
                  <span className={badge.className}>{badge.label}</span>
                  {manual && !collection.removedAt && (
                    <span className="cms-record-move">
                      <MoveForm
                        action={`${base}/move`}
                        csrfToken={moveCsrfToken}
                        recordId={record.id}
                        direction="up"
                        label={`Move ${title} up`}
                        disabled={index === 0}
                      />
                      <MoveForm
                        action={`${base}/move`}
                        csrfToken={moveCsrfToken}
                        recordId={record.id}
                        direction="down"
                        label={`Move ${title} down`}
                        disabled={index === records.length - 1}
                      />
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </Layout>
  );
};

const MoveForm = ({
  action,
  csrfToken,
  recordId,
  direction,
  label,
  disabled,
}: {
  action: string;
  csrfToken: string;
  recordId: string;
  direction: "up" | "down";
  label: string;
  disabled: boolean;
}) => (
  <form method="POST" action={action}>
    <input type="hidden" name="_csrf" value={csrfToken} />
    <input type="hidden" name="record" value={recordId} />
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
