import { isMcpEnabled } from "../mcp/config";

import type { DeclaredScreens } from "../services/content/screens";
import { SITE_NAME } from "../services/seo";
import type { User } from "../services/users";
import { CsrfField } from "./csrf-field";
import { Icon, type IconName } from "./icons";
import { Logo } from "./logo";

/** The site this CMS edits, from SITE_APP_URL; null when blank. */
const siteAppUrl = (): string | null =>
  process.env.SITE_APP_URL?.trim() || null;

/** The product's own site, linked from the sidebar's footer. */
const BILLET_CMS_URL = "https://cms.billet.alexprice.dev";

// The CMS's own surface, shown only to someone signed in.
interface NavItem {
  href: string;
  label: string;
  /** The path prefix that marks this item current. */
  match: string;
  icon: IconName;
  /**
   * The schema flag that decides whether the item shows; absent means always.
   * A hidden item's screen still answers at its address.
   */
  screen?: keyof DeclaredScreens;
}

const BASE_ITEMS: readonly NavItem[] = [
  {
    href: "/cms/pages",
    label: "Pages",
    match: "/cms/pages",
    icon: "file-text",
    screen: "pages",
  },
  {
    href: "/cms/slots",
    label: "Shared content",
    match: "/cms/slots",
    icon: "blocks",
    screen: "slots",
  },
  {
    href: "/cms/menus",
    label: "Menus",
    match: "/cms/menus",
    icon: "list-tree",
    screen: "menus",
  },
  {
    href: "/cms/collections",
    label: "Collections",
    match: "/cms/collections",
    icon: "layers",
    screen: "collections",
  },
  {
    href: "/cms/media",
    label: "Media",
    match: "/cms/media",
    icon: "image",
    screen: "media",
  },
  {
    href: "/cms/files",
    label: "Files",
    match: "/cms/files",
    icon: "file-down",
    screen: "files",
  },
  {
    href: "/cms/tags",
    label: "Tags",
    match: "/cms/tags",
    icon: "tag",
    screen: "tags",
  },
  {
    href: "/cms/export",
    label: "Export",
    match: "/cms/export",
    icon: "download",
  },
];

const APPS_ITEM: NavItem = {
  href: "/cms/mcp",
  label: "Apps",
  match: "/cms/mcp",
  icon: "plug",
};

// The items the schema gives something to do, in sidebar order. Absent
// screens (a User built from an identity alone) show everything.
const shownItems = (screens: DeclaredScreens | undefined): NavItem[] =>
  BASE_ITEMS.filter((item) => !item.screen || screens?.[item.screen] !== false);

/**
 * Where `/cms` lands: the first item the sidebar shows, so a site with no page
 * types opens on its collections rather than an empty Pages screen.
 */
export const firstScreenPath = (screens: DeclaredScreens): string =>
  shownItems(screens)[0].href;

// Paths that should light up an item: its own, and the ones beneath it.
const isCurrent = (item: NavItem, path: string | undefined): boolean => {
  if (path === undefined) return false;
  const pathname = path.split(/[?#]/)[0];
  return pathname === item.match || pathname.startsWith(`${item.match}/`);
};

interface NavProps {
  page: string;
  user?: User | null;
  csrfToken?: string;
  /** The page's canonical path, so the current sidebar item stays lit. */
  canonicalPath?: string;
}

export const Nav = ({ page, user, csrfToken, canonicalPath }: NavProps) => {
  // A signed-out visitor, and every error page, gets the plain top bar: no
  // destinations to group and no account to manage.
  const variant = user ? "app" : "plain";
  const items = [
    ...shownItems(user?.screens),
    ...(isMcpEnabled() ? [APPS_ITEM] : []),
  ];

  return (
    <nav
      data-component="nav"
      data-variant={variant}
      aria-label="Main navigation"
    >
      <a href="/" className="logo nav-brand">
        <Logo />
        <span>{SITE_NAME}</span>
      </a>
      {/* Rendered hidden and unhidden by src/client/components/nav-menu.ts.
          Without that script — an error page ships none, and JavaScript may be
          off — the button would toggle nothing, so the panel is only revealed
          by CSS where it is always safe to show (the wide layout). */}
      <button
        type="button"
        className="nav-toggle"
        aria-expanded="false"
        aria-controls="nav-menu"
        hidden
      >
        <Icon name="menu" size={24} />
        <span className="sr-only">Menu</span>
      </button>
      {/* Wrapper only so the toggle has a single thing to reveal. */}
      <div id="nav-menu" className="nav-panel">
        {user && (
          <>
            <p className="nav-group-label" id="nav-workspace-label">
              Workspace
            </p>
            <ul className="nav-list" aria-labelledby="nav-workspace-label">
              {items.map((item) => {
                const current =
                  isCurrent(item, canonicalPath) ||
                  (canonicalPath === undefined &&
                    item.match === "/cms/pages" &&
                    page === "cms");
                return (
                  <li key={item.href}>
                    <a
                      href={item.href}
                      className="nav-link"
                      aria-current={current ? "page" : undefined}
                    >
                      <Icon name={item.icon} size={18} className="nav-icon" />
                      {item.label}
                    </a>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {/* The site itself, last in the sidebar and above the account
            block's hairline, so it reads as a destination rather than part
            of the account. SITE_APP_URL is required at boot, so it is always
            set in a running server. */}
        {user && siteAppUrl() && (
          <a
            href={siteAppUrl() ?? undefined}
            className="nav-link nav-view-site"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="globe" size={18} className="nav-icon" />
            <span className="nav-view-site-label">View site</span>
            <Icon
              name="external-link"
              size={14}
              className="nav-view-site-out"
            />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        <div className="nav-auth">
          {user ? (
            <>
              <a
                href="/account"
                className="nav-link nav-account"
                aria-current={page === "account" ? "page" : undefined}
              >
                <span className="nav-avatar" aria-hidden="true">
                  {user.email.slice(0, 1).toUpperCase()}
                </span>
                <span className="nav-account-text">
                  <span className="nav-account-label">Account</span>
                  <span className="nav-account-email">{user.email}</span>
                </span>
              </a>
              {/* Sign out and the product's own site share one row, half
                  each: each centred in its half. */}
              <div className="nav-auth-row">
                <form method="post" action="/auth/logout">
                  <CsrfField token={csrfToken ?? null} />
                  <button type="submit" className="btn btn-ghost btn-sm">
                    Sign out
                  </button>
                </form>
                <a
                  href={BILLET_CMS_URL}
                  className="btn btn-ghost btn-sm nav-product-link"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Billet CMS
                  <Icon name="external-link" size={14} />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </div>
            </>
          ) : (
            <a href="/sign-in" className="btn btn-secondary btn-sm">
              Sign in
            </a>
          )}
        </div>
      </div>
    </nav>
  );
};
