# @alexpricedev/billet-cms

The block plugin a [Billet](https://github.com/alexpricedev/Billet) site installs, and the contract the site and the
`billet-cms` service share. A site declares its blocks, slots, menus, page types,
sections and collections with the field vocabulary and publishes them on deploy; the CMS service
reads those rows and never imports site code.

```ts
import { block, group, list, slot, text } from "@alexpricedev/billet-cms/fields";

export const hero = block(
  "hero",
  { label: "Hero" },
  {
    heading: text({ max: 80 }),
    // A repeated pair: `list()` repeats one field, `group()` holds several.
    steps: list(group({ title: text({ max: 60 }), body: text({ max: 200 })})),
  },
);

export const homeHero = slot("home.hero", hero);
```

`block()` takes the block's name, an options object, its fields, and an optional
render function. The one option is `label`, the human name the CMS shows — a
block's legend and its Add block menu read "Full-width image", never
`fullImage` — and it is required: a missing or blank label throws where the block
is declared. The label is published to the CMS with the rest of the definition,
so changing it takes a deploy.

The render function is optional, for a site that keeps its markup next to the
declaration. Nothing in this package calls it — the CMS builds its form from the
published metadata — so a site that renders in templates should leave it out.

## Sections

Sections are the headings the CMS's Pages list groups pages under. Declare them
in `cms.config.ts` beside the page types, and publish them with the rest of the
definitions:

```ts
import { section } from "@alexpricedev/billet-cms/fields";

export const sections = [
  section("case-studies", { label: "Case studies", paths: ["/case-study-*"] }),
  section("journal", { label: "Journal", paths: ["/journal", "/journal/**"] }),
];
```

`paths` is required and non-empty. A pattern is a site path: `*` matches within
one segment (`/case-study-*` matches `/case-study-one` but not
`/case-study/one`), `**` matches any number of segments (`/journal/**` matches
`/journal/2026/tides`), and everything else is literal. A page joins the first
section, in declaration order, whose pattern matches its URL. Pages matching no
section are grouped under their page type's label, so a site that declares no
sections groups the whole list by page type. `label` is optional and falls back
to the humanised name.

A section with no matching pages is not shown. Removing a section from the
config, or removing a page's last matching section, leaves it to its page type on
the next publish.

## Field kinds

`text`, `richText`, `image`, `video`, `link`, `list` and `group`, and six for
structured data:

- `date()` stores `"2026-03-12"`; `date({ time: true })` stores wall-clock
  `"2026-03-12T18:30"`, with no time zone. `formatCmsDate(date, { time, timeZone })`
  builds the same text, for comparing.
- `number({ min?, max?, integer? })`.
- `boolean()`.
- `select({ options, many?, min?, max? })`: one option's value, or an array of
  them with `many`. An option is a slug (`"talk"`, labelled "Talk") or
  `{ value, label }`.
- `ref(collection, { many?, min?, max? })`: a record's id, or an array of ids in
  the order the editor set.
- `tag({ many?, min?, max? })`: a tag's id, or an array of them. Tags are one
  set editors keep on the CMS's **Tags** screen, shared by every collection, so
  a new one needs no deploy. See [Tags](#tags).

Every field takes `label`, `help` and `required` (default `true`).

## Collections

A collection is a list of records many pages share: FAQs, people, events,
directory listings. Declare it beside the page types and export it from
`cms.config.ts` as `collections`:

```ts
import { collection, date, ref, richText, text } from "@alexpricedev/billet-cms/fields";

export const faqs = collection("faqs", {
  label: "FAQs",
  fields: {
    question: text({ max: 200 }),
    answer: richText(),
    category: ref("faq-categories"),
  },
});

export const events = collection("events", {
  order: { field: "start" },
  fields: { title: text({ max: 120 }), start: date({ time: true }) },
});
```

`title` names the field the CMS lists records by (the first text field by
default). `order` is `"manual"` (editors move records up and down; the default)
or `{ field, direction? }` on a text, number, date, boolean or single select.

A collection is data, not a view: it names no page and has no preview. The same
records may be rendered by many pages in many ways, so no one page is the place
to check a record on. Check one in context through the page or slot that shows
it, whose preview reads records as published.

Each record has a stable id and is drafted and published on its own.
A block or page picks records with `ref()`; the CMS refuses a save naming a
record that doesn't exist, and a publish naming a collection the site doesn't
declare.

```ts
import { formatCmsDate } from "@alexpricedev/billet-cms/fields";
import { getRecords, listRecords } from "@alexpricedev/billet-cms/server";

// The records a block picked, in its order. Deleted or unpublished ones drop out.
const questions = await getRecords(sql, faqs, content.questions);

// A filtered, ordered, paged query, and the total it was paged from.
const { records, total } = await listRecords(sql, events, {
  where: { start: { gte: formatCmsDate(new Date(), { time: true, timeZone: "Europe/London" }) } },
  limit: 1,
});
```

`where` names the collection's fields. A bare value is equality, or membership on
a `many` select, ref or tag (`{ regions: "wales" }`). `{ in: [...] }` matches any of
several values, and `gt`, `gte`, `lt` and `lte` compare a number, date or text
field. Every condition must hold. A field the collection doesn't declare, or an
operator its kind can't answer, throws: that is a bug in the site, not an empty
list. `orderBy` takes `{ field, direction? }` or a list of them, and defaults to
the collection's own order. Passing the definition rather than its name types
the result and parses each record against it.

Reads are cached against `cms_meta.content_version` like every other reader, and
read published records only, in a preview as much as outside one.

### Tags

Give a collection a `tag({ many: true })` field and editors can tick tags on
each record. The tags themselves live in the CMS (**Tags**, in the nav): editors
add, rename and delete them, and every collection with a tag field offers the
same set.

```ts
import { collection, richText, tag, text } from "@alexpricedev/billet-cms/fields";

export const faqs = collection("faqs", {
  fields: {
    question: text({ max: 200 }),
    answer: richText(),
    tags: tag({ many: true, required: false }),
  },
});
```

Filter by a tag's slug. The records come back in the collection's own order:

```ts
const { records } = await listRecords(sql, faqs, { where: { tags: "planning" } });
const either = await listRecords(sql, faqs, {
  where: { tags: { in: ["planning", "costs"] } },
});
```

For "show everything tagged…" on a page, give the block a single `tag()` field.
It stores the tag's id, which `where` takes as readily as a slug:

```ts
const topicList = block("topic-list", { label: "Records by tag" }, {
  heading: text({ max: 80 }),
  topic: tag(),
});
// In its render: listRecords(sql, faqs, { where: { tags: content.topic } })
```

Content stores tag ids, so renaming a tag's label touches nothing. Renaming its
slug changes which tag a slug filter finds, and deleting a tag makes every
filter on it match nothing; both reach the site within about a second, because
tags have no draft. A tag field can be filtered with a value or `in`, not
compared or ordered by. The CMS refuses a save naming a tag that doesn't exist,
and the MCP server has `list_tags`, `save_tag` and `delete_tag`.

### Page fields and `listPages`

A page type can declare fields of its own, outside its blocks:

```ts
export const article = pageType("article", {
  allowedBlocks: [prose],
  fields: { kind: select({ options: ["news", "guide"] }), published: date() },
});
```

They are drafted, previewed and published with the page's blocks, and the
editor fills them in. `CmsPage.fields` holds them, and `listPages` queries a page
type's published pages by them, with the same `where` and `orderBy`:

```ts
const { pages, total } = await listPages(sql, {
  type: "article",
  where: { kind: "news" },
  orderBy: { field: "published", direction: "desc" },
  limit: 12,
  offset: 0,
});
```

### Nested pages

Pages nest by URL: a page sits under its nearest ancestor that is a page, so
`/blog/launch` is under `/blog`. A page type sets the rules for the pages under
its pages:

```ts
export const post = pageType("post", { allowedBlocks: [prose] });
export const blog = pageType("blog", {
  allowedBlocks: [hero],
  children: { allowed: [post], order: "newest" },
});
```

`allowed` (definitions or names) is the page types that may go under it; left
out, any may. `order` is `manual` (the default: the order editors set with Move
up and Move down), `title`, `newest` or `oldest`. The CMS lists the tree in that
order, and `listPages` returns a page's children in it:

```ts
const { pages } = await listPages(sql, { type: "post", under: "/blog" });
```

## Reading published content on the site

`@alexpricedev/billet-cms/server` holds the server-side read helpers and the
rich text renderer. They take the site's own database pool (the same one its
Billet tables use) and never reach a browser bundle.

```ts
import { getSlot } from "@alexpricedev/billet-cms/server";
import { hero } from "./blocks/hero";

const content = await getSlot(sql, "home.hero", { block: hero });
```

`getSlot(sql, name)` validates the stored revision against the JSON Schema the
site published and returns it, or `null` when the slot is unpublished, its block
was removed, or the row no longer validates. Nothing throws on a page: a bad row
is logged and skipped so the rest of the page still renders. Reads are cached in
memory and re-checked against `cms_meta.content_version` at most once a second,
so a publish shows within seconds; if the version check itself fails, the last
good content keeps being served and the failure is reported.

Pass `{ block }` to check the content against the block's own Zod schema as
well. The content type is inferred from the definition, so a render function is
handed exactly what its fields declare, and content the schema rejects is
logged and returned as `null`.

### Where skips are logged

Skips go to the console by default, throttled so each distinct message is
reported at most once a minute. The throttle is the difference between a useful
log and an unreadable one: a skip is per subject per read, so a site whose CMS
is not set up yet — the state it is in between deploying the plugin and
deploying the CMS — reports one line per slot on *every* request. What that
buries is the line that matters later, a single slot whose stored content
stopped validating.

Pass `onSkip` to send them somewhere else. Build a reader to do it, and wrap
your own sink in `throttleSkips` to keep the behaviour:

```ts
import {
  createContentReader,
  throttleSkips,
} from "@alexpricedev/billet-cms/server";

const reader = createContentReader({
  sql,
  onSkip: throttleSkips((message) => log.warn("cms", message)),
});

const content = await reader.getSlot("home.hero", { block: hero });
```

A reader's `getSlot` takes and returns exactly what the top-level one does,
including inferring the content type from `{ block }`, so reaching for your own
logger costs nothing else.

## Menus

A menu is a named tree of links editors build: the header, the footer, a
sidebar of related pages. Declare it with `menu()` and export it from
`cms.config.ts` as `menus`:

```ts
import { menu } from "@alexpricedev/billet-cms/fields";

export const header = menu("header", { label: "Top menu", depth: 2, max: 8 });
export const footer = menu("footer", { depth: 1 });

export const menus = [header, footer];
```

`depth` is how many levels the tree may have, from 1 to 3 (2 by default), and
`max` caps the items across every level (no cap by default); a value outside
those throws where the menu is declared. `label` and `help` are what the editor
sees. The CMS checks a save against `depth` and `max`, so lowering either on a
deploy leaves the published menu on the site as it is until an editor next
saves it.

`descriptions: true` gives every item a **Description** box: a line of up to
200 characters that goes with the item's words, as a header dropdown shows
under each link. It is off by default, so a menu that draws none never offers
the box, and the CMS refuses a description on a menu without it. Turning it off
again leaves the published menu as it is until an editor next saves it. A menu the config stops declaring keeps its content, reads as empty
and can't be edited until it is declared again.

An item is one of four kinds:

- **A page link**, stored as the page's id. Its words default to the page's
  current title, so renaming a page renames the link; an editor can give it
  words of its own.
- **A file link**, stored as the file's id (see [Files](#files)). Its words
  default to the file's name, and its href is the file's current URL.
- **A URL link**, which needs its words.
- **A label-only item**: a heading with no link, holding children — a
  dropdown's trigger, a footer column's title.

Any link may open in a new tab. Editors build the tree on the CMS's
**Menus** screen and draft, publish and restore it like a slot.

Read it with `getMenu(sql, name)`, or `reader.getMenu(name)` on a reader built
with `createContentReader`. It returns `MenuEntry[]`, ready to draw:

```ts
import { getMenu, type MenuEntry } from "@alexpricedev/billet-cms/server";

// A heading has no href, so it is a <span> over its children. `escapeHtml` is
// the site's own.
const renderItems = (entries: MenuEntry[]): string =>
  entries.length === 0
    ? ""
    : `<ul>${entries
        .map((entry) => {
          const label = escapeHtml(entry.label);
          const item = entry.href === null
            ? `<span>${label}</span>`
            : `<a href="${escapeHtml(entry.href)}"${entry.newTab ? ' target="_blank" rel="noopener"' : ""}>${label}</a>`;
          return `<li>${item}${renderItems(entry.children)}</li>`;
        })
        .join("")}</ul>`;

const nav = `<nav>${renderItems(await getMenu(sql, "header"))}</nav>`;
```

Each entry is `{ href, label, description, newTab, children }`, with `href`
`null` for a heading and `description` `null` for an item without one. What no longer resolves drops rather than failing the page: a link to
a page that is unpublished or deleted goes, with its children; a heading left
with nothing under it is skipped; and an unknown, removed or never-published
menu is `[]`, so a template maps over the result without a guard. A row that no
longer validates is logged like a slot's and reads as `[]`.

Reads are cached against `cms_meta.content_version` like `getSlot`, and a
page's URL or title change bumps that version, so a cached menu never outlives
the address it resolved. A menu has no preview: it shows on every page, so no
one page is the place for its draft, and `getMenu` always reads the published
revision.

## Preview

Preview is a token row, not an API. The CMS mints a short-lived token for one
page and opens it with `?cms_preview=…`; the plugin checks the row and renders
that page's newest draft. Three calls make up the site half, in order:

```ts
import {
  applyPreview,
  getPage,
  getPreviewAccess,
} from "@alexpricedev/billet-cms/server";

const preview = await getPreviewAccess(sql, req); // null without a valid token
const page = await getPage(sql, "/about", { preview });
const response = await applyPreview(render(page), preview);
```

`getPreviewAccess` reads `?cms_preview=` and returns
`{ subjectType, subjectId, draftSavedAt }` for a live token, or `null` for a
missing, unknown, expired or unreadable one — so a caller never branches on an
error. Pass that access to `getPage` as `{ preview }`: when the token's subject
is that page the newest draft is read, uncached, with the title, SEO
description, social image and page type it was saved with; `null`
is the published read, so it can be forwarded without a check. `applyPreview`
sets `Cache-Control: no-store` and `X-Robots-Tag: noindex`, and injects the
Preview banner into an HTML response — the headers alone for anything else, and
the response untouched when the access is `null`.

Forward the same `{ preview }` to `resolveLink`. A `link()` to a page is stored
as an id, and outside a preview only *published* pages resolve — a link to a
draft returns `null`, so the site renders no button and the editor sees a
preview with its buttons missing. With valid preview access a link to an
unpublished page resolves to that page's URL, including a link to the page being
previewed. Any valid access resolves every draft,
so a cross-link between two drafts has an href; following it still needs the
target's own token or it 404s, which is more honest than a missing button. A
published target keeps resolving from the published route cache; a draft costs
one direct read, memoised per access so a page linking it repeatedly reads it
once, and no draft URL ever enters that cache.

The banner names when the draft was saved (`draftSavedAt`, read in the same
query as the token). That line is doing a job: an editor who types, hits Preview
without saving and sees their old words has nothing on the page to tell them
why, and a time they can compare against the save they remember making turns a
mystery into an explanation. A site that forwards or fakes an access without it
gets the undated banner.

Only pages preview. A slot belongs to no page (the site may show it anywhere,
or outside a page altogether, in an email or an error message), so there is no
one place to show its draft, and `getSlot` always reads the published
revision. Menus and records are the same.

The catch-all (`createCmsPageRoute`) hands its `render` function
`{ preview, req }`. Forward the access to `resolveLink`, or the previewed
page's draft links stay `null`.

## Images

An `image()` field stores only a `mediaId`. Read the upload row and render it:

```ts
import { getMedia, renderCmsImage } from "@alexpricedev/billet-cms/server";

const media = await getMedia(sql, content.photo.mediaId);
const html = media
  ? renderCmsImage(media, { alt: content.photo.alt })
  : "";
```

`renderCmsImage` (the plugin's `<CmsImage>`) emits a `<picture>` with a WebP
`<source>`, the original format as the fallback, a full `srcset` at the widths
the CMS generated, `width`/`height` so the browser reserves the right space, and
`object-fit: cover` with `object-position` from the editor's focal point. Pass
`{ alt }` with a use's own override (the image field's `alt`), or omit it to use
the media item's own; pass `{ sizes }` to match your layout (it defaults to
`100vw`). A row that is missing or has no renditions reads as `null`, and
`renderCmsImage` returns `""`, so a page never shows a broken image.

Reads are cached against `cms_meta.content_version` exactly like `getSlot`, so a
focal-point or alt change shows within about a second.

> **CSP:** images are served from your bucket, not this app, so the site's
> `img-src` must allow the bucket's host (the origin in `MEDIA_PUBLIC_BASE_URL`).
> Without it the browser blocks every CMS image — the markup is correct and the
> network tab is the only place it shows.

> **Caching:** set `Cache-Control: public, max-age=31536000, immutable` on
> `media/*` as a bucket or CDN rule. Object keys carry a UUID per upload and are
> never rewritten, so a browser (or CDN) can keep an image indefinitely without
> a revalidation or a stale file. The CMS can't set the header itself — Bun's S3
> client has no per-object cache-control option — so it belongs in the bucket's
> configuration.
>
> **Deleting an image doesn't purge a CDN.** The CMS removes the object from the
> bucket, but a CDN edge that already holds it can keep serving its copy until
> that edge's own TTL expires. If a deletion has to take effect immediately
> (a mistaken upload of something private), purge the `media/<id>/…` paths in the
> CDN by hand as well as deleting the row.

## Videos

`video()` takes a YouTube or Vimeo link. With `upload: true` an editor can also
upload an MP4, or choose one uploaded before:

```ts
video({ label: "Video", upload: true });
```

It is off by default: turn it on once the site can play an upload. The stored
value is then `AnyVideoValue`, one of:

```ts
{ provider: "youtube" | "vimeo", id: "…", title: "…" }
{ provider: "upload", id: "<uuid>", title: "…" }
```

An upload stores the id, never a URL, so replacing the file changes no content.
Resolve ids in one read, then render:

```ts
import { renderCmsVideo, resolveCmsVideos } from "@alexpricedev/billet-cms/server";

const uploads = await resolveCmsVideos(
  sql,
  video.provider === "upload" ? [video.id] : [],
);
const html = renderCmsVideo(video, uploads.get(video.id));
```

`renderCmsVideo` returns a `<video controls playsinline preload="metadata">` for
an upload, with a captions track when it has one, and `""` when the video has
been deleted. To build your own player, each entry in the map has `url`,
`contentType`, `width`, `height`, `durationSeconds` and, with captions,
`captions: { url, language, label }`. `videoEmbedUrl` returns `""` for an upload,
since there is no iframe address. Reads are cached against
`cms_meta.content_version` like everything else.

Editors manage uploads on the CMS's **Videos** screen, which appears once a
published field has `upload: true`. A video is an H.264 MP4 with AAC or no audio,
up to 100 MB. Nothing is transcoded.

> **CSP:** the site's `media-src` must allow the host that serves the videos (the
> origin in `MEDIA_PUBLIC_BASE_URL`), or the browser blocks them.
>
> **Captions from another origin:** a browser reads a captions file across origins
> only if the bucket allows the site's origin with CORS and the player has a
> `crossorigin` attribute: pass `{ crossOrigin: true }` as
> `renderCmsVideo`'s third argument. Do that only once CORS is set, because it
> applies to the video too. Media served from the site's own address needs
> neither.
>
> **Byte ranges:** Safari plays a video only from a server that answers `Range`
> requests, and every browser needs them to skip through one. Buckets do. A site
> that serves its own media with `createStorageHandler` needs
> `@alexpricedev/billet-storage` 0.2.0 or later.

## Files

Editors upload PDFs to the CMS's **Files** screen (or with the MCP
`upload_file` tool) and link to them from a `link()` field
(`{ type: "file", fileId }`), from rich text (a link mark with `attrs.fileId`
in place of `href`) and from a menu item. Content stores the id, never the URL:
a replace gives the file new bytes under a new key
(`files/<id>/<version>/<name>.pdf`), so a stored URL would break, and the id is
what every link follows.

The readers resolve it for you. `resolveLink(link)` answers a file link with the
file's current URL; `getSlot`, `getPage`, `renderPage` and the record reads
return rich text whose file links already carry `attrs.href`, ready for
`renderRichText`; `getMenu` gives a file item the file's URL and, without a
label of its own, its name. A link to a deleted file reads as no link: `null`
from `resolveLink`, plain words in rich text, a menu item left out.

To read a file directly:

```ts
import { getFile, getFileByName, listFiles, type CmsFile } from "@alexpricedev/billet-cms/server";

const file = await getFileByName(sql, "price-list.pdf");
// { id, name, filename, url, contentType, size, updatedAt } | null
await getFile(sql, id);
await listFiles(sql); // every file, by display name
```

`getFileByName` matches the name the current bytes were uploaded as, case
ignored, and the most recently changed file wins a tie, which lets a site map
an old `/docs/price-list.pdf` address onto the library. Reads are one query for
the whole library, cached against `cms_meta.content_version` like everything
else, so a replace is on the site within about a second. `createCmsFiles` builds
a reader with its own clock and poll, and `resolveFileLinks(content, lookup)`
resolves the file links in content a site reads some other way.

> **Caching:** set the same immutable `Cache-Control` rule on `files/*` as on
> `media/*`. A key is never rewritten: a replace writes a new version's key and
> deletes the old object.

## Installing in a site

The full walkthrough — the site's files, the code for each step, the
environment and the deploy order — is
[`runbooks/INSTALLING-IN-A-SITE.md`](https://github.com/alexpricedev/billet-cms/blob/main/runbooks/INSTALLING-IN-A-SITE.md).
This section is the reference for the pieces it mounts.

```bash
bun add @alexpricedev/billet-cms zod
```

`zod@^4` is a peer. Bun installs it on its own, but naming it keeps the version
the site runs in `package.json` — and a package manager that does not
auto-install peers leaves it out, and the server will not boot without it.

1. **Declare the site's blocks, slots, menus, page types and sections** in a
   `cms.config.ts`. Export the arrays by name (or from a default export):

   ```ts
   import {
     block,
     image,
     menu,
     pageType,
     section,
     slot,
     text,
   } from "@alexpricedev/billet-cms/fields";

   export const hero = block(
     "hero",
     { label: "Hero" },
     { heading: text({ max: 80, label: "Heading" }), photo: image() },
     (content) => `<h1>${content.heading}</h1>`,
   );
   export const homeHero = slot("home.hero", hero, { label: "Home hero" });
   export const header = menu("header", { label: "Top menu" });
   export const landing = pageType("landing", {
     allowedBlocks: [hero],
     limits: { hero: { max: 1 } },
   });
   export const caseStudies = section("case-studies", {
     label: "Case studies",
     paths: ["/case-study-*"],
   });

   export const blocks = [hero];
   export const slots = [homeHero];
   export const menus = [header];
   export const pageTypes = [landing];
   export const sections = [caseStudies];
   ```

2. **Publish on deploy**, after the CMS is up (see the deploy order below):

   ```bash
   bunx billet-cms-publish            # reads ./cms.config.ts, uses DATABASE_URL
   ```

   It needs the same `DATABASE_URL` as the site's own Billet app, because the
   CMS shares that database. A missing or mismatched contract version stops with
   a message telling you which side to upgrade.

3. **Read content in templates** with `getSlot` and `getMenu` (above), and mount the catch-all
   in the site's fallback — after every one of the site's own routes, just before
   its 404 — so CMS pages are served and 301s are honoured:

   ```ts
   import { createCmsPageRoute } from "@alexpricedev/billet-cms/server";

   const cmsPage = createCmsPageRoute({
     sql,
     render: (page, { preview, req }) =>
       new Response(renderCmsPage(page, preview)),
   });

   // In your fallback, before render404():
   const cmsPageResponse = await cmsPage(req);
   if (cmsPageResponse) return cmsPageResponse;
   ```

   Forward `preview` from the render context to `resolveLink`, so the previewed
   page's links to drafts resolve. Its slots and menus read as published.

4. **Merge the CMS pages into the site's sitemap** with `listSitemapEntries(sql)`,
   and set canonical URLs and social tags from `pageSeo`/`renderSeoTags`. Follow
   Billet's SEO runbook. `pageSeo` is async and takes the media reader as
   `media`, because a page's social image is an upload id, not a URL:

   ```ts
   import { getCmsMediaReader, pageSeo } from "@alexpricedev/billet-cms/server";

   const seo = await pageSeo(page, {
     siteUrl: siteUrl(),
     fallbackDescription: SITE_DESCRIPTION,
     media: getCmsMediaReader(sql),
   });
   ```

   It puts the smallest rendition at least 1200px wide (or the largest there
   is) into `og:image` and `twitter:image`. Without `media`, or for a deleted
   upload, the image tags are left out and everything else is unchanged.

5. **Mount CMS sign-in** at the path the contract fixes:

   ```ts
   import { handleCmsSignIn } from "@alexpricedev/billet-cms/sign-in";

   "/cms/sign-in": (req) =>
     handleCmsSignIn(req, {
       sql,
       getUserId: (request) => currentUserId(request),
       cmsUrl: process.env.CMS_URL,
     }),
   ```

   A signed-in user who isn't an editor gets a small 403 page that says who to
   ask and links back to the site. Pass `renderRefusal: ({ req, homeUrl }) =>
   Response` to render your own (the status is forced to 403).

   And render an **Edit content** link for a signed-in admin with
   `createEditContentLink(sql, { userId })`; it returns `null` when `CMS_URL` is
   unset, so the link simply hides.

### Environment

| Variable | Where | What |
|---|---|---|
| `CMS_URL` | site | The CMS origin, e.g. `https://cms.example.com`. The Edit content link and sign-in are hidden/disabled without it. |
| `DATABASE_URL` | site | The shared Postgres. The same value the CMS is given. |
| `CMS_EXPORT_TOKEN` | site (local/preview only) | The export token `cms:pull` presents to `GET /export`. An admin creates it in the CMS under **Export**. Never set it in production. |

### Deploy order and the CSP

- **Deploy the CMS first, then the site.** The CMS creates the `cms_` tables at
  boot; the site's publish step checks `cms_meta.contract_version` and stops
  until the CMS has set it up.
- **The site's CSP `img-src` must allow the media bucket's host** (the origin in
  `MEDIA_PUBLIC_BASE_URL`, which the CMS sets). Without it the browser blocks
  every `<CmsImage>`. If any `video()` field takes uploads, `media-src` must allow
  the same host.
- On Railway, the CMS is its own service from this repo, connected to the site's
  Postgres. See the root `README.md`.

## Export and pull

Pull production content into a local or preview environment without database
credentials:

```bash
CMS_EXPORT_TOKEN=… bunx billet-cms-pull --from https://cms.example.com
# or, with the script below: CMS_EXPORT_TOKEN=… bun run cms:pull --from https://cms.example.com
```

Prefer the `CMS_EXPORT_TOKEN` environment variable over `--token` so the token
doesn't land in your shell history or a process listing.

Add the convenience script to the site's `package.json`:

```json
"cms:pull": "billet-cms-pull"
```

The token comes from `CMS_EXPORT_TOKEN` (preferred) or `--token`; an admin
creates it in the CMS under **Export**. The command fetches `GET /export` and **replaces** local
`cms_` content (pages, slots, menus, collection records, tags, published revisions,
redirects, media rows, files) with what came back. It is one-way and the export never contains drafts, definitions,
users, sessions or tokens — but because it replaces local content wholesale, it
**discards local drafts** too: anything unpublished in the local CMS is gone
after a pull. Images and files keep pointing at the production bucket, and it **refuses to
run under `NODE_ENV=production`**.


