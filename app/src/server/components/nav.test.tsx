import { describe, expect, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import { ALL_SCREENS } from "../services/content/screens";
import type { User } from "../services/users";
import { Nav } from "./nav";

const user: User = {
  id: "00000000-0000-0000-0000-000000000000",
  email: "member@example.com",
  role: "user",
};

// Render with SITE_APP_URL set, as it always is in a running server.
const withSite = <T,>(render: () => T): T => {
  const before = process.env.SITE_APP_URL;
  process.env.SITE_APP_URL = "https://site.example.com";
  try {
    return render();
  } finally {
    if (before === undefined) delete process.env.SITE_APP_URL;
    else process.env.SITE_APP_URL = before;
  }
};

// One group's list, from its label to the list's end.
const group = (html: string, id: string): string => {
  const start = html.indexOf(`aria-labelledby="${id}"`);
  return html.slice(start, html.indexOf("</ul>", start));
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
            videos: false,
          },
        }}
      />,
    );
    const hrefs = [...html.matchAll(/href="(\/cms\/[^"]+)"/g)].map((m) => m[1]);

    expect(hrefs).toEqual([
      "/cms/drafts",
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

  test("groups the sidebar into Content, Tools and Site, and no Workspace", () => {
    const html = withSite(() =>
      renderToString(<Nav page="cms" user={user} csrfToken="tok" />),
    );
    const labels = [
      ...html.matchAll(/<p class="nav-group-label" id="([^"]+)">([^<]+)</g),
    ].map((m) => [m[1], m[2]]);

    expect(labels).toEqual([
      ["nav-content-label", "Content"],
      ["nav-tools-label", "Tools"],
      ["nav-site-label", "Site"],
    ]);
    expect(html).not.toContain("Workspace");
    for (const [id] of labels) {
      expect(html).toContain(`<ul class="nav-list" aria-labelledby="${id}">`);
    }
    // Pages and Tags in Content; Export in Tools, after Tags.
    expect(group(html, "nav-content-label")).toContain('href="/cms/tags"');
    expect(group(html, "nav-content-label")).not.toContain("/cms/export");
    expect(group(html, "nav-tools-label")).toContain('href="/cms/export"');
  });

  test("puts Drafts above the groups, with the number waiting", () => {
    const html = renderToString(
      <Nav
        page="cms"
        user={{ ...user, draftCount: 12 }}
        canonicalPath="/cms/drafts"
      />,
    );
    expect(html.indexOf('href="/cms/drafts"')).toBeLessThan(
      html.indexOf('id="nav-content-label"'),
    );
    expect(html).toContain('<span class="nav-count">12</span>');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);

    const none = renderToString(
      <Nav page="cms" user={{ ...user, draftCount: 0 }} />,
    );
    expect(none).toContain('href="/cms/drafts"');
    expect(none).not.toContain("nav-count");
  });

  test("shows Tools with Export alone when MCP is off, and Apps after it when on", () => {
    const before = process.env.MCP_ENABLED;
    try {
      process.env.MCP_ENABLED = "false";
      const off = renderToString(<Nav page="cms" user={user} />);
      expect(group(off, "nav-tools-label")).toContain('href="/cms/export"');
      expect(group(off, "nav-tools-label")).not.toContain('href="/cms/mcp"');

      process.env.MCP_ENABLED = "true";
      const on = group(
        renderToString(<Nav page="cms" user={user} />),
        "nav-tools-label",
      );
      expect(on.indexOf("/cms/export")).toBeLessThan(on.indexOf("/cms/mcp"));
    } finally {
      if (before === undefined) delete process.env.MCP_ENABLED;
      else process.env.MCP_ENABLED = before;
    }
  });

  test("shows Videos only when this CMS takes uploads", () => {
    const before = process.env.VIDEO_UPLOADS_ENABLED;
    const editor = { ...user, screens: { ...ALL_SCREENS, videos: true } };
    const html = () => renderToString(<Nav page="cms" user={editor} />);
    try {
      delete process.env.VIDEO_UPLOADS_ENABLED;
      expect(html()).not.toContain('href="/cms/videos"');
      process.env.VIDEO_UPLOADS_ENABLED = "true";
      expect(html()).toContain('href="/cms/videos"');
    } finally {
      if (before === undefined) delete process.env.VIDEO_UPLOADS_ENABLED;
      else process.env.VIDEO_UPLOADS_ENABLED = before;
    }
  });

  test("links to the site itself first in Site, in a new tab, above the account", () => {
    const html = withSite(() =>
      renderToString(<Nav page="home" user={user} csrfToken="tok" />),
    );
    const site = group(html, "nav-site-label");

    expect(site).toContain('href="https://site.example.com"');
    expect(site).toContain("View site");
    expect(site.match(/<li>/g)).toHaveLength(1);
    expect(html.indexOf("View site")).toBeLessThan(
      html.indexOf('href="/account"'),
    );
    expect(site).toContain('target="_blank"');
    expect(site).toContain('rel="noopener noreferrer"');
    expect(site).toContain("(opens in a new tab)");
  });

  test("lists the site's own links after View site, resolved against the site", () => {
    const html = withSite(() =>
      renderToString(
        <Nav
          page="cms"
          user={{
            ...user,
            sidebarLinks: [
              { label: "Editors", href: "/admin/editors", icon: "users" },
              { label: "Your account", href: "/account?tab=me", icon: "user" },
            ],
          }}
        />,
      ),
    );
    const site = group(html, "nav-site-label");
    const links = [...site.matchAll(/<a [^>]*>(?:(?!<\/a>).)*<\/a>/g)].map(
      (m) => m[0],
    );

    expect(links).toHaveLength(3);
    expect(links[0]).toContain("View site");
    expect(links[1]).toContain('href="https://site.example.com/admin/editors"');
    expect(links[1]).toContain("Editors");
    expect(links[2]).toContain(
      'href="https://site.example.com/account?tab=me"',
    );
    for (const link of links) {
      expect(link).toContain('target="_blank"');
      expect(link).toContain(
        '<span class="sr-only"> (opens in a new tab)</span>',
      );
    }
  });

  // The publish refused these, but a row is data from a shared database.
  test("drops a stored link that isn't a path on the site", () => {
    const html = withSite(() =>
      renderToString(
        <Nav
          page="cms"
          user={{
            ...user,
            sidebarLinks: [
              { label: "Away", href: "https://evil.example/", icon: "link" },
              { label: "Sneaky", href: "//evil.example/", icon: "link" },
            ],
          }}
        />,
      ),
    );
    expect(html).not.toContain("evil.example");
    expect(group(html, "nav-site-label").match(/<li>/g)).toHaveLength(1);
  });

  test("shows no groups and no site link to a signed-out visitor", () => {
    const html = withSite(() =>
      renderToString(<Nav page="home" user={null} />),
    );
    expect(html).not.toContain("View site");
    expect(html).not.toContain("nav-group-label");
    expect(html).not.toContain("nav-list");
  });
});
