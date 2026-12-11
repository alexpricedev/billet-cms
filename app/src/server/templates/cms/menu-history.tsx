import { Flash } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type { MenuRecord, SlotRevisionSummary } from "../../services/content";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { slotTitle } from "../../utils/slot-title";
import { HistoryList } from "./slot-history";

export interface MenuHistoryProps {
  user: User;
  menu: MenuRecord;
  revisions: SlotRevisionSummary[];
  olderHref?: string | null;
  restoreCsrfToken: string;
  navCsrfToken?: string;
  notice?: string | null;
}

/**
 * A menu's revision history: the same list a slot's history is, where each
 * row's excerpt is the menu's top-level items.
 */
export const MenuHistory = ({
  user,
  menu,
  revisions,
  olderHref,
  restoreCsrfToken,
  navCsrfToken,
  notice,
}: MenuHistoryProps) => (
  <Layout
    title={`${slotTitle(menu)} history - ${SITE_NAME}`}
    name="cms"
    description="A menu's revision history."
    canonicalPath={`/cms/menus/${menu.id}/history`}
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      breadcrumb={
        <>
          <a href="/cms/menus">Menus</a> /{" "}
          <a href={`/cms/menus/${menu.id}`}>{slotTitle(menu)}</a> /{" "}
          <span>History</span>
        </>
      }
      title="History"
      after={
        <p className="cms-slot-meta">
          <code>{menu.name}</code>
        </p>
      }
    />

    {notice && <Flash tone="warning" title={notice} dismissible />}

    <HistoryList
      revisions={revisions}
      olderHref={olderHref}
      restoreAction={`/cms/menus/${menu.id}/restore`}
      restoreCsrfToken={restoreCsrfToken}
      emptyText="This menu has no saved revisions yet."
    />
  </Layout>
);
