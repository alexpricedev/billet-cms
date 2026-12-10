import { StateBadge } from "../../components/cms/state-badge";
import { Flash } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type { PageState, SlotRecord } from "../../services/content";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { slotTitle } from "../../utils/slot-title";

export interface SlotsListProps {
  user: User;
  navCsrfToken?: string;
  /** The slots the site still declares, in the order it declares them. */
  slots: SlotRecord[];
  states: Map<string, PageState>;
}

/**
 * Shared content: the slots, apart from the Pages tree.
 *
 * A slot belongs to no page. The site reads it wherever it needs it (a
 * footer, an email, an error message, several pages at once), so it is listed
 * on its own rather than under the page it was first written for.
 */
export const SlotsList = ({
  user,
  navCsrfToken,
  slots,
  states,
}: SlotsListProps) => (
  <Layout
    title={`Shared content - ${SITE_NAME}`}
    name="cms"
    description="Content the site uses wherever it needs it."
    canonicalPath="/cms/slots"
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      title="Shared content"
      description="Content the site uses wherever it needs it, such as a footer, an email or an error message. Write it once here and every place that shows it changes when you publish."
    />
    {slots.length === 0 ? (
      <Flash
        tone="info"
        title="The site declares no shared content."
        detail="A developer adds it in the site's code, with slot()."
      />
    ) : (
      <ul className="cms-slot-list">
        {slots.map((slot) => {
          const state = states.get(slot.id);
          return (
            <li key={slot.id}>
              <a className="cms-slot-link" href={`/cms/slots/${slot.id}`}>
                {slotTitle(slot)}
              </a>
              <span className="cms-slot-meta">
                <code>{slot.name}</code>
                {state && <StateBadge state={state} />}
              </span>
            </li>
          );
        })}
      </ul>
    )}
  </Layout>
);
