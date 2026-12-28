import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type {
  PageTypeDefinition,
  RichTextDocument,
} from "@alexpricedev/billet-cms/fields";
import {
  block,
  image,
  link,
  list,
  pageType,
  richText,
  text,
} from "@alexpricedev/billet-cms/fields";
import { createEditContentLink } from "@alexpricedev/billet-cms/handoff";
import {
  type ContentReader,
  createContentReader,
  renderRichText,
} from "@alexpricedev/billet-cms/server";
import { handleCmsSignIn } from "@alexpricedev/billet-cms/sign-in";
import type { Subprocess } from "bun";
import { SQL } from "bun";
import {
  createPage,
  publishMenu,
  saveMenuDraft,
} from "../src/server/services/content";
import {
  seedBlockType,
  seedMenu,
  seedPageType,
  seedSection,
  seedSlot,
} from "../src/server/test-utils/content";
import {
  cleanupTestData,
  seedIdentity,
} from "../src/server/test-utils/helpers";
import { prepareDatabase } from "../src/server/test-utils/prepare-databases";
import { jsonbValue } from "../src/server/utils/sql";

// Real-browser smoke tests, run via `bun run test:browser`. CI runs them in a
// job of their own — the repository-root `.github/workflows/ci.yml`, "Browser
// smoke tests" — rather than inside `bun run test`, which globs `src` only.
// Bun.WebView is experimental and the engine differs by platform: system WebKit
// on macOS, an installed Chrome on the Linux runner. Folding them into the
// deterministic suite would let a platform difference read as a broken diff; as
// their own job, a failure here is its own signal. What they cover is exactly
// what happy-dom can't:
//
// - the client bundle executing in a real page (running, not just parsing)
// - CSP: a blocked script passes every unit test and fails only here
// - the *sign-in* journey, which crosses two origins: a signed-out CMS visit
//   leaves for the site's sign-in route, comes back to the CMS's `/handoff`
//   with a single-use token, and only then is a `cms_session` live. The unit
//   tests drive both halves in-process; only a real browser proves the
//   cookies, redirects and CSRF round-trip survive the hop.
//
// Two real subprocesses run against the test database: the CMS itself, and a
// minimal site that mounts the plugin's `handleCmsSignIn` and an Edit content
// link. Everything the CMS needs from a site is the route and the shared
// database, so that is all the stand-in provides.

const CMS_PORT = 3987;
const SITE_PORT = 3988;
const CMS_BASE = `http://localhost:${CMS_PORT}`;
const SITE_BASE = `http://localhost:${SITE_PORT}`;

let sql: SQL;
let server: Subprocess;
let site: ReturnType<typeof Bun.serve> | undefined;
let view: InstanceType<typeof Bun.WebView>;

// The site user the Edit content link and the site's sign-in both act as.
let adminId = "";
// The slot whose generated form proves the CMS form script runs.
let slotId = "";
// The page whose editor carries the settings fields (URL, page type).
let pageId = "";
// The published header menu, whose editor is a plain form of row actions.
let menuId = "";
// An upload row for the media detail's phone layout. No bucket is configured,
// so the row is inserted rather than uploaded.
let mediaId = "";

// The site's read side: the plugin helper the stand-in site renders the
// published slot through, exactly the way a real site would.
let contentReader: ContentReader;

// Everything the CMS prints, accumulated as it arrives.
let serverLog = "";

// Every page-side console.error lands here; the last test asserts the run was
// clean. CSP violations report through the page console, which is the whole
// reason to collect them.
const pageErrors: string[] = [];

/** Poll `fn` until `pred` accepts its result or the deadline passes. */
const until = async <T>(
  fn: () => Promise<T>,
  pred: (value: T) => boolean,
  ms = 15_000,
): Promise<T> => {
  const deadline = Date.now() + ms;
  let last = await fn();
  while (!pred(last) && Date.now() < deadline) {
    await Bun.sleep(100);
    last = await fn();
  }
  return last;
};

/**
 * Body text, tolerant of an in-flight navigation: WebKit rejects an evaluate
 * whose page goes away mid-call ("completion handler no longer reachable"),
 * which is the normal state right after clicking a submit button. Poll through
 * it — the next attempt lands on the new page.
 */
const bodyText = (): Promise<string> =>
  view.evaluate<string>("document.body.innerText").catch(() => "");

/**
 * Click something that navigates. The navigation itself can tear down the
 * click's completion handler (same WebKit behaviour as above), and the
 * navigation is the outcome the caller polls for — so a lost handler is not
 * a failure.
 */
const clickThrough = (selector: string): Promise<void> =>
  view.click(selector).catch(() => {});

/**
 * Click something that may sit below the fold. Bun's selector click waits for
 * the element to be "actionable", and Chrome treats in-viewport as part of
 * that — WebKit scrolls to it, Chrome refuses — so a target that is off-screen
 * times out rather than being brought into view. The generated slot form grows
 * as list rows are added, so scroll the target to the middle first. A no-op
 * when it is already visible.
 */
const clickIntoView = async (selector: string): Promise<void> => {
  await view.scrollTo(selector, { block: "center" });
  await view.click(selector);
};

/**
 * Navigate, tolerating a page that is still settling. A redirect paints its
 * flash before the document finishes loading, and a navigate() issued in that
 * window is cancelled rather than failed — Chrome reports net::ERR_ABORTED,
 * WebKit waits it out. So let the current document finish first, then load,
 * retrying once if the first attempt was cancelled anyway. `readyState` is
 * `complete` on the initial about:blank, so the first navigation pays nothing.
 */
const goto = async (url: string): Promise<void> => {
  await until(
    () => view.evaluate<string>("document.readyState").catch(() => "loading"),
    (state) => state === "complete",
    5_000,
  );
  try {
    await view.navigate(url);
  } catch (error) {
    if (!String(error).includes("ERR_ABORTED")) throw error;
    await view.navigate(url);
  }
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** The rendered height of the first element matching `selector`, or null. */
const renderedHeight = (selector: string): Promise<number | null> =>
  view.evaluate<number | null>(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      return el ? Math.round(el.getBoundingClientRect().height) : null;
    })()`,
  );

/**
 * The rendered height of `selector` once a coarse-pointer rule has applied, or
 * 0 if it never does.
 *
 * Chrome's emulated touch input reaches `matchMedia("(pointer: coarse)")` a
 * beat before the cascade is re-resolved, so the first measurement after a
 * navigation can still be the mouse height. Waiting for the rule's own
 * `min-height` to land makes the height below the real result; a missing rule
 * never settles, and the caller's assertion then fails on 0 rather than
 * passing on whichever way the race went.
 */
const touchTarget = (selector: string): Promise<number> =>
  until(
    () =>
      view.evaluate<{ height: number; minHeight: string } | null>(
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return null;
          return {
            height: Math.round(el.getBoundingClientRect().height),
            minHeight: getComputedStyle(el).minHeight,
          };
        })()`,
      ),
    (value) => value?.minHeight === "44px",
  ).then((value) => (value?.minHeight === "44px" ? value.height : 0));

/**
 * How far the page scrolls sideways, in pixels: the document's content width
 * minus the viewport's. Zero or less means it fits; a positive value means a
 * control hangs off the right edge, which is the bug phone widths keep
 * finding on the media pages.
 */
const horizontalOverflow = (): Promise<number> =>
  view.evaluate<number>(
    "document.documentElement.scrollWidth - document.documentElement.clientWidth",
  );

/**
 * The vertical space between consecutive `.cms-field` boxes that are direct
 * children of `root`, in pixels.
 *
 * Only field-to-field gaps are measured; a non-field sibling (the settings
 * heading, the delete link) is skipped, because `--field-gap` governs the space
 * between fields and nothing else. The image field's own parts are *inside* one
 * `.cms-field`, so its heading-to-parts air never counts either.
 */
const fieldGaps = (root: string): Promise<number[] | null> =>
  view.evaluate<number[] | null>(
    `(() => {
      const parent = document.querySelector(${JSON.stringify(root)});
      if (!parent) return null;
      const fields = Array.from(parent.children).filter((el) =>
        el.classList.contains("cms-field"),
      );
      return fields.slice(1).map((field, index) => {
        const previous = fields[index].getBoundingClientRect();
        return (
          Math.round(
            (field.getBoundingClientRect().top - previous.bottom) * 100,
          ) / 100
        );
      });
    })()`,
  );

/**
 * The vertical space between consecutive visible children of `root`, in
 * pixels. The image field's picker and Alt text are children of one parts
 * wrapper, so this measures the `--field-gap` between them the way `fieldGaps`
 * measures it between two fields.
 */
const childGaps = (root: string): Promise<number[] | null> =>
  view.evaluate<number[] | null>(
    `(() => {
      const parent = document.querySelector(${JSON.stringify(root)});
      if (!parent) return null;
      const children = Array.from(parent.children).filter(
        (el) => el.getClientRects().length > 0,
      );
      return children.slice(1).map((child, index) => {
        const previous = children[index].getBoundingClientRect();
        return (
          Math.round(
            (child.getBoundingClientRect().top - previous.bottom) * 100,
          ) / 100
        );
      });
    })()`,
  );

/**
 * The vertical space from a field box's bottom to the top of the next sibling
 * of the container it sits in, in pixels.
 *
 * This is the gap an editor sees: the space from a control to the next field,
 * or from an image part's control to the next part. A field with a character
 * counter must measure the same as one without — the counter belongs on the
 * label row, not in a row of its own under the box.
 */
const boxToNextSibling = (
  box: string,
  containerClass: string,
): Promise<number | null> =>
  view.evaluate<number | null>(
    `(() => {
      const el = document.querySelector(${JSON.stringify(box)});
      const container = el?.closest(${JSON.stringify(`.${containerClass}`)});
      const next = container?.nextElementSibling;
      if (!el || !next) return null;
      return (
        Math.round(
          (next.getBoundingClientRect().top - el.getBoundingClientRect().bottom) *
            100,
        ) / 100
      );
    })()`,
  );

const siteHtml = (body: string): Response =>
  new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
      `<link rel="icon" href="data:,"><title>Test site</title></head>` +
      `<body>${body}</body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

/**
 * The site's own session: a cookie the site's login set. The plugin's sign-in
 * route resolves the site user through this, the way a real site wires it to
 * its own session lookup.
 */
const siteUserId = (req: Request): string | null => {
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)site_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
};

/** The site's home, carrying the Edit content link the plugin helper mints. */
const siteHome = async (): Promise<Response> => {
  const link = adminId
    ? await createEditContentLink(sql, { userId: adminId, cmsUrl: CMS_BASE })
    : null;

  // The site renders its own page: it asks the plugin for the published slot's
  // content and puts it through the block's render function. Here the block is
  // just markup, so the reader and the rich text renderer are the whole path.
  const hero = contentReader ? await contentReader.getSlot("home.hero") : null;
  const heroMarkup = hero
    ? `<section class="hero"><h1 class="hero-heading">${escapeHtml(
        String(hero.heading),
      )}</h1><div class="hero-body">${renderRichText(
        hero.body as RichTextDocument,
      )}</div></section>`
    : '<section class="hero" data-empty="true"><p>No hero yet</p></section>';

  return siteHtml(
    `<h1>Test site</h1>${heroMarkup}` +
      (link
        ? `<a class="edit-content" href="${link}">Edit content</a>`
        : "<p>Signed out</p>"),
  );
};

/** The site's login: a form, like a real site's own sign-in page. */
const siteLogin = (next: string): Response =>
  siteHtml(
    "<h1>Sign in to the site</h1>" +
      `<form method="post" action="/login">` +
      `<input type="hidden" name="next" value="${escapeHtml(next)}">` +
      `<button type="submit" class="site-login-submit">Sign in</button>` +
      "</form>",
  );

const startSite = (): void => {
  site = Bun.serve({
    port: SITE_PORT,
    routes: {
      "/": siteHome,
      "/login": {
        GET: (req) =>
          siteLogin(new URL(req.url).searchParams.get("next") ?? "/"),
        POST: async (req) => {
          const form = await req.formData();
          const submitted = String(form.get("next") ?? "/");
          // A relative `next` only, so the fake login can't be pointed at
          // another host.
          const next = submitted.startsWith("/") ? submitted : "/";
          return new Response("", {
            status: 303,
            headers: {
              Location: next,
              "Set-Cookie": `site_session=${encodeURIComponent(adminId)}; Path=/; HttpOnly; SameSite=Lax`,
            },
          });
        },
      },
      // The route the plugin mounts on a real site: it checks the site user
      // against `cms_identities` and mints the handoff token the CMS spends.
      "/cms/sign-in": (req) =>
        handleCmsSignIn(req, { sql, cmsUrl: CMS_BASE, getUserId: siteUserId }),
    },
  });
};

// The block and slot the CMS builds a form from. The list gives the page
// script something to do (Add appends a row) and the text field something to
// type into, so a save proves the script rebuilt the hidden content field. The
// image and link fields are optional — the save test leaves them empty — and
// exist so the smoke run can measure every kind of editor field box: a plain
// text input, an image's alt input and the link's Button text.
const hero = block(
  "hero",
  { label: "Hero" },
  {
    heading: text({ label: "Heading", max: 80 }),
    body: richText({ label: "Body", required: false }),
    tags: list(text({ label: "Tag" }), { label: "Tags", max: 5 }),
    photo: image({ label: "Photo", required: false, minWidth: 1200 }),
    cta: link({ label: "Call to action", required: false }),
  },
  () => null,
);

// The page type behind the page editor, so its settings controls render.
const landing: PageTypeDefinition = pageType("landing", {
  allowedBlocks: [hero],
});

// A second page type, so the Pages list has a page-type group after a section
// group and the spacing check has a heading after the first to measure.
const article: PageTypeDefinition = pageType("article", {
  allowedBlocks: [hero],
});

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required (run via bun run test:browser)");
  }

  sql = new SQL(process.env.DATABASE_URL, { max: 3 });

  // Make the database look like a site the CMS reads: the site's `users` table
  // and the `cms_identities` view over it. The CMS's own tables are created by
  // the server's boot migrations below.
  await prepareDatabase(sql);

  // The CMS, as a real subprocess against the test database. Its boot also runs
  // the migrations, so this exercises boot and — on teardown — the SIGTERM
  // drain. It gets its own port and matching APP_URL (CSRF origin validation
  // compares them exactly) and points at the stand-in site for sign-in.
  server = Bun.spawn(["bun", "src/server/main.ts"], {
    env: {
      ...process.env,
      NODE_ENV: "development",
      PORT: String(CMS_PORT),
      APP_URL: CMS_BASE,
      SITE_APP_URL: SITE_BASE,
    },
    stdout: "pipe",
    stderr: "inherit",
  });

  (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of server.stdout as ReadableStream<Uint8Array>) {
      serverLog += decoder.decode(chunk);
    }
  })();

  // Bun.fetch, not fetch: the happy-dom preload replaces global fetch with
  // one that enforces the Same Origin Policy against its fake window. Probe
  // /health, not the root: the root is a redirect into the site's sign-in, and
  // the stand-in site is not started until after this readiness check.
  const ready = await until(
    () =>
      Bun.fetch(`${CMS_BASE}/health`)
        .then((res) => res.ok)
        .catch(() => false),
    (ok) => ok === true,
    20_000,
  );
  if (!ready)
    throw new Error(`Server did not answer on ${CMS_BASE}\n${serverLog}`);

  // A clean slate on the tables the CMS owns, then the site user and the block
  // and slot the journeys act on. The site's `users` table is truncated by
  // `cleanupTestData`, guarded by an existence check.
  await cleanupTestData(sql);
  adminId = (await seedIdentity(sql, "editor@example.com")).id;
  await seedBlockType(sql, hero);
  slotId = await seedSlot(sql, {
    name: "home.hero",
    blockName: "hero",
    label: "Hero",
  });

  // One image for the media detail's phone layout. No bucket is configured in
  // the smoke run, so this is an insert rather than an upload; the detail page
  // only needs the row to render its form.
  mediaId = crypto.randomUUID();
  await sql`
    INSERT INTO cms_media
      (id, object_key, content_type, byte_size, width, height, alt, variants)
    VALUES (${mediaId}, ${`media/${mediaId}/original.jpg`}, ${"image/jpeg"},
            ${2048}, ${800}, ${600}, ${"A smoke-test photo"}, ${jsonbValue([])})
  `;

  // A page and its type, for the settings fields the height and gap checks
  // measure. `createPage` is the same service the New page form calls, so the
  // row is what a real page create leaves behind.
  await seedPageType(sql, landing);
  await seedPageType(sql, article);
  // A section over the first page, so the Pages list exercises both kinds of
  // group: one section, then the page-type fallbacks.
  await seedSection(sql, {
    name: "studio",
    label: "Studio",
    paths: ["/smoke-page"],
    position: 0,
  });
  const created = await createPage({
    pageType: "landing",
    url: "/smoke-page",
    title: "Smoke page",
  });
  if (!created.ok) throw new Error("page seed failed");
  pageId = created.page.id;
  // Two more pages in two page-type groups, so the spacing check has more than
  // one group heading after the first.
  for (const page of [
    { pageType: "article", url: "/smoke-article", title: "Smoke article" },
    { pageType: "landing", url: "/smoke-other", title: "Smoke other page" },
  ]) {
    const result = await createPage(page);
    if (!result.ok) throw new Error(`page seed failed for ${page.url}`);
  }

  // A published header menu: a heading over a page link, then a URL link.
  // The menu editor is the one CMS form with no script, so the smoke run
  // walks a row action through a real browser.
  menuId = await seedMenu(sql, { name: "header", label: "Header", depth: 2 });
  const menuDraft = await saveMenuDraft({
    menuId,
    content: {
      items: [
        {
          label: "Studio",
          children: [{ link: { type: "page", pageId } }],
        },
        { label: "Blog", link: { type: "url", url: "/blog" } },
      ],
    },
    baseRevisionId: null,
    actorId: adminId,
  });
  if (!menuDraft.ok) throw new Error("menu seed failed");
  const menuPublished = await publishMenu({ menuId });
  if (!menuPublished.ok) throw new Error("menu publish failed");

  // The site's reader, over the same shared pool. The stand-in site renders
  // through it, so the smoke run exercises the real read path end to end.
  contentReader = createContentReader({ sql });

  startSite();

  view = new Bun.WebView({
    width: 1280,
    height: 900,
    console: (type, ...args) => {
      if (type === "error") pageErrors.push(args.map(String).join(" "));
    },
    // Bun drives an installed Chrome over CDP off macOS; macOS uses the system
    // WebKit, which is why this file runs on a Mac with no browser installed.
    // The Chrome the CI job installs is not the distro package: its sandbox
    // helper isn't root-owned, while Ubuntu 23.10+ — the runner image — forbids
    // the unprivileged user namespace Chrome otherwise builds its sandbox from
    // (`kernel.apparmor_restrict_unprivileged_userns=1`). Headless Chrome there
    // then exits before the first page — "Chrome process closed the pipe" —
    // unless it skips the sandbox, which is fine for a browser that only ever
    // loads the two localhost servers below. A small `/dev/shm` kills it the
    // same way, hence the second flag. Neither applies to WebKit, so they are
    // set only off macOS; passing `argv` also forces spawn mode, so a run never
    // attaches to a Chrome another process left open.
    ...(process.platform === "darwin"
      ? {}
      : {
          backend: {
            type: "chrome" as const,
            argv: ["--no-sandbox", "--disable-dev-shm-usage"],
          },
        }),
  });
});

afterAll(async () => {
  view?.close();
  site?.stop(true);
  // SIGTERM, not kill(): teardown doubles as a live check of the graceful
  // shutdown handler. A hang here means the drain regressed.
  server?.kill("SIGTERM");
  await server?.exited;
  await sql?.end();
});

describe("browser smoke", () => {
  test("a signed-out CMS visit signs in through the site and back", async () => {
    // No cookie yet: the root redirects to /cms, and /cms answers a redirect
    // chain out to the site's sign-in route and then to the site's own login.
    await goto(`${CMS_BASE}/`);

    const loginUrl = await until(
      async () => view.url,
      (url) => url.includes("/login?next="),
    );
    expect(decodeURIComponent(loginUrl)).toContain("next=/cms/sign-in");

    // The site's login runs first (password or magic link — the CMS doesn't
    // care), then its /cms/sign-in route mints the handoff token.
    await clickThrough("button.site-login-submit");

    // Back on the CMS's confirm step. The GET only shows the button; the POST
    // spends the token. Wait on the subtitle: the site's own page carries an
    // "Edit content" link, so a shared word alone could match before the hop.
    const confirm = await until(bodyText, (text) =>
      text.includes("Confirm to open the editor"),
    );
    expect(confirm).toContain("Continue to ");

    await clickThrough("form button.login-submit");

    const signedIn = await until(bodyText, (text) => text.includes("Sign out"));
    // /cms opens Pages; the slots are a nav item away, on Shared content.
    expect(signedIn).toContain("Shared content");
    expect(signedIn).not.toContain("Site-wide");

    // `view.url` can lag a form POST redirect in Bun.WebView, so read the live
    // document location instead.
    const url = await view.evaluate<string>("location.href");
    expect(url.startsWith(`${CMS_BASE}/cms`)).toBe(true);

    await goto(`${CMS_BASE}/cms/slots`);
    const shared = await until(bodyText, (text) => text.includes("Hero"));
    expect(shared).toContain("Hero");

    // Menus are their own nav item, after Shared content, and a menu opens
    // its editor.
    expect(signedIn).toContain("Menus");
    await goto(`${CMS_BASE}/cms/menus`);
    const list = await until(bodyText, (text) => text.includes("Header"));
    expect(list).toContain("Live");
    await goto(`${CMS_BASE}/cms/menus/${menuId}`);
    const editor = await until(bodyText, (text) => text.includes("Blog"));
    expect(editor).toContain("Select an item to change it.");
  });

  // A row button posts the whole form and the server answers with the rows
  // rearranged. A real browser proves the button
  // submits its own value and that the nested row is drawn indented.
  test("a menu row action posts back and re-renders the outline", async () => {
    await goto(`${CMS_BASE}/cms/menus/${menuId}`);
    await until(bodyText, (text) => text.includes("Blog"));

    const indent = await view.evaluate<number>(
      `(() => {
        const top = document.querySelector("#menu-item-1 [data-fold-title]").getBoundingClientRect().left;
        const nested = document.querySelector("#menu-item-2 [data-fold-title]").getBoundingClientRect().left;
        return Math.round(nested - top);
      })()`,
    );
    expect(indent).toBeGreaterThan(0);

    // Move Blog above Studio. Nothing is saved: the rows come back reordered.
    await view.click("#menu-item-3 summary");
    await view.scrollTo("button[value='up:2']", { block: "center" });
    await clickThrough("button[value='up:2']");
    const moved = await until(
      () =>
        view.evaluate<string>(
          `document.querySelector("input[name='rows.0.label']")?.value ?? ""`,
        ),
      (value) => value === "Blog",
    );
    expect(moved).toBe("Blog");
    expect(await bodyText()).toContain("Unsaved changes");
  });

  // The tap target is a `@media (pointer: coarse)` rule, so it can only be
  // proved in a browser: happy-dom has no media queries and the unit tests can
  // only see that the rule exists. The sign-in page is the control the ticket
  // names, and the breadcrumb is the smallest link target in the CMS. Touch
  // emulation is Chrome's CDP, so this skips the macOS WebKit run — the CI
  // browser job is Chrome, which is where it counts.
  test.skipIf(process.platform === "darwin")(
    "buttons and breadcrumb links meet the tap target on touch screens",
    async () => {
      // A signed-in visitor is bounced from /handoff to /cms, so start signed
      // out. (The journey test above leaves the browser signed in.)
      await goto(`${CMS_BASE}/cms`);
      await clickThrough("form[action='/auth/logout'] button");
      await until(bodyText, (text) => text.includes("Sign in"));

      // Mint a handoff token the way the site's own sign-in route does, rather
      // than walking the whole journey again. The GET only shows the confirm
      // button; the token is spent by the POST below.
      const minted = await Bun.fetch(`${SITE_BASE}/cms/sign-in`, {
        headers: { cookie: `site_session=${encodeURIComponent(adminId)}` },
        redirect: "manual",
      });
      const handoff = minted.headers.get("location") ?? "";
      expect(handoff).toContain(`${CMS_BASE}/handoff?token=`);

      // A mouse keeps today's 32px control height: no emulation, desktop width.
      await goto(handoff);
      await until(
        () => renderedHeight(".login-submit"),
        (height) => height !== null,
      );
      expect(await renderedHeight(".login-submit")).toBe(32);

      // A phone gets the 44px target. Enable touch emulation, then navigate:
      // Chrome derives `pointer: coarse` from the emulated touch input.
      await view.resize(390, 844);
      await view.cdp("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
      await view.cdp("Emulation.setEmitTouchEventsForMouse", {
        enabled: true,
        configuration: "mobile",
      });
      await goto(handoff);
      expect(await touchTarget(".login-submit")).toBeGreaterThanOrEqual(44);

      // Sign in so the CMS's own chrome is reachable, then measure a breadcrumb
      // link on the slot editor — 12px text that was about 17px tall on its
      // own and had no padding.
      await clickThrough("form button.login-submit");
      await until(bodyText, (text) => text.includes("Sign out"));
      await goto(`${CMS_BASE}/cms/slots/${slotId}`);
      expect(await touchTarget(".cms-breadcrumb a")).toBeGreaterThanOrEqual(44);

      // Leave the shared view as the tests below expect it: no touch
      // emulation, desktop size.
      await view.cdp("Emulation.setEmitTouchEventsForMouse", {
        enabled: false,
      });
      await view.cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
      await view.resize(1280, 900);
    },
  );

  test("a CMS page renders with a title and an applied stylesheet", async () => {
    // Continues signed in from the journey above: /cms is the CMS's own page.
    await goto(`${CMS_BASE}/cms`);

    const title = await view.evaluate<string>("document.title");
    expect(title.length).toBeGreaterThan(0);

    // A missing or CSP-blocked stylesheet leaves styleSheets empty while the
    // HTML still renders — the classic "passes every test, unstyled in prod".
    const styleSheets = await view.evaluate<number>(
      "document.styleSheets.length",
    );
    expect(styleSheets).toBeGreaterThan(0);
  });

  test("the Pages list spaces every group heading from the group above", async () => {
    // Continues signed in from the journey above. Two groups in display
    // order: the seeded section, then "Other pages".
    await goto(`${CMS_BASE}/cms/pages`);

    // For every group heading after the first, the gap from the previous
    // group's last card to the heading, and the gap from the heading to its
    // own first card.
    const measure = () =>
      view.evaluate<{
        width: number;
        pairs: { above: number; below: number }[];
      }>(
        `(() => {
          const groups = Array.from(
            document.querySelectorAll(".cms-page-group"),
          );
          return {
            width: window.innerWidth,
            pairs: groups
              .slice(1)
              .map((group, index) => {
                const cards = groups[index].querySelectorAll(
                  ".cms-tree-row",
                );
                const lastCard = cards[cards.length - 1];
                const heading = group.querySelector(
                  ".cms-page-group-heading",
                );
                const firstCard = group.querySelector(".cms-tree-row");
                if (!lastCard || !heading || !firstCard) return null;
                const above =
                  heading.getBoundingClientRect().top -
                  lastCard.getBoundingClientRect().bottom;
                const below =
                  firstCard.getBoundingClientRect().top -
                  heading.getBoundingClientRect().bottom;
                return {
                  above: Math.round(above * 100) / 100,
                  below: Math.round(below * 100) / 100,
                };
              })
              .filter(Boolean),
          };
        })()`,
      );

    for (const [width, height] of [
      [390, 844],
      [1280, 900],
    ] as const) {
      await view.resize(width, height);
      const measured = await until(
        measure,
        (value) => value.width === width && value.pairs.length === 1,
      );
      for (const pair of measured.pairs) {
        // `--space-8` (32px) above a later heading, and at least twice the
        // 12px below it, so the heading reads as the start of the group that
        // follows rather than the end of the one above.
        expect(pair.above).toBeGreaterThanOrEqual(32);
        expect(pair.above).toBeGreaterThanOrEqual(pair.below * 2);
      }
    }
  });

  test("the client bundle runs the nav script", async () => {
    await goto(`${CMS_BASE}/cms`);

    // `data-nav-enhanced` is set only by src/client/components/nav-menu.ts at
    // init — proves main.js was served, passed CSP, executed, and the nav was
    // wired. (The Forms demo used to provide this proof; it was removed.)
    const enhanced = await until(
      () =>
        view.evaluate<string>(
          `document.querySelector('[data-component="nav"]')?.dataset.navEnhanced ?? "missing"`,
        ),
      (value) => value !== "missing",
    );
    expect(enhanced).toBe("");
  });

  test("the CMS form script rebuilds the content field on save", async () => {
    // Continues signed in from the journey above.
    await goto(`${CMS_BASE}/cms/slots/${slotId}`);

    // The server rendered one empty list row; the client script appends a
    // second on click. That only happens if cms-form.js loaded, passed CSP and
    // ran — a CSP-blocked bundle passes every unit test and fails only here.
    const rowCount = () =>
      view.evaluate<number>(
        `document.querySelectorAll("[data-list-items] > [data-list-item]").length`,
      );
    const before = await rowCount();
    await clickIntoView("[data-list-add]");
    // Bun's Chrome backend can leave a click's completion handler pending, and
    // a `evaluate` issued straight after stalls behind it. A beat, then read.
    await Bun.sleep(300);
    expect(await rowCount()).toBe(before + 1);

    // Save a heading. The input has no `name`: only the hidden `content` field
    // is submitted, and only the script rebuilds it from the inputs, so a saved
    // heading proves the script ran on submit too. `requestSubmit()` fires the
    // same submit event a click would — the script's listener included — without
    // waiting on a click's navigation, which stalls the same way.
    await clickIntoView("#cms-field-heading");
    await view.type("Hero heading from the smoke test");
    await Bun.sleep(300);
    await view
      .evaluate(`document.querySelector("form[data-cms-form]").requestSubmit()`)
      .catch(() => {});

    const saved = await until(bodyText, (text) =>
      text.includes("Draft saved."),
    );
    expect(saved).toContain("Draft saved.");
  });

  test("every single-line editor field box is one height", async () => {
    // Continues signed in from the journey above. The slot form has a plain
    // text input, an image's alt input and a link's Button text; the page
    // editor has the URL input and the page-type select. All five are field
    // boxes under `.cms-field`, so all five take `--field-height`.
    await goto(`${CMS_BASE}/cms/slots/${slotId}`);
    await until(
      () =>
        view.evaluate<boolean>(
          `document.querySelector("#cms-field-heading") !== null`,
        ),
      (present) => present,
    );
    const slotHeights = {
      heading: await renderedHeight("#cms-field-heading"),
      alt: await renderedHeight("#cms-field-photo-alt"),
      buttonText: await renderedHeight(".cms-link-text input"),
    };
    expect(slotHeights).toEqual({ heading: 44, alt: 44, buttonText: 44 });

    await goto(`${CMS_BASE}/cms/pages/${pageId}`);
    await until(
      () => view.evaluate<boolean>(`document.querySelector("#url") !== null`),
      (present) => present,
    );
    const pageHeights = {
      url: await renderedHeight("#url"),
      pageType: await renderedHeight("#pageType"),
    };
    expect(pageHeights).toEqual({ url: 44, pageType: 44 });
  });

  test("consecutive editor field boxes keep one gap", async () => {
    // The hero block has five fields (heading, body, tags, photo, cta), so
    // four field-to-field gaps; the page settings has five fields too (page
    // type, URL, title, SEO description, social image).
    await goto(`${CMS_BASE}/cms/slots/${slotId}`);
    await until(
      () =>
        view.evaluate<boolean>(
          `document.querySelector(".cms-fields") !== null`,
        ),
      (present) => present,
    );
    expect(await fieldGaps(".cms-fields")).toEqual([16, 16, 16, 16]);

    // A field with a character counter measures from its box to the next field
    // the same as an image part without one: the counter is on the label row,
    // not in a row of its own that pads the gap.
    expect(await boxToNextSibling("#cms-field-heading", "cms-field")).toBe(16);

    // Inside the image field, the picker and the Alt text are one --field-gap
    // apart; the old Media id box that used to separate them is gone.
    expect(await childGaps("#cms-field-photo .cms-image-parts")).toEqual([16]);

    // The closed picker is a field box too, so it fills the field's width
    // rather than shrinking to its buttons.
    const pickerWidths = await view.evaluate<[number, number] | null>(
      `(() => {
        const field = document.querySelector("#cms-field-photo");
        const picker = field?.querySelector(".cms-image-picker");
        return field && picker
          ? [
              Math.round(field.getBoundingClientRect().width),
              Math.round(picker.getBoundingClientRect().width),
            ]
          : null;
      })()`,
    );
    expect(pickerWidths?.[0]).toBeGreaterThan(0);
    expect(pickerWidths?.[0]).toBe(pickerWidths?.[1]);

    await goto(`${CMS_BASE}/cms/pages/${pageId}`);
    await until(
      () =>
        view.evaluate<boolean>(
          `document.querySelector(".cms-page-settings") !== null`,
        ),
      (present) => present,
    );
    expect(await fieldGaps(".cms-page-settings")).toEqual([16, 16, 16, 16]);
  });

  // A phone's editor ends in the sticky action bar, so a warning that opens
  // after a pick can land behind it. The line carries the bar's height as
  // `scroll-margin-bottom`, and the picker scrolls it into view with
  // `block: "nearest"` once the dialog has closed.
  test("a warning after a pick clears the sticky bar on a phone", async () => {
    await goto(`${CMS_BASE}/cms/slots/${slotId}`);
    await until(
      () =>
        view.evaluate<boolean>(
          `document.querySelector("#cms-field-photo [data-image-picker-choose]") !== null`,
        ),
      (present) => present,
    );

    await view.resize(390, 844);
    // Put the image field against the bottom edge, where the bar covers it, and
    // open the picker with a plain click: `view.click` would scroll the target
    // back into reach first and never reproduce the case being tested.
    await view.evaluate(
      `document.querySelector("#cms-field-photo").scrollIntoView({ block: "end" })`,
    );
    await Bun.sleep(200);
    await view.evaluate(
      `document.querySelector("#cms-field-photo [data-image-picker-choose]").click()`,
    );

    // The library holds one 800×600 row and this field wants 1200px, so the
    // pick warns. The card is built by the picker, so wait for it to arrive.
    const option = await until(
      () =>
        view.evaluate<string>(
          `document.querySelector("[data-image-picker-option]")?.dataset.id ?? ""`,
        ),
      (id) => id !== "",
    );
    expect(option).not.toBe("");
    await view.evaluate(
      `document.querySelector("[data-image-picker-option]").click()`,
    );

    // `nearest` counts the margin box, so once the smooth scroll settles the
    // line is inside the viewport and above the bar rather than behind it.
    const measured = await until(
      () =>
        view.evaluate<{
          warningTop: number;
          warningBottom: number;
          barTop: number;
          barHeight: number;
          margin: number;
        } | null>(
          `(() => {
            const warning = document.querySelector(
              "#cms-field-photo [data-image-warning]",
            );
            const bar = document.querySelector(".cms-actions");
            if (!warning || warning.hidden || !bar) return null;
            const line = warning.getBoundingClientRect();
            const sticky = bar.getBoundingClientRect();
            return {
              warningTop: Math.round(line.top),
              warningBottom: Math.round(line.bottom),
              barTop: Math.round(sticky.top),
              barHeight: Math.round(sticky.height),
              margin: Number.parseFloat(
                getComputedStyle(warning).scrollMarginBottom,
              ),
            };
          })()`,
        ),
      (value) =>
        value !== null &&
        value.warningTop >= 0 &&
        value.warningBottom <= value.barTop,
    );

    expect(measured).not.toBeNull();
    // At least the bar's height, so `nearest` can never leave the line behind it.
    expect(measured?.margin).toBeGreaterThanOrEqual(measured?.barHeight ?? 0);
    expect(measured?.warningTop).toBeGreaterThanOrEqual(0);
    expect(measured?.warningBottom).toBeLessThanOrEqual(measured?.barTop ?? 0);

    await view.resize(1280, 900);
  });

  // The Add block menu opens upward by default. On a phone with Add block near
  // the top of the screen, upward would put its first items behind the sticky
  // nav, where a real tap hits the nav's logo link instead (PR #129). The
  // client measures the room between the bar and the button and opens the menu
  // below when that is shorter than the menu. Only a real engine has sticky
  // positioning and the rects the measurement reads, so this proves it here
  // rather than in happy-dom.
  test("the Add block menu opens clear of the nav on a phone", async () => {
    await view.resize(390, 844);
    await goto(`${CMS_BASE}/cms/pages/${pageId}`);
    await until(
      () =>
        view.evaluate<boolean>(
          `document.querySelector("[data-block-add-toggle]") !== null`,
        ),
      (present) => present,
    );

    // Put Add block 60px from the top, with the 56px nav over the page above
    // it — the position the bug was reported at. The page's settings run well
    // below the button, so there is room to scroll it up there.
    await view.evaluate(
      `(() => {
        const toggle = document.querySelector("[data-block-add-toggle]");
        const top = toggle.getBoundingClientRect().top + window.scrollY;
        window.scrollTo(
          0,
          Math.max(
            0,
            Math.min(
              document.documentElement.scrollHeight - window.innerHeight,
              top - 60,
            ),
          ),
        );
      })()`,
    );

    // Un-hide the menu by pressing the toggle. Click through the DOM:
    // `view.click` scrolls the target into "actionable" reach first, which
    // would move the button away from the position being measured.
    await view.evaluate(
      `document.querySelector("[data-block-add-toggle]").click()`,
    );

    const measured = await until(
      () =>
        view.evaluate<{
          navBottom: number;
          placement: string | null;
          items: { label: string; top: number }[];
        } | null>(
          `(() => {
            const nav = document.querySelector('[data-component="nav"]');
            const menu = document.querySelector("[data-block-add-menu]");
            if (!nav || !menu || menu.hidden) return null;
            const items = Array.from(
              menu.querySelectorAll("[data-block-add]"),
            )
              .filter((item) => !item.hidden)
              .map((item) => ({
                label: item.textContent.trim(),
                top: Math.round(item.getBoundingClientRect().top),
              }));
            if (items.length === 0) return null;
            return {
              navBottom: Math.round(nav.getBoundingClientRect().bottom),
              placement: menu.getAttribute("data-placement"),
              items,
            };
          })()`,
        ),
      (value) => value !== null,
    );

    expect(measured).not.toBeNull();
    // There is less room above than the menu needs, so the client must have
    // chosen below rather than let the first item land under the bar.
    expect(measured?.placement).toBe("below");
    expect(measured?.items.length).toBeGreaterThan(0);
    for (const item of measured?.items ?? []) {
      expect(item.top).toBeGreaterThanOrEqual(measured?.navBottom ?? 0);
    }

    // The view is shared by every test in the file: put it back.
    await view.resize(1280, 900);
  });

  // The block header's controls change shape only on a coarse pointer. The
  // button's own box must stay the 44px target (an audit measures that box),
  // while the pill drawn inside it is smaller, and the whole control must sit
  // inside the 44px header band rather than overhang its bottom border.
  // happy-dom has no media queries and the CSS unit test reads the source;
  // only a real engine gives the laid-out boxes and the pseudo-element.
  test.skipIf(process.platform === "darwin")(
    "the block header's controls fit the band on a phone",
    async () => {
      // Navigate before resizing: the CDP target a fresh WebView resizes does
      // not exist yet when this test runs alone.
      await goto(`${CMS_BASE}/cms/pages/${pageId}`);
      await view.resize(390, 844);
      await view.cdp("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
      await view.cdp("Emulation.setEmitTouchEventsForMouse", {
        enabled: true,
        configuration: "mobile",
      });
      await goto(`${CMS_BASE}/cms/pages/${pageId}`);
      await until(
        () =>
          view.evaluate<boolean>(
            `document.querySelector("[data-block-add-toggle]") !== null`,
          ),
        (present) => present,
      );

      // The page has no blocks yet; add the hero through the editor's own
      // menu, which clones the server-rendered template into the form.
      await view.evaluate(
        `document.querySelector("[data-block-add-toggle]").click()`,
      );
      await view.evaluate(
        `document.querySelector('[data-block-add="hero"]').click()`,
      );

      const measured = await until(
        () =>
          view.evaluate<{
            bandTop: number;
            bandBottom: number;
            bandHeight: number;
            actionsTop: number;
            moves: number;
            removes: number;
            controls: {
              height: number;
              top: number;
              bottom: number;
              pillHeight: number;
            }[];
          } | null>(
            `(() => {
              const block = document.querySelector("[data-cms-block]");
              const legend = block?.querySelector(".cms-block-legend");
              const actions = block?.querySelector(".cms-block-actions");
              if (!block || !legend || !actions) return null;
              const band = legend.getBoundingClientRect();
              const controls = Array.from(
                actions.querySelectorAll(
                  ".cms-block-move, .cms-block-remove",
                ),
              ).map((control) => {
                const box = control.getBoundingClientRect();
                return {
                  height: Math.round(box.height),
                  top: Math.round(box.top),
                  bottom: Math.round(box.bottom),
                  pillHeight: Math.round(
                    Number.parseFloat(
                      getComputedStyle(control, "::before").height,
                    ),
                  ),
                };
              });
              return {
                bandTop: Math.round(band.top),
                bandBottom: Math.round(band.bottom),
                bandHeight: Math.round(band.height),
                actionsTop: Math.round(actions.getBoundingClientRect().top),
                moves: actions.querySelectorAll(".cms-block-move").length,
                removes: actions.querySelectorAll(".cms-block-remove").length,
                controls,
              };
            })()`,
          ),
        (value) =>
          value !== null &&
          value.controls.length >= 3 &&
          value.controls.every((control) => control.height === 44),
        5_000,
      );

      expect(measured).not.toBeNull();
      // The ticket asked for the header not to stretch: the band keeps its
      // height and the controls fit inside it.
      expect(measured?.bandHeight).toBe(44);
      expect(measured?.actionsTop).toBe(measured?.bandTop);
      expect(measured?.moves).toBe(2);
      expect(measured?.removes).toBe(1);
      for (const control of measured?.controls ?? []) {
        // The element's own box is the target, so an audit measuring the
        // button reads 44px rather than the pill's smaller height.
        expect(control.height).toBeGreaterThanOrEqual(44);
        expect(control.pillHeight).toBe(36);
        // Nothing overhangs the band's top or bottom border.
        expect(control.top).toBeGreaterThanOrEqual(measured?.bandTop ?? 0);
        expect(control.bottom).toBeLessThanOrEqual(measured?.bandBottom ?? 0);
      }

      // The view is shared by every test in the file: put it back.
      await view.cdp("Emulation.setEmitTouchEventsForMouse", {
        enabled: false,
      });
      await view.cdp("Emulation.setTouchEmulationEnabled", {
        enabled: false,
      });
      await view.resize(1280, 900);
    },
  );

  test("a published slot renders on the site within seconds", async () => {
    // Continues signed in from above; the save left a draft whose heading is
    // "Hero heading from the smoke test".
    await goto(`${CMS_BASE}/cms/slots/${slotId}`);

    // Publish asks first: the click opens the dialog, Cancel leaves the slot
    // unpublished, and only Confirm posts.
    //
    // Open state is the platform's: the dialog is a native `<dialog>` (since
    // billet-dialog 0.2) that `showModal()` promotes, so it is the `open`
    // attribute — the old `.is-open` class no longer exists, and polling for it
    // silently burned a full timeout at each wait.
    const dialogOpen = () =>
      view.evaluate<boolean>(
        `(() => {
          const dialog = document.querySelector("[data-bd-root]");
          return dialog ? dialog.open && dialog.matches(":modal") : false;
        })()`,
      );
    await view.scrollTo(".cms-publish-button", { block: "center" });
    await view.click(".cms-publish-button").catch(() => {});
    await until(dialogOpen, (open) => open === true);
    const title = await view.evaluate<string>(
      `document.querySelector(".bd-title")?.textContent ?? ""`,
    );
    expect(title).toStartWith("Publish '");
    if (process.env.SHOT_DIR) {
      const shot = await view.screenshot();
      await Bun.write(`${process.env.SHOT_DIR}/publish-dialog.png`, shot);
    }

    await view.click(".bd-cancel").catch(() => {});
    await until(dialogOpen, (open) => open === false);
    await Bun.sleep(300);
    expect(await bodyText()).not.toContain("Published.");
    expect(
      (await view.evaluate<string>("location.href")).includes("published=1"),
    ).toBe(false);

    await view.click(".cms-publish-button").catch(() => {});
    await until(dialogOpen, (open) => open === true);
    await view.click(".bd-confirm").catch(() => {});

    const published = await until(bodyText, (text) =>
      text.includes("Published."),
    );
    expect(published).toContain("Published.");

    // The site's own request path: the plugin helper reads the published
    // revision and the rich text renderer turns it into markup. The reader
    // re-checks content_version at most once a second (Q3), so a fresh request
    // after the publish is what `until` waits out — re-loading the page each
    // time rather than reading a stale document.
    const heading = await until(
      async () => {
        await goto(`${SITE_BASE}/`);
        return await view.evaluate<string>(
          `document.querySelector(".hero-heading")?.textContent ?? ""`,
        );
      },
      (text) => text.includes("Hero heading from the smoke test"),
    );
    expect(heading).toContain("Hero heading from the smoke test");
  });

  test("the Edit content link signs in through /handoff", async () => {
    // Sign out first: /handoff sends an already-signed-in visitor straight to
    // /cms, so the token would never be spent.
    await goto(`${CMS_BASE}/cms`);
    await clickThrough("form[action='/auth/logout'] button");
    await until(bodyText, (text) => text.includes("Sign in"));

    // The site's home renders the link from the plugin helper — same token
    // mechanism, minted by the site and spent by the CMS.
    await goto(`${SITE_BASE}/`);
    const href = await view.evaluate<string>(
      `document.querySelector("a.edit-content")?.getAttribute("href") ?? ""`,
    );
    expect(href.startsWith(`${CMS_BASE}/handoff?token=`)).toBe(true);

    await clickThrough("a.edit-content");
    const handoffUrl = await until(
      async () => view.url,
      (url) => url.includes("/handoff?token="),
    );
    expect(handoffUrl).toContain(`${CMS_BASE}/handoff?token=`);

    const confirm = await until(bodyText, (text) =>
      text.includes("Confirm to open the editor"),
    );
    expect(confirm).toContain("Continue to ");

    await clickThrough("form button.login-submit");
    const signedIn = await until(bodyText, (text) => text.includes("Sign out"));
    // /cms opens Pages, with Shared content beside it in the nav.
    expect(signedIn).toContain("Shared content");

    // `view.url` can lag the form POST above, so read the live document.
    const url = await view.evaluate<string>("location.href");
    expect(url.startsWith(`${CMS_BASE}/cms`)).toBe(true);
  });

  test("the media detail's Save bar sticks to the bottom on a phone", async () => {
    // Continues signed in from the journey above.
    await goto(`${CMS_BASE}/cms/media/${mediaId}`);
    const present = await until(
      () =>
        view.evaluate<boolean>(
          `document.querySelector(".cms-media-actions .cms-save") !== null`,
        ),
      (found) => found,
    );
    expect(present).toBe(true);

    // At 1280 Save stays the form's last block: no sticky rule applies.
    const wide = await view.evaluate<string>(
      `getComputedStyle(document.querySelector(".cms-media-actions")).position`,
    );
    expect(wide).toBe("static");

    // The media form is long on a phone — focal picker, three previews, alt —
    // so Save's natural place is below the fold.
    await view.resize(390, 844);

    const bar = await until(
      () =>
        view.evaluate<{
          position: string;
          bottom: number;
          viewport: number;
        } | null>(
          `(() => {
            const el = document.querySelector(".cms-media-actions");
            if (!el) return null;
            return {
              position: getComputedStyle(el).position,
              bottom: Math.round(el.getBoundingClientRect().bottom),
              viewport: window.innerHeight,
            };
          })()`,
        ),
      (value) => value?.position === "sticky",
    );
    expect(bar?.position).toBe("sticky");
    // Sticky with `bottom: 0` pins the bar to the scrollport's bottom edge.
    expect(
      Math.abs((bar?.bottom ?? 0) - (bar?.viewport ?? 0)),
    ).toBeLessThanOrEqual(2);

    // The button itself is on screen, not merely its wrapper.
    const saveInView = await view.evaluate<boolean>(
      `(() => {
        const button = document.querySelector(".cms-media-actions .cms-save");
        if (!button) return false;
        const rect = button.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight + 1;
      })()`,
    );
    expect(saveInView).toBe(true);
  });

  test("the media library fits a 320px phone without scrolling sideways", async () => {
    // Continues signed in from the journey above.
    await view.resize(320, 720);
    await goto(`${CMS_BASE}/cms/media`);

    // The upload control and the grid must both be on the page: a redirect to
    // sign-in would fit any width and prove nothing.
    const rendered = await view.evaluate<boolean>(
      `document.querySelector(".cms-media-uploader") !== null &&
        document.querySelector(".cms-media-grid") !== null`,
    );
    expect(rendered).toBe(true);

    await until(
      () => view.evaluate<number>("window.innerWidth"),
      (width) => width === 320,
    );
    expect(await horizontalOverflow()).toBeLessThanOrEqual(0);

    // The view is shared by every test in the file: put it back so a test
    // added after this one does not inherit phone width.
    await view.resize(1280, 900);
  });

  test("an image's page fits a 390px phone without scrolling sideways", async () => {
    // Continues signed in from the journey above. The three focal previews
    // (16:9, 1:1, 4:5) are the widest thing on an image's page.
    await view.resize(390, 844);
    await goto(`${CMS_BASE}/cms/media/${mediaId}`);

    const previews = await view.evaluate<number>(
      `document.querySelectorAll(".cms-focal-preview").length`,
    );
    expect(previews).toBe(3);

    await until(
      () => view.evaluate<number>("window.innerWidth"),
      (width) => width === 390,
    );
    expect(await horizontalOverflow()).toBeLessThanOrEqual(0);

    // Restore the shared view for whatever runs after this test.
    await view.resize(1280, 900);
  });

  test("the export token stacks above Copy on a phone", async () => {
    // Continues signed in from the journey above. The raw token exists only in
    // the response to the create POST, so make one through the real form.
    await view.resize(390, 844);
    await goto(`${CMS_BASE}/cms/export`);

    await view.scrollTo("#export-label", { block: "center" });
    await view.click("#export-label");
    await view.type("Smoke test token");
    await view.scrollTo(".cms-export-create .cms-save", { block: "center" });
    await clickThrough(".cms-export-create .cms-save");

    // Copy ships hidden and `copy-token.ts` reveals it once the page runs;
    // measured before that it has no box and the comparison means nothing.
    const layout = () =>
      view.evaluate<{
        copyVisible: boolean;
        copyTop: number;
        tokenBottom: number;
        tokenWidth: number;
        rowWidth: number;
      } | null>(
        `(() => {
          const row = document.querySelector(".cms-token-row");
          const token = row?.querySelector("[data-export-token]");
          const copy = row?.querySelector("[data-copy-token]");
          if (!row || !token || !copy) return null;
          const rowRect = row.getBoundingClientRect();
          const tokenRect = token.getBoundingClientRect();
          const copyRect = copy.getBoundingClientRect();
          return {
            copyVisible: copy.getClientRects().length > 0,
            copyTop: Math.round(copyRect.top * 100) / 100,
            tokenBottom: Math.round(tokenRect.bottom * 100) / 100,
            tokenWidth: Math.round(tokenRect.width * 100) / 100,
            rowWidth: Math.round(rowRect.width * 100) / 100,
          };
        })()`,
      );

    await until(
      () => layout(),
      (value) => value?.copyVisible === true,
    );

    // Phone: the token takes the row's width and Copy sits under it.
    await until(
      () => view.evaluate<number>("window.innerWidth"),
      (width) => width === 390,
    );
    const phone = await until(
      layout,
      (value) => value !== null && value.copyTop >= value.tokenBottom,
    );
    expect(phone?.copyTop ?? 0).toBeGreaterThanOrEqual(phone?.tokenBottom ?? 0);
    expect(
      Math.abs((phone?.rowWidth ?? 0) - (phone?.tokenWidth ?? 0)),
    ).toBeLessThanOrEqual(1);

    // Desktop: the same page load, resized. The row is one line again — Copy's
    // top is above the token's bottom. No navigation: a reload would lose the
    // one-time token.
    await view.resize(1280, 900);
    await until(
      () => view.evaluate<number>("window.innerWidth"),
      (width) => width === 1280,
    );
    const wide = await until(
      layout,
      (value) => value !== null && value.copyTop < value.tokenBottom,
    );
    expect(wide?.copyTop ?? 0).toBeLessThan(wide?.tokenBottom ?? 0);

    // The view is shared by every test in the file: put it back.
    await view.resize(1280, 900);
  });

  test("no page threw or hit a CSP violation across the run", () => {
    expect(pageErrors).toEqual([]);
  });
});
