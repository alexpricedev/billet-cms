import { describe, expect, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import type {
  MenuRecord,
  MenuRow,
  PageState,
  PlacedIssues,
} from "../../services/content";
import { blankRow } from "../../services/content/menu-rows";
import type { User } from "../../services/users";
import { MenuForm, MenuUnavailable } from "./menu-form";
import { MenusList } from "./menus";

const user = { id: "u1", email: "priya@example.com" } as unknown as User;

const menu = (
  id: string,
  name: string,
  label: string | null,
  extra: Partial<MenuRecord> = {},
): MenuRecord => ({
  id,
  name,
  label,
  help: null,
  depth: 2,
  maxItems: null,
  descriptions: false,
  removedAt: null,
  publishedRevisionId: null,
  ...extra,
});

const PAGE = "30000000-0000-4000-8000-000000000001";
const pages = [{ id: PAGE, title: "About us", url: "/about" }];
const FILE = "30000000-0000-4000-8000-000000000002";
const files = [{ id: FILE, name: "Price list", filename: "price-list.pdf" }];

const form = (
  rows: MenuRow[],
  extra: {
    menu?: MenuRecord;
    issues?: PlacedIssues;
  } = {},
) =>
  renderToString(
    <MenuForm
      user={user}
      formCsrfToken="form"
      publishCsrfToken="publish"
      menu={extra.menu ?? menu("m1", "header", "Header")}
      rows={rows}
      pages={pages}
      files={files}
      baseRevisionId={null}
      latestRevisionId={null}
      latestRevisionAt={null}
      publishedRevisionId={null}
      publishedRevisionAt={null}
      issues={extra.issues}
    />,
  );

/** The `<button>` that posts one row action, by its value. */
const button = (html: string, value: string): string =>
  html.match(new RegExp(`<button[^>]*value="${value}"[^>]*>`))?.[0] ?? "";

describe("MenusList", () => {
  test("lists menus in the order given, each linked to its editor", () => {
    const html = renderToString(
      <MenusList
        user={user}
        menus={[menu("m2", "header", "Header"), menu("m1", "footer", null)]}
        states={
          new Map<string, PageState>([
            ["m2", { kind: "live" }],
            ["m1", { kind: "never" }],
          ])
        }
      />,
    );

    expect(html).toContain('<h1 class="page-title">Menus</h1>');
    expect(html.indexOf(">Header<")).toBeLessThan(html.indexOf(">Footer<"));
    expect(html).toContain('href="/cms/menus/m2"');
    expect(html).toContain("<code>footer</code>");
    expect(html).toContain("cms-slot-state-live");
    expect(html).toContain("Never published");
  });

  test("says the site declares none when there are no menus", () => {
    const html = renderToString(
      <MenusList user={user} menus={[]} states={new Map()} />,
    );

    expect(html).toContain("The site declares no menus.");
    expect(html).not.toContain("cms-slot-list");
  });
});

describe("MenuForm", () => {
  const rows: MenuRow[] = [
    { ...blankRow(1), kind: "label", label: "Studio" },
    { ...blankRow(2), pageId: PAGE },
    { ...blankRow(1), kind: "url", url: "/blog", label: "Blog" },
  ];

  test("draws each row as an item card, indented by its level", () => {
    const html = form(rows);

    expect(html).toContain('data-level="2" id="menu-item-2"');
    expect(html).toContain('Item 2<span class="cms-menu-level"> · Level 2');
    expect(html).toMatch(/name="rows\.1\.level" value="2"/);
    // The page picker offers every page, with the row's chosen.
    expect(html).toMatch(
      /<option value="30000000[^"]*" selected>About us \(\/about\)/,
    );
    expect(html).toContain('placeholder="About us"');
  });

  test("offers a Description box only on a menu whose items have one", () => {
    expect(form(rows)).not.toContain("Description");

    const html = form([{ ...rows[1], description: "Who we are" }, rows[2]], {
      menu: menu("m1", "header", "Header", { descriptions: true }),
    });
    expect(html).toMatch(/name="rows\.0\.description"[^>]*value="Who we are"/);
    expect(html).toContain('name="rows.1.description"');
  });

  test("offers only the row actions that would do something", () => {
    const html = form(rows);

    // The first item can't move up or out; the child can't go deeper on a
    // two-level menu, or up past its parent.
    expect(button(html, "up:0")).toContain("disabled");
    expect(button(html, "outdent:0")).toContain("disabled");
    expect(button(html, "down:0")).not.toContain("disabled");
    expect(button(html, "indent:1")).toContain("disabled");
    expect(button(html, "up:1")).toContain("disabled");
    expect(button(html, "outdent:1")).not.toContain("disabled");
    expect(button(html, "indent:2")).not.toContain("disabled");
    // Each action opens the re-rendered page on the card it leaves behind.
    expect(button(html, "down:0")).toContain(
      'formaction="/cms/menus/m1#menu-item-2"',
    );
  });

  test("saves on Enter rather than pressing the first row's button", () => {
    const html = form(rows);
    const formStart = html.indexOf('id="cms-menu-form"');
    const firstSubmit = html.indexOf('type="submit"', formStart);

    expect(html.slice(firstSubmit, firstSubmit + 80)).not.toContain(
      "row_action",
    );
  });

  test("keeps a link to a deleted page, saying so", () => {
    const html = form([{ ...blankRow(1), pageId: "deleted-page" }]);

    expect(html).toContain(
      '<option value="deleted-page" selected>A page that no longer exists</option>',
    );
  });

  test("shows an empty menu's next step, and no Add once the menu is full", () => {
    expect(form([])).toContain("This menu has no items yet. Add one below.");

    const full = form(rows, {
      menu: menu("m1", "header", "Header", { maxItems: 3 }),
    });
    expect(button(full, "append")).toContain("disabled");
    expect(button(full, "add:0")).toContain("disabled");
    expect(full).toContain("This menu holds 3 items at most.");
  });

  test("puts each issue on its row and links it from the banner", () => {
    const html = form(rows, {
      issues: {
        byRow: new Map([[2, new Map([["label", ["Needs words"]]])]]),
        menu: ["Too many items"],
      },
    });

    expect(html).toContain('href="#menu-item-3"');
    expect(html).toContain("Too many items");
    expect(html).toContain('id="menu-3-label-error"><li>Needs words</li>');
    expect(html).toContain("cms-block cms-menu-item cms-block-alert");
  });

  test("offers Discard draft only over a live version with a draft on top", () => {
    const withRevisions = (latest: string | null, published: string | null) =>
      renderToString(
        <MenuForm
          user={user}
          formCsrfToken="form"
          publishCsrfToken="publish"
          discardCsrfToken="discard"
          menu={menu("m1", "header", "Header")}
          rows={rows}
          pages={pages}
          files={files}
          baseRevisionId={latest}
          latestRevisionId={latest}
          latestRevisionAt={null}
          publishedRevisionId={published}
          publishedRevisionAt={null}
        />,
      );

    const pending = withRevisions("r2", "r1");
    expect(pending).toContain('action="/cms/menus/m1/discard"');
    expect(pending).toContain('name="_csrf" value="discard"');
    expect(pending).toContain("Discard the draft of");

    // Nothing live to go back to, and nothing on top of what is live.
    expect(withRevisions("r1", null)).not.toContain("Discard draft");
    expect(withRevisions("r1", "r1")).not.toContain("Discard draft");
  });

  test("has no Preview", () => {
    expect(form(rows)).not.toContain("Preview");
  });
});

describe("MenuUnavailable", () => {
  test("says the menu is no longer declared, under the Menus crumb", () => {
    const html = renderToString(
      <MenuUnavailable
        user={user}
        menu={menu("m1", "legacy", "Legacy", { removedAt: new Date() })}
      />,
    );

    expect(html).toContain(
      '<a href="/cms/menus">Menus</a> / <span>Legacy</span>',
    );
    expect(html).toContain("is no longer declared in the site");
  });
});

describe("MenuForm file rows", () => {
  test("offers File as a kind and selects a row's file", () => {
    const html = form([{ ...blankRow(1), kind: "file", fileId: FILE }]);
    expect(html).toMatch(/value="file"[^>]*checked/);
    expect(html).toContain('name="rows.0.file"');
    expect(html).toMatch(
      new RegExp(
        `<option value="${FILE}" selected[^>]*>Price list \\(price-list.pdf\\)`,
      ),
    );
    // An empty label reads as the file's name on the site, so the box shows it.
    expect(html).toContain('placeholder="Price list"');
  });

  test("names a file that no longer exists", () => {
    const gone = "30000000-0000-4000-8000-000000000009";
    const html = form([{ ...blankRow(1), kind: "file", fileId: gone }]);
    expect(html).toContain("A file that no longer exists");
  });
});
