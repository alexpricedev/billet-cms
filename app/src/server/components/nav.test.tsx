import { describe, expect, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import type { User } from "../services/users";
import { Nav } from "./nav";

const user: User = {
  id: "00000000-0000-0000-0000-000000000000",
  email: "member@example.com",
  role: "user",
};

describe("Nav", () => {
  test("ships the mobile toggle hidden and collapsed", () => {
    const html = renderToString(<Nav page="home" user={null} />);

    // Hidden until src/client/components/nav-menu.ts takes over — a page
    // without that script must not render a button that toggles nothing.
    expect(html).toContain("hidden");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="nav-menu"');
    expect(html).toContain('id="nav-menu"');
  });

  test("collects the pages and the auth actions into one panel", () => {
    const html = renderToString(
      <Nav page="home" user={user} csrfToken="tok" />,
    );
    // Everything the toggle reveals lives inside the wrapper; only the button
    // itself is left outside it.
    const panel = html.slice(html.indexOf('id="nav-menu"'));

    expect(panel).toContain('href="/cms/pages"');
    expect(panel).toContain('href="/account"');
    expect(panel).toContain('action="/auth/logout"');
    // The label matches /account's wording rather than upstream's "Logout".
    expect(panel).toContain("Sign out");
    expect(panel).not.toContain("Logout");
    expect(html.slice(0, html.indexOf('id="nav-menu"'))).toContain(
      "nav-toggle",
    );
  });

  test("shows Sign in instead when signed out", () => {
    const html = renderToString(<Nav page="home" user={null} />);

    expect(html).toContain('href="/sign-in"');
    expect(html).toContain("Sign in");
    expect(html).not.toContain('href="/account"');
  });

  test("marks the current page on its link", () => {
    const html = renderToString(<Nav page="cms" user={user} />);

    expect(html).toContain('aria-current="page"');
  });

  // A slot belongs to no page, so its editor lights Shared content, not Pages.
  test("marks Shared content current on a slot's editor", () => {
    const html = renderToString(
      <Nav page="cms" user={user} canonicalPath="/cms/slots/abc" />,
    );
    const link = (label: string) =>
      html.match(new RegExp(`<a[^>]*>(?:(?!</a>).)*${label}</a>`))?.[0] ?? "";

    expect(link("Shared content")).toContain('aria-current="page"');
    expect(link("Pages")).not.toContain("aria-current");
  });

  // Menus come after Shared content, and a menu's editor lights Menus alone.
  test("marks Menus current on a menu's editor, and nothing else", () => {
    const html = renderToString(
      <Nav page="cms" user={user} canonicalPath="/cms/menus/abc" />,
    );
    const link = (label: string) =>
      html.match(new RegExp(`<a[^>]*>(?:(?!</a>).)*${label}</a>`))?.[0] ?? "";

    expect(link("Menus")).toContain('aria-current="page"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html.indexOf(">Shared content</a>")).toBeLessThan(
      html.indexOf(">Menus</a>"),
    );
  });

  // The schema decides the content items; Export stays whatever it says.
  test("hides the items the published schema gives nothing to do", () => {
    const html = renderToString(
      <Nav
        page="cms"
        user={{
          ...user,
          screens: {
            pages: true,
            slots: false,
            menus: false,
            collections: true,
            tags: false,
            media: true,
            files: false,
          },
        }}
      />,
    );
    const hrefs = [...html.matchAll(/href="(\/cms\/[^"]+)"/g)].map((m) => m[1]);

    expect(hrefs).toEqual([
      "/cms/pages",
      "/cms/collections",
      "/cms/media",
      "/cms/export",
    ]);
  });

  test("shows every item when the user carries no screens", () => {
    const html = renderToString(<Nav page="cms" user={user} />);

    for (const path of [
      "/cms/slots",
      "/cms/menus",
      "/cms/files",
      "/cms/tags",
    ]) {
      expect(html).toContain(`href="${path}"`);
    }
  });

  test("links to the site itself, in a new tab, above the account", () => {
    const before = process.env.SITE_APP_URL;
    process.env.SITE_APP_URL = "https://site.example.com";
    try {
      const html = renderToString(
        <Nav page="home" user={user} csrfToken="tok" />,
      );
      const link = html.slice(html.indexOf("nav-view-site"));

      expect(html).toContain('href="https://site.example.com"');
      expect(html).toContain("View site");
      expect(html.indexOf("View site")).toBeLessThan(
        html.indexOf('href="/account"'),
      );
      expect(link).toContain('target="_blank"');
      expect(link).toContain("(opens in a new tab)");
    } finally {
      if (before === undefined) delete process.env.SITE_APP_URL;
      else process.env.SITE_APP_URL = before;
    }
  });

  test("shows no site link to a signed-out visitor", () => {
    const html = renderToString(<Nav page="home" user={null} />);
    expect(html).not.toContain("View site");
  });
});
