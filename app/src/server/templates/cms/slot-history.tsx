import { Flash } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type {
  BlockTypeRecord,
  SlotRecord,
  SlotRevisionSummary,
} from "../../services/content";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import {
  formatDay,
  formatDayShort,
  formatTime,
  formatWhen,
} from "../../utils/format";
import { slotTitle } from "../../utils/slot-title";

export interface SlotHistoryProps {
  user: User;
  slot: SlotRecord;
  /** The slot's block type, for the muted key line; null once a deploy removed it. */
  blockType?: BlockTypeRecord | null;
  revisions: SlotRevisionSummary[];
  /** Where "Show older" points, when older revisions remain; null on the last page. */
  olderHref?: string | null;
  /** The CSRF token bound to the restore POST. */
  restoreCsrfToken: string;
  navCsrfToken?: string;
  /** Why a restore didn't land, when one was attempted. */
  notice?: string | null;
}

/**
 * A slot's revision history.
 *
 * Every save is immutable, so this is the whole record: who saved what and
 * when, which one the site is rendering, and a Restore button that copies an
 * older revision into a new draft. Restoring never deletes or rewrites the row
 * it came from.
 */
export const SlotHistory = ({
  user,
  slot,
  blockType,
  revisions,
  olderHref,
  restoreCsrfToken,
  navCsrfToken,
  notice,
}: SlotHistoryProps) => (
  <Layout
    title={`${slotTitle(slot)} history - ${SITE_NAME}`}
    name="cms"
    description="A slot's revision history."
    canonicalPath={`/cms/slots/${slot.id}/history`}
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      breadcrumb={
        <>
          <a href="/cms/slots">Shared content</a> /{" "}
          <a href={`/cms/slots/${slot.id}`}>{slotTitle(slot)}</a> /{" "}
          <span>History</span>
        </>
      }
      title="History"
      after={
        <p className="cms-slot-meta">
          <code>{slot.name}</code>
          {blockType && (
            <>
              {" · "}block <code>{blockType.name}</code>
            </>
          )}
        </p>
      }
    />

    {notice && <Flash tone="warning" title={notice} dismissible />}

    <HistoryList
      revisions={revisions}
      olderHref={olderHref}
      restoreAction={`/cms/slots/${slot.id}/restore`}
      restoreCsrfToken={restoreCsrfToken}
      emptyText="This slot has no saved revisions yet."
    />
  </Layout>
);

export interface HistoryListProps {
  revisions: SlotRevisionSummary[];
  olderHref?: string | null;
  /** Where a Restore button posts. */
  restoreAction: string;
  restoreCsrfToken: string;
  /** What the first page says when there is nothing saved. */
  emptyText: string;
}

/**
 * The revision list itself, shared by a slot's history and a menu's: the
 * rows, their badges and excerpts, a Restore on every row but the newest, and
 * the link to older revisions.
 */
export const HistoryList = ({
  revisions,
  olderHref,
  restoreAction,
  restoreCsrfToken,
  emptyText,
}: HistoryListProps) => (
  <>
    {revisions.length === 0 ? (
      <p className="cms-history-empty">
        {olderHref ? "No revisions on this page." : emptyText}
      </p>
    ) : (
      <ol className="cms-history">
        {revisions.map((revision) => (
          <li className="cms-history-item" key={revision.id}>
            <div className="cms-history-entry">
              <div className="cms-history-meta">
                <span className="cms-history-when">
                  {formatWhen(revision.createdAt)} UTC
                </span>
                <span className="cms-history-author">
                  {revision.authorEmail ?? "Unknown"}
                </span>
                {revision.isPublished && (
                  <span className="cms-history-badge cms-history-published">
                    Published
                  </span>
                )}
                {revision.restoredFromAt && (
                  <span className="cms-history-badge cms-history-restored">
                    Restored from {formatDay(revision.restoredFromAt)}
                  </span>
                )}
                {revision.isDraft && (
                  <span className="cms-history-badge cms-history-draft">
                    Current draft
                  </span>
                )}
              </div>
              {revision.excerpt && (
                <p className="cms-history-excerpt">{revision.excerpt}</p>
              )}
            </div>
            {!revision.isLatest && (
              <form
                method="POST"
                action={restoreAction}
                className="cms-history-restore"
              >
                <input type="hidden" name="_csrf" value={restoreCsrfToken} />
                <input type="hidden" name="revision" value={revision.id} />
                <button
                  type="submit"
                  className="cms-restore-button"
                  aria-label={`Restore the ${formatDayShort(revision.createdAt)} version, saved ${formatWhen(revision.createdAt)} UTC by ${revision.authorEmail ?? "an unknown author"} as draft`}
                >
                  Restore the {formatDayShort(revision.createdAt)}{" "}
                  {formatTime(revision.createdAt)} version
                </button>
              </form>
            )}
          </li>
        ))}
      </ol>
    )}

    {olderHref && (
      <p className="cms-history-older">
        <a href={olderHref}>Show older</a>
      </p>
    )}
  </>
);
