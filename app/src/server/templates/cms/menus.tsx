import { StateBadge } from "../../components/cms/state-badge";
import { Flash } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type { MenuRecord, PageState } from "../../services/content";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { slotTitle } from "../../utils/slot-title";

export interface MenusListProps {
  user: User;
  navCsrfToken?: string;
  /** The menus the site still declares, in the order it declares them. */
  menus: MenuRecord[];
  states: Map<string, PageState>;
}

/**
 * Menus: the link trees the site draws in its header, its footer and
 * wherever else it reads one. Laid out like Shared content, because a menu is
 * shared content of its own kind: it belongs to no page.
 */
export const MenusList = ({
  user,
  navCsrfToken,
  menus,
  states,
}: MenusListProps) => (
  <Layout
    title={`Menus - ${SITE_NAME}`}
    name="cms"
    description="The site's navigation menus."
    canonicalPath="/cms/menus"
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      title="Menus"
      description="The links the site shows in its navigation, such as the header and the footer. Every page that shows a menu changes when you publish it."
    />
    {menus.length === 0 ? (
      <Flash
        tone="info"
        title="The site declares no menus."
        detail="A developer adds one in the site's code, with menu()."
      />
    ) : (
      <ul className="cms-slot-list">
        {menus.map((menu) => {
          const state = states.get(menu.id);
          return (
            <li key={menu.id}>
              <a className="cms-slot-link" href={`/cms/menus/${menu.id}`}>
                {slotTitle(menu)}
              </a>
              <span className="cms-slot-meta">
                <code>{menu.name}</code>
                {state && <StateBadge state={state} />}
              </span>
            </li>
          );
        })}
      </ul>
    )}
  </Layout>
);
