/**
 * The test site: a minimal Bun server that renders the CMS's content the way a
 * real Billet site would. The e2e suite drives it, and the sandbox runs it as
 * Northwind Studio (`fixtures/`), the site the UX stories are written against.
 *
 * It is deliberately tiny and imports the plugin by path (the same source a
 * site installs from npm, before this repo publishes it). It serves the slots
 * (`home.hero` and `footer.cta` on `/`), the `header` menu on every page,
 * every published CMS page and redirect
 * through the plugin's catch-all, `/media/*` from a local directory when one is
 * configured, plus the two routes a real site mounts for CMS sign-in: its own
 * login (`/login`) and the plugin's `/cms/sign-in` handler. There is no CMS API
 * call anywhere: the site reads the shared `cms_` tables through the plugin's
 * helpers, exactly as the spec says, which is why it keeps working when the CMS
 * process is stopped.
 *
 * Preview rides on the same handlers: a valid `?cms_preview=` token makes
 * `getPage` read that page's newest draft, and `applyPreview` adds the banner
 * and the no-cache headers. Slots and menus always read as published.
 */
import {
  createDiskStorage,
  createStorageHandler,
} from "@alexpricedev/billet-storage";
import type { SQL } from "bun";
import { CMS_SIGN_IN_PATH } from "../packages/billet-cms/src/contract/index.ts";
import type {
  AnyVideoValue,
  RichTextDocument,
} from "../packages/billet-cms/src/fields/index.ts";
import type {
  CmsMediaReader,
  CmsPageBlock,
  CmsPagesReader,
  CmsVideosReader,
  ContentReader,
  MenuEntry,
} from "../packages/billet-cms/src/server/index.ts";
import {
  createCmsMedia,
  createCmsPageRoute,
  createCmsPages,
  createCmsVideos,
  createContentReader,
  renderCmsImage,
  renderCmsVideo,
  renderRichText,
} from "../packages/billet-cms/src/server/index.ts";
import { escapeHtml } from "../packages/billet-cms/src/server/rich-text.ts";
import { handleCmsSignIn } from "../packages/billet-cms/src/sign-in/index.ts";
import { cta, hero } from "./cms.config.ts";

export interface E2eSite {
  /** The request handler, mounted by the test on a real `Bun.serve`. */
  handler: (req: Request) => Promise<Response>;
  /** Drop the readers' caches so a just-published change is picked up at once. */
  invalidate: () => void;
}

export interface E2eSiteOptions {
  /**
   * The CMS origin the sign-in route hands the browser to. A real site reads
   * this from `CMS_URL`; the suite passes the subprocess's port.
   */
  cmsUrl?: string;
  /**
   * A directory to serve at `/media/*`: the local-disk media store the sandbox
   * gives the CMS in place of a bucket. Unset, `/media/*` is a 404.
   */
  mediaDir?: string;
}

/**
 * The site's own session cookie. Real sites look their sessions up in Billet's
 * `sessions` table; this stand-in keeps the signed-in user's id in the cookie
 * because the plugin only ever asks the site through `getUserId` — how the site
 * stores a session is its own business.
 */
export const SITE_SESSION_COOKIE = "site_session";

const notFound = (): Response =>
  new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });

const readCookie = (req: Request, name: string): string | null => {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
};

/** Keep the return path on this site, so the login can't be an open redirect. */
const safeNext = (value: string): string =>
  value.startsWith("/") && !value.startsWith("//") ? value : "/";

const html = (body: string, status = 200): Response =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });

const STYLE =
  "body{font:16px/1.5 system-ui,sans-serif;margin:0;color:#222}" +
  "header,main,footer{max-width:48rem;margin:0 auto;padding:1rem}" +
  "nav a{margin-right:1rem}img,video{max-width:100%;height:auto}" +
  "section{margin:2rem 0}h1{overflow-wrap:anywhere}";

/**
 * A menu's entries as nested lists: a heading has no href, so it is a `<span>`
 * over its children rather than a link that goes nowhere.
 */
const renderMenuEntries = (entries: readonly MenuEntry[]): string =>
  entries.length === 0
    ? ""
    : `<ul>${entries
        .map((entry) => {
          const label = escapeHtml(entry.label);
          const item =
            entry.href === null
              ? `<span>${label}</span>`
              : `<a href="${escapeHtml(entry.href)}"` +
                `${entry.newTab ? ' target="_blank" rel="noopener"' : ""}>` +
                `${label}</a>`;
          return `<li>${item}${renderMenuEntries(entry.children)}</li>`;
        })
        .join("")}</ul>`;

/** A site page's chrome. Plain on purpose: it exists to be edited. */
const layout = (
  title: string,
  body: string,
  footer = "",
  menu: readonly MenuEntry[] = [],
): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>` +
  `<header><nav><a href="/">Northwind Studio</a>` +
  `<a href="/about">About</a><a href="/work">Work</a>` +
  `<a href="${CMS_SIGN_IN_PATH}">Edit content</a></nav>` +
  `${menu.length > 0 ? `<nav data-menu="header">${renderMenuEntries(menu)}</nav>` : ""}` +
  `</header><main>${body}</main><footer>${footer}</footer></body></html>`;

export const createSite = (sql: SQL, options: E2eSiteOptions = {}): E2eSite => {
  const reader: ContentReader = createContentReader({ sql });
  const mediaReader: CmsMediaReader = createCmsMedia({ sql });
  const pagesReader: CmsPagesReader = createCmsPages({ sql });
  const videosReader: CmsVideosReader = createCmsVideos({ sql });

  /**
   * The site's own login: a form that signs a known site user in. A real site
   * runs its own password or magic-link flow here; the suite only needs enough
   * of it that a signed-out editor arrives at the sign-in route with a session.
   */
  const loginPage = (next: string): Response =>
    new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width,initial-scale=1">` +
        "<title>Site login</title></head><body>" +
        `<form method="post" action="/login">` +
        `<input type="hidden" name="next" value="${escapeHtml(next)}">` +
        `<label>Email <input type="email" name="email"></label> ` +
        `<button type="submit">Sign in</button>` +
        "</form></body></html>",
      {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      },
    );

  const logIn = async (req: Request): Promise<Response> => {
    const form = await req.formData();
    const email = String(form.get("email") ?? "");
    const next = safeNext(String(form.get("next") ?? "/"));

    const rows = (await sql`
      SELECT id FROM users WHERE email = ${email}
    `) as { id: string }[];
    const user = rows[0];
    if (!user) return new Response("Unknown email", { status: 401 });

    return new Response("", {
      status: 303,
      headers: {
        Location: next,
        "Set-Cookie": `${SITE_SESSION_COOKIE}=${user.id}; Path=/; HttpOnly; SameSite=Lax`,
      },
    });
  };

  /**
   * The site's half of CMS sign-in: resolve the site's own signed-in user and
   * hand it to the plugin, which checks `cms_identities` and mints the handoff
   * token. A signed-out visitor is sent to the site's own login and back.
   */
  const getUserId = async (req: Request): Promise<string | null> => {
    const id = readCookie(req, SITE_SESSION_COOKIE);
    if (!id) return null;
    // Confirm the account still exists, the way a real session lookup would, so
    // a stale cookie from a deleted user is signed out rather than carried on.
    // A cookie that isn't a UUID can't match a row (and would fail the cast).
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const rows = (await sql`
      SELECT id FROM users WHERE id = ${id}
    `) as { id: string }[];
    return rows[0]?.id ?? null;
  };

  /** An image field's value as `<picture>` markup, or "" when it can't render. */
  const renderImage = async (value: unknown): Promise<string> => {
    const photo = value as { mediaId?: string; alt?: string } | undefined;
    if (!photo?.mediaId) return "";
    const media = await mediaReader.getMedia(photo.mediaId);
    if (!media) return "";
    return renderCmsImage(media, photo.alt ? { alt: photo.alt } : {});
  };

  /**
   * A video field's value: an embed for YouTube and Vimeo, and for an upload a
   * player, or "" once the video has been deleted.
   */
  const renderVideo = async (value: unknown): Promise<string> => {
    const clip = value as AnyVideoValue | undefined;
    if (!clip) return "";
    if (clip.provider !== "upload") return renderCmsVideo(clip);
    const uploads = await videosReader.resolveVideos([clip.id]);
    return renderCmsVideo(clip, uploads.get(clip.id));
  };

  /** A stored link as an anchor, or "" when its page is gone. */
  const renderLink = async (
    value: unknown,
    fallback: string,
  ): Promise<string> => {
    const link = value as
      | { type: "page" | "url"; label?: string; url?: string; pageId?: string }
      | undefined;
    if (!link) return "";
    const href = await pagesReader.resolveLink(
      link as Parameters<CmsPagesReader["resolveLink"]>[0],
    );
    if (!href) return "";
    return `<a href="${escapeHtml(href)}">${escapeHtml(link.label || fallback)}</a>`;
  };

  /** One block of a page, or of a slot (`type` names the block either way). */
  const renderBlock = async (block: CmsPageBlock): Promise<string> => {
    switch (block.type) {
      case "hero":
        return (
          `<section data-block="hero"><h1 data-heading>` +
          `${escapeHtml(String(block.heading ?? ""))}</h1>` +
          `${await renderImage(block.photo)}</section>`
        );
      case "text":
        return `<section data-block="text">${renderRichText(block.body as RichTextDocument)}</section>`;
      case "gallery": {
        const images = Array.isArray(block.images) ? block.images : [];
        const rendered = await Promise.all(images.map(renderImage));
        return `<section data-block="gallery">${rendered.join("")}</section>`;
      }
      case "quote":
        return (
          `<section data-block="quote"><blockquote>` +
          `${escapeHtml(String(block.text ?? ""))}` +
          `<footer>${escapeHtml(String(block.attribution ?? ""))}</footer>` +
          `</blockquote>${await renderLink(block.link, "Read more")}</section>`
        );
      case "cta":
        return (
          `<section data-block="cta"><h2>` +
          `${escapeHtml(String(block.heading ?? ""))}</h2>` +
          `${await renderLink(block.link, "Get in touch")}</section>`
        );
      case "feature": {
        // Every placement the field vocabulary offers, rendered through the
        // plugin's helper: the site never builds an embed `src` itself, so the
        // privacy-friendly origins and the title are the plugin's to get right.
        const heading = String(block.heading ?? "");
        const clips = Array.isArray(block.clips) ? block.clips : [];
        const media = (block.media ?? {}) as {
          heading?: unknown;
          clip?: unknown;
        };
        return (
          `<section data-block="feature"><h2>` +
          `${escapeHtml(heading)}</h2>` +
          `${await renderVideo(block.clip)}` +
          `${await renderVideo(block.trailer)}` +
          `<ul class="cms-video-clips">` +
          `${(await Promise.all(clips.map(renderVideo)))
            .map((clip) => `<li>${clip}</li>`)
            .join("")}</ul>` +
          `<h3>${escapeHtml(String(media.heading ?? ""))}</h3>` +
          `${await renderVideo(media.clip)}</section>`
        );
      }
      case "steps": {
        const items = Array.isArray(block.items) ? block.items : [];
        // Each item's title and its own body share one `<li>`: the pairing is
        // the whole point of the block, and two lists would read as if any
        // title could belong to any body.
        const rendered = items.map((item) => {
          const step = (item ?? {}) as { title?: unknown; body?: unknown };
          return (
            `<li><h3>${escapeHtml(String(step.title ?? ""))}</h3>` +
            `<p>${escapeHtml(String(step.body ?? ""))}</p></li>`
          );
        });
        return (
          `<section data-block="steps"><h2>` +
          `${escapeHtml(String(block.heading ?? ""))}</h2>` +
          `<ol>${rendered.join("")}</ol></section>`
        );
      }
      default:
        // A block type this site has no renderer for. In production that is a
        // blank space on purpose: a deploy can publish a type before the site
        // ships its renderer, and a visitor has no use for "this block is
        // missing" — while a page that 500s is worse than one that skips it.
        // Anywhere else it is a labelled hole in the page, so the gap shows up
        // in the sandbox and the e2e suite rather than in front of a reader.
        if (process.env.NODE_ENV === "production") return "";
        return (
          `<section data-block="${escapeHtml(block.type)}" data-unrendered>` +
          `<p>No renderer for the "${escapeHtml(block.type)}" block.</p></section>`
        );
    }
  };

  /** The footer slot, on every page. */
  const renderFooter = async (): Promise<string> => {
    const content = await reader.getSlot("footer.cta", { block: cta });
    return content ? await renderBlock({ type: "cta", ...content }) : "";
  };

  /** Render the home slot. */
  const renderHome = async (): Promise<string> => {
    const content = await reader.getSlot("home.hero", { block: hero });
    if (!content) return "<h1 data-heading>No content</h1>";
    return await renderBlock({ type: "hero", ...content });
  };

  const pageRoute = createCmsPageRoute({
    sql,
    reader: pagesReader,
    render: async (page) => {
      const blocks = await Promise.all(page.blocks.map(renderBlock));
      return html(
        layout(
          page.title,
          `<h1 data-page-title>${escapeHtml(page.title)}</h1>${blocks.join("")}`,
          await renderFooter(),
          await reader.getMenu("header"),
        ),
      );
    },
  });

  // The package's handler: traversal refused, the type from its allowlist.
  // Media keys carry a UUID per upload and are never rewritten, so immutable
  // is safe here, as it is on the real bucket.
  const serveMedia = options.mediaDir
    ? createStorageHandler(createDiskStorage({ dir: options.mediaDir }), {
        prefix: "/media/",
        cacheControl: "public, max-age=31536000, immutable",
      })
    : null;

  const handler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);

    if (url.pathname === "/login") {
      if (req.method === "GET" || req.method === "HEAD") {
        return loginPage(safeNext(url.searchParams.get("next") ?? "/"));
      }
      if (req.method === "POST") return logIn(req);
      return notFound();
    }

    if (url.pathname === CMS_SIGN_IN_PATH) {
      if (req.method !== "GET" && req.method !== "HEAD") return notFound();
      return handleCmsSignIn(req, {
        sql,
        cmsUrl: options.cmsUrl,
        getUserId,
      });
    }

    if (req.method !== "GET" && req.method !== "HEAD") return notFound();

    if (url.pathname.startsWith("/media/")) {
      return (await serveMedia?.(req)) ?? notFound();
    }

    if (url.pathname === "/") {
      const body = await renderHome();
      const footer = await renderFooter();
      return html(
        layout(
          "Northwind Studio",
          body,
          footer,
          await reader.getMenu("header"),
        ),
      );
    }

    // Redirects, then published pages (and previewed drafts).
    const routed = await pageRoute(req);
    if (routed) return routed;
    return notFound();
  };

  return {
    handler,
    // A hard reset of every reader, not just the slot one: a just-published
    // image change (or any content the media reader caches) has to be dropped
    // too, or the site would keep serving the media it last read until
    // `content_version` happens to move.
    invalidate: () => {
      reader.invalidate();
      mediaReader.invalidate();
      pagesReader.invalidate();
      videosReader.invalidate();
    },
  };
};
