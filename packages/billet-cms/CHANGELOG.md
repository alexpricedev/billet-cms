# Changelog

## 0.33.0

**Video uploads are switched on per CMS.**

- **Off by default.** A CMS takes uploaded videos only with
  `VIDEO_UPLOADS_ENABLED=true`. Without it there's no Videos screen, no upload
  control and no video tools for AI apps, whatever the site's fields say. YouTube
  and Vimeo links work as before.
- **Nothing is deleted.** With uploads off, videos already on the site keep
  playing, and one stays on its page through other edits until a link replaces it.
- **Spacing.** The id on a video, file or image's page has room above it.

**If editors already upload videos, set `VIDEO_UPLOADS_ENABLED=true` on the CMS
before deploying this version**, or they lose the upload controls until you do. Any
value other than `true` or `false` stops the CMS at boot.

Deploy the CMS to get it. The plugin itself hasn't changed, so sites don't need to
update it. No migration, and no change to the contract version.

## 0.32.0

**Editors can upload a video file to a video field.**

- **Opt in per field.** `video({ upload: true })` takes an uploaded MP4 as well as
  a YouTube or Vimeo link. It's off by default, and a field without it looks and
  works as before. Existing values don't change.
- **In the form.** An editor uploads a video or chooses one from the library, sees
  the upload's progress, and plays it before saving. Changing between an upload
  and a link keeps the title. Captions are optional, as a WebVTT (`.vtt`) file.
- **What's accepted.** H.264 MP4 with AAC or no audio, up to 100 MB, checked from
  the file itself. Anything else is refused with a message that says what to do.
  Nothing is transcoded.
- **Videos.** A new screen to rename, replace, caption and delete videos, showing
  where each one is used. It appears once a published field has `upload: true`.
- **On the site.** `resolveCmsVideos` turns stored ids into addresses, sizes and
  captions, and `renderCmsVideo` takes the result. A deleted video reads as no
  video. Uploads have their own type, `AnyVideoValue`; `VideoValue` is unchanged.
- **Elsewhere.** Export, `cms:pull` and a domain change carry videos and captions.
  AI apps can list videos and set one on a field, but not upload one.

**Deploy the CMS and the site together.** The contract version is now `0.24.0`, and
the CMS adds a `cms_videos` table when it starts.

Before turning uploads on for a site:

- Add the media origin to the site's `media-src`, or the browser blocks the video.
- If the site serves its own media with `createStorageHandler`, update
  `@alexpricedev/billet-storage` to 0.2.0, which answers the byte ranges Safari
  needs. Check that the site's compression leaves `206` responses alone.
- If captions come from another origin, allow the site's origin with CORS on the
  bucket and pass `crossOrigin` to `renderCmsVideo`.

## 0.31.0

**Images and PDFs follow a site to its new domain.**

- **Moving domain.** The CMS saves each upload's full address, so media uploaded
  before a move kept the old domain: its previews were blocked in the CMS, and
  the live site went on loading it from there. Now, when `MEDIA_PUBLIC_BASE_URL`
  changes, the CMS moves every saved image size and PDF to the new address as it
  starts. Nothing needs republishing.
- **What it leaves alone.** Media that isn't in the CMS's own bucket, such as rows
  from `cms:pull`, keeps its address. The content security policy hasn't changed.
- **Media** says when images can't be shown because they're saved on another
  address, and which one.

Check `MEDIA_PUBLIC_BASE_URL` before deploying: media in the CMS's bucket moves to
that address the first time this version starts. "Moving the site to its own
domain" in the install guide has the steps for a launch.

Deploy the CMS to get it. It adds one column to `cms_meta` when it starts. The
plugin itself hasn't changed, so sites don't need to update it. No change to the
contract version.

## 0.30.0

**AI apps can unpublish, and can be connected with drafts only.**

- **Unpublish.** Two new MCP tools, `unpublish_page` and `unpublish_record`, take
  something off the live site within seconds and keep its drafts. The first call
  changes nothing and lists what would be affected; only a second, confirmed call
  unpublishes. Publishing puts it back.
- **Drafts only.** Connecting an app now asks what it can do. Full access is what
  every app has had. Drafts only (the `content:draft` scope) can read content and
  save drafts, and is refused anything that changes the live site. The Apps screen
  shows which each app has. Connections already made keep full access.
- **Connecting an app again** with the other choice ends its old connection. An
  app that registers again counts as a new one: the consent screen says when an
  older connection with the same name still works.
- **Not published.** What the CMS called "Never published" now says "Not
  published", since it may have been live once.
- **Pull.** An export leaves out redirects to a page that isn't live, which used
  to stop `cms:pull`.
- **Address changes.** Saving a page that isn't live settles any move that was
  waiting from when it was.

Deploy the CMS to get it. No migration. The plugin itself hasn't changed, so
sites don't need to update it. No change to the contract version.

Before rolling back to an older version, disconnect any drafts-only app: older
versions don't know the scope and would give it full access.

## 0.29.0

**The CMS opens on Drafts.**

- **Signing in** lands on Drafts, and so does any link to the CMS itself. It used
  to land on Pages, or the first screen a site without pages had.
- **On a phone,** Review sits at the bottom of each draft, so the title and URL
  get the full width.

Deploy the CMS to get it. No migration. The plugin itself hasn't changed, so
sites don't need to update it. No change to the contract version.

## 0.28.0

**Drafts shows who last saved each draft: a person or an AI app.**

- **Drafts.** Each draft shows a person's initials, or a sparkle and the name of
  the connected app, with the time of the save. Review also names the account the
  app is connected to, and the page that confirms publishing several drafts shows
  the same marks.
- **Older drafts.** The CMS used to record an app's saves only under the person
  who connected it. Upgrading marks the ones its activity log can match to an app;
  any it can't match show that person.

Deploy the CMS to get it. It adds one column to `cms_revisions` when it starts.
The plugin itself hasn't changed, so sites don't need to update it. No change to
the contract version.

## 0.27.0

**A Drafts page, and three editor screens that are easier to read.**

- **Drafts.** A new page lists everything with changes that aren't live yet:
  pages, shared content, menus and collection items, grouped by where they sit
  on the site. Each one opens to show what changed, with Preview, Open in
  editor, Discard and Publish. Several can be ticked and published together,
  after a page that lists them. The sidebar shows how many are waiting.
- **Pages** is a compact tree with search by title or URL, tabs for draft
  changes, never published and live, and Reorder to show the move arrows. The
  list of page types is gone, because editors can't change them.
- **Menus** are an outline in the shape visitors see. Each item is one line that
  opens in place to edit.
- **The page editor** folds each block to one line with its type, its first
  words and whether it changed. Settings and SEO previews the search result. On
  a phone, Content and Settings and SEO take turns.
- **The save bar** is one row in every editor. From the first edit it says
  "Unsaved changes" and turns Publish off, because Publish sends the last saved
  draft rather than what is on screen.

Deploy the CMS to get it. The plugin itself hasn't changed, so sites don't need
to update it. No change to the contract version or the database.

## 0.26.0

**A page's title and other settings wait for Publish.**

- **The bug.** Saving a draft of a published page put its title, SEO
  description, social image and page type live at once, above the old content,
  while the editor and the MCP tools both said nothing changes until Publish.
- **Now** all four are saved with the draft, as the content and the URL already
  were, and Publish makes them live together. A page that has never been
  published works as before.
- **Discard draft** puts the live settings back, and **restoring** or publishing
  an older version brings back the settings it was saved with. Versions saved
  before this release hold no settings, so they keep the page's current ones.
- **Images.** One chosen as the social image in a page's newest draft can't be
  deleted from the library.
- **MCP.** `get_page` returns the draft's settings, with the ones the site shows
  now under `live`. A `save_page` that omits a setting keeps the draft's.
- **Preview** shows the draft's settings, on the page and in `listPages`.

Deploy the CMS for the fix, and update the plugin on each site for previews to
show the draft's settings. Either can go first: until a site updates, its
previews show the live title and description. No change to the contract version
or the database.

## 0.25.0

**The CMS runs on Billet 8.0.1.**

Check before deploying the CMS:

- **`CRYPTO_PEPPER` must be at least 32 characters.** Production refuses to
  boot on a shorter value. `bun run generate:pepper` prints one; changing it
  signs every editor out.
- **The CMS needs Bun 1.5.** The container image has it. The plugin still runs
  on Bun 1.4.
- **Editors sign in again after 14 days away.** The 30-day limit still applies
  too. The session cookie keeps its name.
- **Older browsers may lose some styling.** The CMS now targets Chrome and Edge
  111, Firefox 114 and Safari 16.4 or later.

Also in the CMS: production warns at boot when `DATABASE_URL` is on another
host with no `sslmode`; scripts and styles are compressed once at boot and
served from memory; pages are sent `no-store`; and the trailing-slash redirect
can no longer send a visitor to another site.

In the plugin, `cms:pull` now works through a database pool that refuses to
bind a bare array, as Billet 8's does.

No change to the contract or the database.

## 0.24.1

**Saving no longer fails on an optional group nobody filled in.**

- **The bug.** A block with an optional `group()` whose fields are required
  could not be saved from the editor while the group was empty. The form sent
  the untouched group as `{}`, which made it present, and the save was refused
  with "Fix these fields" naming a group the editor had never opened.
- **The editor** now leaves an untouched optional group out of the save. A
  required group still posts empty, so the message can name what is missing.
- **The server** treats an optional group sent as `{}` as absent, at any depth,
  before it validates: on a page, shared content, a record, and through MCP.

No change to the plugin, the contract or the database: only the CMS needs
deploying.

## 0.24.0

**An editor can discard a draft.**

- **Discard draft.** A page, a piece of shared content, a menu and a record
  each get a **Discard draft** button beside Publish, shown when there is a
  live version with a draft on top of it. It goes back to the live version
  behind a confirm step. Nothing is deleted: the live revision is copied into a
  new one, which becomes the live one, so the editor opens on what the site
  shows with nothing to publish, and the discarded revisions stay in History to
  restore. The site's content doesn't change.
- **Pages** also drop a URL change that was waiting for the next publish. A
  page's title and other settings are saved straight to the page, so they are
  not part of a draft and stay. **Records** get their list title back with
  their fields; a record has no History screen, so its confirm step says the
  draft is lost.
- **MCP: `discard_draft`.** One tool for all four, naming exactly one of
  `slot`, `menu`, `pageId`, `pageUrl` or `recordId`. It is refused when nothing
  is published yet or there is no draft, and counts against the write budget.

No change to the plugin, the contract or the database: only the CMS needs
deploying.

## 0.23.0

**A menu item can carry a description.**

- **`menu(name, { descriptions: true })`.** Every item of that menu gets a
  **Description** box in the editor: a line of up to 200 characters
  (`MAX_MENU_DESCRIPTION_LENGTH`) that goes with the item's words, for the line
  a header dropdown shows under each link. It is off by default, so a footer or
  a list of social links never offers a box whose words appear nowhere.
- **`MenuEntry.description`.** `getMenu` hands each entry its description, or
  `null`. `MenuItem` gains the optional `description` it is stored as.
- **MCP.** `get_menu`, `list_menus` and `get_context` say whether a menu has
  `descriptions`, and `save_menu` takes `description` on an item of one that
  does.

### Breaking changes

- **Upgrade the site and the CMS together.** The contract moves, so a 0.22
  site's publish is refused by this CMS and this site's by a 0.22 CMS.
- **`MenuEntry` has a required `description`.** Reading it is optional, but a
  site that builds `MenuEntry` values by hand, in a test or a fixture, adds
  `description: null` to each.

**Contract `0.23.0`.** Migration `033` adds `cms_menus.descriptions`. Deploy
the CMS first: a site on this version refuses to publish to a CMS that hasn't
run migration `033`. An older site's reader refuses a menu holding a
description and draws it empty, which is why the box only appears once a site
on this version has published `descriptions: true`. An export document's menus
gain `descriptions`.

## 0.22.1

**`save_page` can drop the blocks a page-type change leaves behind.**

- `save_page` takes `removedBlockIndexes`, the base revision's block indexes
  the editor form already sends, so an MCP client can switch a page's
  `settings.pageType` and drop blocks the new type doesn't allow (or whose
  block type the site removed) instead of having them carried back. The tool
  description and `runbooks/MCP.md` explain it.

## 0.22.0

**The sidebar is grouped for editors, and a site can add its own links.**

- **Three groups instead of "Workspace".** **Content** holds Pages, Shared
  content, Menus, Collections, Media, Files and Tags, each still shown only when
  the published schema gives it something to do. **Tools** holds Export, then
  Apps when MCP is on, and is left out, label and all, when empty. **Site**
  holds View site and the site's own links. The groups follow one another;
  View site is no longer pinned to the bottom, and only the account block is.
- **`sidebarLinks`.** A site declares links to its own screens in
  `cms.config.ts`, beside its blocks, with `sidebarLink({ label, href, icon })`
  from `./fields`:

  ```ts
  export const sidebarLinks = [
    sidebarLink({ label: "Editors", href: "/admin/editors", icon: "users" }),
    sidebarLink({ label: "Your account", href: "/account", icon: "user" }),
  ];
  ```

  They are listed under View site and open on `SITE_APP_URL` in a new tab.
  `href` must be a path on the site: a full URL, `//host` or a backslash throws
  where the module loads, as do a blank label, one over 40 characters and an
  icon outside `SIDEBAR_LINK_ICONS` (exported from `./contract`, with
  `MAX_SIDEBAR_LINKS` and `MAX_SIDEBAR_LINK_LABEL_LENGTH`). `icon` defaults to
  `link`; the publish refuses more than eight links. `PublishSummary` gains
  `sidebarLinks`. `runbooks/INSTALLING-IN-A-SITE.md` has a "Sidebar links"
  section.
- **New icons** for those links: `users`, `user`, `settings`, `chart-column`,
  `inbox`, `mail`, `calendar` and `circle-help`, beside `link`,
  `external-link`, `globe`, `house` and `file-text`.

### Breaking changes

- **Upgrade the site and the CMS together.** A site that declares no
  `sidebarLinks` needs no change to its code, but the contract moves, so its
  publish is refused by a 0.21 CMS and a 0.21 site's by this one.

**Contract `0.21.0`.** Migration `032` adds `cms_sidebar_links`. Deploy the CMS
first: a site on this version refuses to publish to a CMS that hasn't run
migration `032`. The export document is unchanged (definitions are never in
it), but a `cms:pull` between this release and an older CMS is refused on the
contract version.

## 0.21.0

**Editors learn to connect Claude and ChatGPT, and the sidebar links to the
site.** No change to the plugin's API, the contract or the stored rows.

- **The Apps screen explains itself.** A "How to connect" section, always
  shown, carries the address to paste, the steps for Claude and for ChatGPT
  (each folded in a `<details>`, so it works with JavaScript off), example
  requests and what to know before connecting one. `runbooks/MCP.md` opens with
  the same, for editors.
- **View site.** The sidebar's last item, above the account block, opens the
  site (`SITE_APP_URL`) in a new tab.
- **Text has no max-width.** The page header's description and `.cms-intro`
  lost their `ch` caps and run to the width of their box. `DESIGN.md` states the
  rule, and `app/src/client/text-measure.test.ts` fails the suite on a text
  max-width.
- **Writing help text.** `runbooks/INSTALLING-IN-A-SITE.md` gains the rules
  for a field's `help` line, with examples, and the `help` options' JSDoc
  points at them: say what the field changes or what empty means, never code
  or layout, and leave it out when the label says enough.

## 0.20.0

**The sidebar lists what the site declares.** No change to the plugin's API,
the contract or the stored rows: this release is the CMS's own sidebar.

- **An item shows only when the published schema gives its screen something
  to do.** Pages needs a page type, Shared content a slot, Menus a menu and
  Collections a collection. Tags needs a `tag()` field anywhere, Media a page
  type (every page has a social image) or an `image()` field, and Files a menu
  or a `link()` or `richText()` field — in a block, a collection or a page
  type's own fields, inside a `list()` or `group()` too. It goes by what is
  declared, not by what content exists: a site with a `tag()` field and no tags
  yet still shows Tags, because that is where the first one is made. Export and
  Apps are unchanged.
- **Before the first publish every item shows**, so a new install isn't a
  sidebar of Export alone.
- **A hidden screen still answers at its address**, with the same empty state
  as before, and `/cms` opens on the first item the sidebar shows — Pages on
  any site with a page type.
- **The sidebar follows `cms:publish` straight away.** The CMS caches the
  answer against `content_version`, which a publish that changes a definition
  bumps, so a page costs one read of `cms_meta`.

## 0.19.0

**Files.** Editors upload PDFs to a new **Files** screen in the CMS sidebar,
beside Media, and link to them from a link field, from rich text and from a
menu. A link names the file, not its address, so replacing a file puts the new
version behind every link at once.

- **The library.** PDF only, read from the bytes (`%PDF-`): a PNG renamed to
  `.pdf` is refused, whatever the browser says it is. Up to 25 MB
  (`MAX_FILE_UPLOAD_BYTES`). The bytes are stored unchanged in the media bucket
  at `files/<id>/<version>/<name>.pdf`, served as `application/pdf`. Uploading
  bytes the library already holds opens that file instead of adding a copy.
- **The Files screen** lists every file with its name, size and date, searches
  by name or filename, and uploads with a plain form. A file's own page renames
  it, replaces it (same id, the next version, a new key; the old object is
  deleted), shows what links to it, and deletes it. The delete confirm lists
  every page, shared content, record and menu whose published content or newest
  draft links to the file, and says *Delete anyway* when there are any. Every
  screen works with JavaScript off.
- **Linking.** A `link()` value gains a third kind, `{ type: "file", fileId }`,
  picked from the link field's new **File** destination. A rich text link mark
  may carry `attrs.fileId` in place of `href`: the editor's toolbar has a
  **File…** menu that links the selected words to a file. A menu item can link
  to a file; with no words of its own it reads as the file's name.
- **Reading.** Links resolve when the site reads them, through the same cache:
  `resolveLink` answers a file link with the file's current URL;
  `getSlot`, `getPage`, `renderPage` and the record reads return rich text
  whose file links already carry `attrs.href`; `getMenu` gives a file item the
  file's URL. A link to a deleted file reads as no link: `null`, plain words, a
  menu item left out. Every file write moves `content_version`, so a replace or
  a rename is on the site within about a second, with nothing republished.
- **New server exports:** `getFile(sql, id)`, `getFileByName(sql, filename)`
  (the name it was uploaded as, case ignored; the most recently changed wins a
  tie) and `listFiles(sql)`, each returning `CmsFile`
  (`{ id, name, filename, url, contentType, size, updatedAt }`), plus
  `createCmsFiles`, `getCmsFilesReader` and `resolveFileLinks`.
- **MCP:** `upload_file` (base64, like `upload_media`), `list_files`,
  `get_file` (with `usedBy`), `replace_file`, `rename_file` and `delete_file`,
  which refuses while the file is linked unless called with `force: true`.
  `save_menu` and the content tools take file links; the audit log keeps a
  call's `fileId`, `filename` and `force`, never its bytes.
- **Export and pull carry files.** The export document moves to version 5, with
  a `files` array (ids, versions and bucket URLs kept); `PullSummary` gains
  `files`. A pull refuses a version 4 document.

### Breaking changes

- **Upgrade the site and run `cms:publish`.** Link fields and rich text are
  validated against the schemas the site publishes, and a 0.18 site's schemas
  refuse a file link: until the site is on 0.19.0 and has published, the File
  destination and the toolbar's File menu are refused on save with the schema's
  message. Menus are validated by the CMS itself and take file links at once.
- **Code that switches on `link.type`** now sees `"file"` as well as `"page"`
  and `"url"`. `resolveLink` handles it; a site reading a link value by hand
  should call `resolveLink` (or `getFile`) rather than read `link.url`.
- **A rich text link mark may have no `href`** in stored content. The readers
  add it; content read from the database some other way needs
  `resolveFileLinks` before `renderRichText`.
- **Allow `files/*` the same immutable cache rule as `media/*`** on the bucket.
  A site that serves PDFs itself can move them into the library and answer its
  old addresses by redirecting to `(await getFileByName(sql, name))?.url`.

**Contract `0.20.0`.** Migration `031` adds `cms_files`. Deploy the CMS first:
a site on this version refuses to publish to a CMS that hasn't run migration
`031`. A `cms:pull` between this release and an older CMS is refused on the
contract version.

## 0.18.0

**A tidier CMS.** No change to the plugin's API, the contract or the stored
rows: this release is the CMS's own screens.

- **The menu editor's action bar stays on the window's bottom edge.** On a
  short menu, Save draft and Publish floated mid-window; the menu form now
  fills the pane the way the page and Shared content editors do.
- **Tags is one table.** A header names Name, Slug and Used by once, instead
  of every row repeating its labels and help, and each row's Save and Delete
  line up with its boxes. On a phone each row stacks into labelled fields.
- **Small forms are cards.** New tag, New token and the Account Theme form put
  their fields in the card's body and the button at the right of a footer
  strip, and their boxes are the editors' field height. Theme is a
  Light / Dark / System switch, and Account's card headings are sentence case.
- **A list item's Up, Down and Remove sit above its fields**, in a strip that
  numbers the item, so the fields keep the item's full width.
- **The sidebar's footer** puts Sign out and a Billet CMS link (opening
  cms.billet.alexprice.dev in a new tab) side by side.

## 0.17.0

**Menus.** A menu is a named tree of links editors build and the site draws
wherever it needs one: the header, the footer, a sidebar. The site declares
each one in code; editors fill it in on a new **Menus** screen in the CMS
sidebar, beside Shared content, and publish it to every page that shows it at
once.

- **Declaring.** `menu(name, { label, help, depth, max })` from
  `@alexpricedev/billet-cms/fields`, exported from `cms.config.ts` as `menus`
  (optional, like `collections`). `depth` is how many levels the tree may have,
  from 1 to 3 (2 by default), and `max` caps the items across every level; a
  value outside those throws where the menu is declared. A publish keeps the
  config's order, and a menu a deploy stops declaring keeps its content but
  can't be edited until it is declared again. `PublishSummary` gains `menus`
  and `removedMenus`.
- **Three kinds of item.** A page link, stored as the page's id, whose words
  default to the page's current title; a URL link, which needs its words; and a
  label-only item with no link, holding children — a dropdown's trigger, a
  footer column's heading. Either link may open in a new tab.
- **The editor works without JavaScript.** The tree is a plain form of rows,
  each with its level, kind, destination and words. Add, remove, move up and
  down, indent and outdent post back and re-render the rows without saving, and
  an item moves with everything under it. A save is checked against the menu's
  depth and item cap, with the message on the row it is about.
- **Draft, publish, history.** A menu is drafted, published and restored as a
  slot is, with the same stale-save refusal and a History screen. It has **no
  preview**: it shows on every page, so no one page is the place for its draft.
- **Reading.** `getMenu(sql, name)`, or `reader.getMenu(name)` on a content
  reader, returns `MenuEntry[]` — `{ href, label, newTab, children }`, with
  `href` `null` for a heading — always from the published revision. A link to
  a page that is unpublished or deleted drops with its children, a heading left
  with nothing under it is skipped, and an unknown, removed, never-published or
  invalid menu is `[]`, so a template never guards. Reads share the slots'
  cache and its `content_version` poll; a page's URL or title change moves
  that version, so a cached menu never outlives the address it resolved. The
  reader checks the tree against the deepest a menu can be rather than the
  declared depth, so a deploy that tightens a limit leaves the published menu
  on the site until an editor next saves it.
- **MCP:** `list_menus`, `get_menu`, `save_menu` and `publish_menu`, and
  `get_context` lists menus, and `list_revisions` takes a menu, so an older
  one goes back live with `publish_menu`. `save_menu` takes the whole `items` tree;
  `get_preview_url` has nothing to give for a menu.
- **Export and pull carry menus.** The export document moves to version 4,
  with a `menus` array and the menus' published revisions among `revisions`;
  ids and `removedAt` are kept. A pull refuses a version 3 document, and
  `PullSummary` gains `menus`.

**Contract `0.19.0`.** Migration `030` adds `cms_menus` and the `menu`
revision target. Deploy the CMS first: a site on this version refuses to
publish to a CMS that hasn't run migration `030`, which has no table for its
menus. A `cms:pull` between a 0.17 and an older CMS is refused on the contract
version.

## 0.16.0

**Slots are Shared content, and belong to no page.** A slot is content the site
reads wherever it needs it: a footer on every page, an email, an error
message, a line several pages repeat. It now has its own screen, **Shared
content**, in the CMS sidebar beside Pages, listing every slot in the order the
site declares them. The Pages screen lists only pages.

- **No page to belong to.** `slot()` takes `label` and `help` only. The `page`
  option, which grouped slots under the part of the name before the dot, is
  gone, and so is `SlotDefinition.page`. A slot's name is only a key; name it
  for what it holds, not where it first appeared.
- **No preview.** A slot has no one place to show its draft, so the
  `previewPath` option, the slot editor's Preview button and `getSlot`'s
  `preview` option are gone: `getSlot` always reads the published revision.
  A page's preview still renders the page's draft, with its slots as published.
  Over MCP, `get_preview_url` refuses a slot, and `list_slots` and `get_slot`
  no longer carry `page` or `previewPath`.

### Breaking changes

- Remove `page` and `previewPath` from every `slot()` call. Passing either
  throws at startup with the reason, and TypeScript refuses them.
- Remove `preview` from every `getSlot` call.

**Contract `0.18.0`.** Migration `029` drops `cms_slots.page` and
`cms_slots.preview_path`, and preview tokens are for pages only. Deploy the CMS
first: an older site's publish writes columns that are gone.

## 0.15.0

**Pages is the front of the CMS, and pages nest.** The Content screen is gone:
`/cms` now opens **Pages**, which lists every page as a tree nested by URL
(`/blog/launch` sits under `/blog`), with the home page first. Each row shows
the page's type and whether it is live, a draft or never published, and a
branch of more than ten pages starts folded. Slots, the parts of a site that
are no one page, are listed below the tree under **Site-wide**, in the order
the site declares them; slots a deploy removed are no longer listed.

- **Editors set the order.** In a manual order (the top level, and under any
  page whose type sets no other), every row has Move up and Move down. The
  order is stored on the page (`cms_pages.position`), moves the site's cache,
  and is the order `listPages({ under })` returns. Export and pull carry it.
- **`pageType(name, { children })`** sets the rules for the pages under a page
  of that type: `allowed`, the page types that may go there (definitions, or
  names), and `order`, one of `manual` (the default), `title`, `newest` or
  `oldest`. A page of another type is refused at that URL with the reason, in
  the editor and over MCP. Publish refuses an `allowed` type it doesn't
  declare.
- **Add page here.** A page that takes children has an *Add page here* link:
  the new-page form starts the URL under it and offers only the types it
  allows.
- **`listPages(sql, { type, under })`** reads only the pages beneath a path,
  in the parent's order unless an `orderBy` is given: a blog index lists its
  posts in one call.
- **Slots keep the site's order.** `cms_slots.position` is the slot's place in
  the config's `slots` array.
- **A block with no fields** shows a line saying the site draws it, so a
  section that is all code (a calculator, a search) can still be placed,
  moved and removed on a page.
- **MCP sees the tree.** `get_context` and `list_pages` list pages in the
  tree's order with each page's `parent` (and `list_pages` its `position`, and
  an `under` filter); page types carry their `children` rules. The new
  `move_page` tool moves a page up or down among its siblings, as the arrows
  do.

**Contract `0.17.0`.** Migration `028` adds `cms_page_types.children`,
`cms_pages.position` and `cms_slots.position`. Deploy the CMS first: a site on
this version refuses to publish to an older CMS, which has no columns for what
it writes.

## 0.14.0

**An MCP client can create a page.** The new `create_page` tool makes an empty
page of a published page type at a new URL, with its title and SEO
description, the way the editor's New page form does. The page has no draft
and isn't live: `save_page` with `baseRevisionId: null` gives it blocks, and
`publish_page` puts it on the site. A URL another page holds, or a page type
the site never published, is refused with the reason. Before this, a script
loading a site's pages had to wait for someone to make each page by hand.

Nothing in the plugin's exports changes, and the contract version stays
`0.16.0`; this release is the CMS side, so deploy the CMS to use it.

## 0.13.0

**A ref picker shows each record's tags, and its search finds them.** Over a
collection with a `tag()` field, every option in a ref field's search box now
carries the record's tag labels after its title, in a quieter line, and typing
a tag's name narrows the list to the records that carry it. This is the use
tags are for when a page picks its records by hand: one group of FAQs to
choose from, not a rule that puts them on the page. The labels come from each
record's newest saved revision, and a tag deleted since is left out. Choosing
a record still puts its title alone in the box.

Nothing in the plugin's exports changes, and the contract version stays
`0.16.0`; this release is the CMS side, so deploy the CMS to use it.

## 0.12.0

**Tags, shared by every collection.** Editors keep one set of tags on a new
**Tags** screen in the CMS (add, rename, delete, with a count of the records
using each), and any collection with a `tag()` field lets them tick tags on a
record. A site lists every record with a tag in one call, so tagging a record
adds it to every page that shows that tag, with no code change and no deploy.

- **`tag({ many?, min?, max? })`** is a new field kind. It stores tag ids, so a
  renamed label touches no content; one `tag()` on a block is the "show every
  record tagged…" picker.
- **`listRecords(…, { where: { tags: "planning" } })`** filters by a tag's slug
  or its id, as a value or `{ in: [...] }`. A tag field can't be compared or
  ordered by. An unknown slug matches nothing.
- **Tags have no draft.** A rename or delete reaches the site within about a
  second (each bumps `content_version`). A tag deleted since a record was saved
  stops matching, and the record's next save drops it.
- **The CMS checks tag ids on save**, as it checks refs: an id that is no tag is
  refused, except one the revision being replaced already held.
- **MCP:** `list_tags`, `save_tag` (keyed by slug, so a loader can re-run it)
  and `delete_tag`. `save_tag` and `delete_tag` spend the write budget.
- **Export and pull carry tags.** The export document moves to version 3, with a
  `tags` array; a pull replaces local tags with the export's.

**Contract `0.16.0`.** Migration `027` adds `cms_tags`. Deploy the CMS first:
an older CMS has no table for tags and no control for the kind, and a site on
this version refuses to publish to it. A `cms:pull` between a 0.16 and an older
CMS is refused on the contract version.

## 0.11.0

**A link's page is picked from a search box too.** The Page option of a
`link()` field listed every CMS page in one dropdown, which a site with a
hundred articles turns into the same scroll the ref field had. It now uses the
ref field's search box: type part of a page's title or its URL and the list
narrows, with the same keyboard. Nothing in the plugin's exports changes, and
the contract version stays `0.15.0`; this release is the CMS side, so deploy
the CMS to use it.

- **One search box for both.** The ref and the link page share one server
  component and one client handler (`data-pick` marks the wrapper), so the
  hooks the 0.10.0 ref search added are renamed: `data-ref-query`,
  `data-ref-options`, `data-ref-none` and `data-ref-search-on` are now
  `data-pick-query`, `data-pick-options`, `data-pick-none` and
  `data-pick-search-on`. Only code that reached into the CMS's editor markup
  would notice.
- **The select is still the value**, and without JavaScript the dropdown
  works as before.

## 0.10.0

**A ref field is a search box.** Picking one of 150 FAQs from a dropdown means
scrolling a list nobody can scan, so the CMS's ref picker now takes a few
letters and narrows the records as the editor types — case and accents ignored
— with the arrows, Enter and Escape of a standard combobox. Nothing in the
plugin's exports changes, and the contract version stays `0.15.0`; this release
is the CMS side, so deploy the CMS to use it.

- **The select is still the value.** The server renders a ref's records twice:
  as the select the form saves, and as a list beside a search box that ships
  hidden. The editor script swaps them and writes each pick into the select, so
  with JavaScript off the dropdown works as before, and a many ref's rows, Add
  all, Up and Down are unchanged.
- **Leaving the box empty clears the pick**, as choosing "Choose…" did.
- **Searching is not an edit.** The preview guard ignores typing in the search
  box; a pick still counts.

## 0.9.0

**Collections no longer preview.** A collection is data, not a view: the same
records are rendered by many pages in many ways, so no one page is the place to
check a record on, and the `previewPath` a site picked for a collection was a
guess — usually the site root, or a page that shows only some of its records.
A record is now checked in context through the page or slot that shows it. Its
drafts and publishing are unchanged. The contract version moves to `0.15.0`, so
deploy the CMS and the site together, CMS first.

### Breaking changes

- **The contract version is `0.15.0`.** The CMS's boot migration (026) drops
  `cms_collections.preview_path`, deletes outstanding record preview tokens and
  narrows the preview subject to `page` and `slot`. A site on an older plugin is
  refused by the new CMS, and a site on this plugin is refused by an older one.
- **`collection()` takes no `previewPath`**, and throws at boot if a site still
  passes one, so the option can't go on silently doing nothing. Remove it.
- **Record reads take no `preview`.** `listRecords`, `getRecord` and
  `getRecords` read published records only; a site forwarding `{ preview }` to
  them stops compiling. Drop the option — a page or slot preview reads records
  as published, as it already did for every record but the one previewed.
- **`PreviewAccess.subjectType` is `"page" | "slot"`**, and
  `StoredCollection` has no `previewPath`.
- **The CMS's record screen has no Preview button**, and MCP's
  `get_preview_url` takes `target: "slot" | "page"`; `list_collections` no
  longer reports `previewPath`.

## 0.8.0

The CMS's MCP server can **add images**. `upload_media` takes a file's bytes
(base64), a filename, alt text and an optional focal point, and answers with
the `mediaId`, width, height and type, so a loader script can go straight on to
`save_record` with `{ mediaId }`. `update_media` changes an image's alt text and
focal point. Nothing in the plugin's exports changes, and the contract version
stays `0.14.0`; this release is the CMS side, so deploy the CMS to use it.

- **Same rules as the web upload.** It runs the CMS's own upload path: JPEG, PNG
  or WebP only (SVG, GIF and animated images are refused), 20 MB and 100
  megapixels, EXIF rotation and metadata stripping, and every `MEDIA_WIDTHS`
  rendition in the bucket.
- **Re-runs are safe.** Uploading byte-identical content again returns the
  existing `mediaId` with `unchanged: true` and writes nothing, keyed on a
  SHA-256 of the bytes (`cms_media.content_sha256`, migration 025). A match
  keeps its stored alt text; use `update_media` or the field's own `alt` to
  change it. Images uploaded before 0.8.0 have no hash and aren't
  matched. The web upload records the hash too, but still stores a second copy
  when an editor uploads the same file twice.
- **Both are writes**, so they spend the per-grant budget of 30 a minute, and
  each call is audited (`mcp.tool`, with the filename or `mediaId`, never the
  bytes).
- **Larger MCP requests.** The MCP endpoint now accepts a body of about 27 MB
  (a 20 MB file as base64), up from the MCP SDK's 4 MiB default, and the
  server-wide request cap rises to match.

## 0.7.0

A site can declare **collections** — records many pages share, such as FAQs,
people or events — and read them with `listRecords`, `getRecord` and
`getRecords`. Five field kinds arrive with them: `date()`, `number()`,
`boolean()`, `select()` and `ref()`. A page type can declare **typed fields of
its own**, and `listPages` queries pages by them. The contract version moves to
`0.14.0`, so deploy the CMS and the site together, CMS first.

### Collections

`collection(name, { label?, help?, fields, title?, order?, previewPath? })`
declares one, beside the site's blocks and page types, and the publish step
writes it to `cms_collections`:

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
  previewPath: "/events",
  fields: { title: text({ max: 120 }), start: date({ time: true }) },
});

export const collections = [faqs, events];
```

`cms.config.ts` exports `collections` beside `blocks`, `slots` and `pageTypes`.
`title` names the field the CMS lists records by (the first text field when
omitted). `order` is `"manual"` (the default: editors move records up and down)
or a sortable field. `previewPath` is the site page Preview opens for a record.

Each collection gets its own screen in the CMS: a searchable list, and a form
per record with Save, Publish, Preview, Unpublish and Delete. A record has a
stable id, and is drafted and published on its own.

### New field kinds

- `date()` stores `"2026-03-12"`; `date({ time: true })` stores wall-clock
  `"2026-03-12T18:30"` with no time zone. `formatCmsDate` builds the same text
  from a `Date`, for a filter.
- `number({ min?, max?, integer? })`.
- `boolean()`, a checkbox.
- `select({ options, many?, min?, max? })` stores the option's value: one, or an
  array with `many`. An option is a slug, or `{ value, label }`.
- `ref(collection, { many?, min?, max? })` stores a record id, or an array of
  them in the editor's order. A save refuses an id that names no record in that
  collection, and a publish refuses a ref to a collection the publish doesn't
  declare.

A `list()` in a block or a record can now be reordered: each row has Up and
Down.

### Reading records on the site

```ts
import { getRecords, listRecords } from "@alexpricedev/billet-cms/server";

const { records, total } = await listRecords(sql, listings, {
  where: { directory: "ecologists", regions: "wales", cieem: true },
  orderBy: { field: "name" },
  limit: 20,
  offset: 20,
});

const questions = await getRecords(sql, faqs, block.questions);
```

`where` takes equality, membership on a `many` field (a bare value), `{ in }`,
and `gt`/`gte`/`lt`/`lte` on a number, date or text field. A filter on a field
the collection does not declare throws. Only published records are read; a
deleted or unpublished record drops out of `getRecords` rather than breaking the
page. Passing the definition (not the name) types the result and parses each
record against it. A preview token for a record shows that record's draft.

### Typed page fields and `listPages`

```ts
export const article = pageType("article", {
  allowedBlocks: [prose],
  fields: { kind: select({ options: ["news", "guide"] }), published: date() },
});

const { pages, total } = await listPages(sql, {
  type: "article",
  where: { kind: "news" },
  orderBy: { field: "published", direction: "desc" },
  limit: 12,
});
```

The fields draft, preview and publish with the page's blocks, under `fields` in
the revision, and the editor fills them in a Details section. `CmsPage.fields`
holds them.

### MCP

`list_collections`, `list_records`, `get_record`, `save_record` and
`publish_record` let a script load a collection: `save_record` with no id
creates a record. `save_page` takes `fields`. Each write counts against the
per-grant limit of 30 a minute.

### Breaking changes

- **The contract version is `0.14.0`.** The CMS's boot migration creates
  `cms_collections` and `cms_records` and adds `fields` to `cms_page_types`; a
  site on an older plugin is refused by the new CMS, and a site on this plugin
  is refused by an older one.
- **`CmsPage` has a required `fields` property.** A site that builds a
  `CmsPage` by hand (a test fixture, say) adds `fields: {}`.
- **The preview subject can be `"record"`.** `PreviewAccess.subjectType` and
  `ExportedRevision.targetType` are `"page" | "slot" | "record"`; code that
  switches over them exhaustively handles the new case.
- **The export format is version 2** and carries `records`. `cms:pull` refuses
  a version 1 document, and `PullSummary` gains `records`.
- **`PublishSummary` gains `collections` and `removedCollections`.**

## 0.6.0

A site can declare **sections** — headings the CMS's Pages list groups pages
under by URL pattern — and a new **`video()`** field embeds YouTube and Vimeo
videos. The contract version moves to `0.13.0`, so deploy the CMS and the site
together.

### Sections group the Pages list

`section(name, { label?, paths })` declares a group in the site's `cms.config.ts`,
beside its page types:

```ts
import { section } from "@alexpricedev/billet-cms/fields";

export const sections = [
  section("case-studies", { label: "Case studies", paths: ["/case-study-*"] }),
  section("journal", { label: "Journal", paths: ["/journal", "/journal/**"] }),
];
```

`paths` is required and non-empty. `*` matches within one segment and `**`
matches any number of segments; everything else is literal. A page joins the
first declared section whose pattern matches its URL, and a page that matches
none stays under its page type's heading — so a site that declares no sections
groups the list by page type, exactly as before. `label` is optional and falls
back to the humanised name.

The publish step writes the declarations to `cms_page_sections` (name, label,
paths and position), marking a section it no longer finds `removed_at` and
restoring one that comes back. The CMS ignores removed sections, and a group
with no pages is not shown.

**Deploy the CMS before the site.** The CMS's boot migration creates
`cms_page_sections`; the contract version is `0.13.0`, so a site publishing
sections against an older CMS is refused rather than writing to a table that
does not exist. An older site against the new CMS is refused by the same check.

### A `video()` field for YouTube and Vimeo

`video()` is a field like any other, at the top level, in a `list()` or inside a
`group()`:

```ts
import { video } from "@alexpricedev/billet-cms/fields";

clip: video({ label: "Clip" }),
trailer: video({ label: "Trailer", required: false }),
```

The editor pastes a YouTube or Vimeo link and gives the video a title, which is
the player's accessible name and is required, like an image's alt text. The CMS
stores `{ provider, id, title }`, never the pasted address. A link to anything
else, or an unlisted Vimeo video (one with a hash), is refused with "Paste a
YouTube or Vimeo link."

The site renders a stored value with `renderCmsVideo` from `./server`:

```ts
import { renderCmsVideo } from "@alexpricedev/billet-cms/server";

return renderCmsVideo(content.clip);
```

It returns a 16:9 `<iframe>` through `youtube-nocookie.com`, or Vimeo's player
with `dnt=1`, and an empty string for a value it cannot embed. `parseVideoUrl`
and `videoEmbedUrl` are exported from `./fields` for a site that accepts video
links another way.

**A site that renders videos must allow the players in its CSP:**
`frame-src https://www.youtube-nocookie.com https://player.vimeo.com`.

## 0.5.0

Every block type carries a required human label, which the CMS shows instead of
the developer slug, and the page editor's row of per-type add buttons is one
**Add block** menu that leaves out a type already at its limit. The contract
version moves to `0.11.0`, so deploy the CMS and the site together.

### Every `block()` takes a required label

`block()` now takes an options object between its name and its fields, and a
`label` is required there:

```ts
export const hero = block(
  "hero",
  { label: "Hero" },
  { heading: text({ max: 80 }), photo: image() },
);
```

The label is the name an editor reads — "Full-width image", not `fullImage` —
and is what the CMS shows in a block's legend and in its Add block menu. A
missing or blank label throws where the block is declared, the same way a bad
name does. The publish step writes it to `cms_block_types.label` (the CMS adds
that column when it boots), and it is part of the schema hash, so renaming a
block's label republishes it even when its fields are unchanged.

**This is a breaking change for every site.** Add a `label` to every `block()`
call. The contract version is `0.11.0`; an older site publishes documents
without a label and is refused by the version check, so deploy the CMS and the
site together.

### The page editor adds blocks from one menu

A row of small "Add hero", "Add prose", "Add fullImage" chips is now one **Add
block** button under the last block. It opens a menu of the page type's allowed
block types in their declared order, each by label. Arrow keys move between
items, Enter picks, Escape closes and returns focus to the button, and a click
outside closes it. The menu is the editor's existing client script, not a new
bundle; the button, menu and the block templates are still server-rendered, so a
page that has not yet enabled JavaScript submits unchanged.

A type already at its `max` on the page is not offered, and removing one brings
it back without a reload. When nothing is left to add the button is hidden. The
"only one hero per page" hint beside a disabled chip is gone: a limit is now
expressed by absence rather than by an explanation.

**No site change beyond the label.** The menu is CMS chrome; block definitions
gain only the required `label` above.

## 0.4.0

A page’s social image is an upload, pageSeo is async, and the contract moves to 0.10.0, so deploy the CMS and the site together.

### A page's social image is an upload, and `pageSeo` is async

`cms_pages.social_image` (a pasted URL) is now `social_image_id`, a foreign key
into `cms_media`, and `CmsPage.socialImage` is `socialImageId`. The contract
version is `0.10.0`: an older CMS or site reads a page row naming a column that
no longer exists, so deploy both together.

`pageSeo` reads the upload through the plugin's media reader and puts an
absolute URL into `og:image` and `twitter:image`: the smallest rendition at
least 1200px wide, or the largest there is when nothing is that wide, from the
fallback (JPEG or PNG) rather than the WebP, since a share card is one URL with
no `srcset`. It is now `async` and takes the reader as `media`:

```ts
const seo = await pageSeo(page, {
  siteUrl: siteUrl(),
  fallbackDescription: SITE_DESCRIPTION,
  media: getCmsMediaReader(sql),
});
```

A page with no image, a deleted upload, an upload with no renditions, and a
site that passes no `media` all leave the image tags out, exactly as an unset
image did before.

### A preview resolves links to draft pages

`resolveLink` takes the same optional `{ preview }` argument as `getPage` and
`getSlot`. Forward the access a request carried, and a `link()` to an
unpublished page — including the page being previewed — resolves to that page's
URL instead of `null`, so the site renders the button. Any valid access (a
page's or a slot's token) resolves every draft; following a cross-link to a
draft without its own token still 404s.

A published target keeps resolving from the published route cache; a draft
costs one direct, uncached read per access (memoised, so repeated links to the
same draft read it once), so no draft URL enters that cache. Without preview
access nothing changes: a link to a draft still resolves to `null`.

## 0.3.0

Links carry hover text, and the contract version moves to `0.9.0` with it, so
deploy the CMS before the site, as always.

### A link can carry hover text

A link value gains an optional `title`: the words a browser shows when someone
hovers the link. `label` keeps its meaning — the link's visible text — so the
two are separate, and a link written before `title` existed still validates
unchanged.

The contract version is now `0.9.0`. Both link branches are strict objects, so
an older CMS or site rejects a link that carries `title`; deploy the CMS before
the site, as always. A site's link component needs to render `title` as the
`title` attribute to show it.

## 0.2.0

`group()` is the headline: a block can declare a repeated pair instead of two
parallel lists that leave nothing tying one row to the other. The contract
version moves to `0.8.0` with it, so deploy the CMS before the site, as always.
The rest is the read path costing fewer queries, a preview that explains itself,
and a handful of tightenings whose whole story is in the entries below.

**Deploy the CMS first.** A site on this version publishes `group` metadata an
older CMS has no control to render.

### `group()`, a nested object of other fields

`list()` repeats a single field, so a repeated pair — a card with a heading and
a body, a step with a title and a description — could not be declared: two
parallel lists leave nothing tying `titles[2]` to `bodies[2]`, and the editor
sees two unrelated controls. `list(group({ title: text(), body: text() }))` is
the shape those pages actually have.

A group is a field like any other: it holds an `image()`, it nests in another
group, and `BlockContent` types its value as a nested object. Nesting depth is
bounded by `MAX_LIST_DEPTH` across both kinds together, since the editor
recurses the metadata tree without caring which one nested it.

**The contract version is now `0.8.0`.** `FieldKind` gains `group` and
`FieldMetadata` gains `fields`, so an older CMS reading a published group has no
control to render it with. Deploy the CMS first, as always.

Two consequences for anything that walks the field metadata tree: it has to
follow `fields` as well as `of`, or it reads a group as a leaf and silently
ignores everything inside it. `Field` also gains an optional `readSchema`, which
composite fields set to a looser variant of their own schema: a group is strict
on save, because that is what becomes the stored JSON Schema, and tolerant on
read, because Q4 says a field a deploy dropped stays in the stored content and
must not break the block around it.

### The read path costs one query, and one poll serves a pool

Reading a slot took three queries — the slot row, its block type and its
revision — and the first read after a publish paid for all three. `loadSlot`
joins them, so a cold slot costs one, and the preview path reuses that same read
and validation.

The page, slot and media readers each owned a `ContentCache`, which meant a site
that mounts the catch-all *and* reads slots asked `cms_meta` for
`content_version` once a second per reader. `ContentVersion` is that poll on its
own, and `contentVersionFor(sql)` hands every reader on a pool the same one, so
the steady state is one `cms_meta` query a second in total; `invalidate()` on any
reader resets the shared poll, so the next read from any of them goes back to
the database.

Simultaneous misses share their work too — one version read, one load per key —
and the sharing is scoped to the generation in flight, so a load that started
before a publish is neither stored nor handed to a caller reading the newer
version. A preview keeps the cache for every subject but the token's own:
opening a slot preview no longer re-reads the routing table, and the other slots
on the page stay cached.

**Nothing for a site to change.** A site that builds its own `ContentCache` may
pass the shared `version` instead of `readVersion`; the old shape still works.

### The preview banner names when the draft was saved

`PreviewAccess` gains an optional `draftSavedAt`, read in the same query as the
token, and the banner prints it: "Preview — showing unpublished draft content.
This is not the live site. Draft saved 11 Jan 2026, 09:00 UTC."

It is there for one failure in particular. Preview mints a token for the last
*saved* revision, so an editor who types and presses Preview without saving
opens a tab showing their old words, with nothing on the page to explain it. A
time they can compare against the save they remember making turns that into
something they can reason about.

A site that forwards or fakes a `PreviewAccess` need not supply it — a banner
with no date is what this did before.

### A preview response says `no-referrer`, and the banner links back

A preview URL holds the raw token for its whole half hour. `applyPreview` now
sends `Referrer-Policy: no-referrer`, so the page's subresources — an analytics
script, a third-party font — and the links out of the draft don't hand that URL
to anyone in `Referer`.

`renderPreviewBanner` also adds a "Back to the editor" link, built from
`CMS_URL` (the same variable `createEditContentLink` reads) and the token's
subject. A site without `CMS_URL` gets the banner it had before, and only an
http(s) origin is accepted, so a bad value can't become a `javascript:` URL.

### Skips are throttled, and a reader types like the free function

`defaultSkipLogger` now reports each distinct message at most once a minute, and
`throttleSkips` is exported so a site passing its own `onSkip` can keep that.
Unthrottled, a site whose CMS is not set up yet logs one line per slot per
request, which buries the one line that matters later.

`ContentReader.getSlot` now carries the same overloads as the top-level
`getSlot`, so building a reader — the only way to pass `onSkip` — no longer
costs the content type inferred from `{ block }`.

### `block()`'s render function is optional

Nothing in this package ever called it, so a site that renders its blocks in
templates was writing a stub to satisfy the signature. The property is still
always present, defaulting to a no-op, so `definition.render(content)` keeps
typing for the sites that do use it.

### A refused sign-in is a page, with a way back

The refusal a signed-in non-editor gets from `handleCmsSignIn` is now a small
HTML page (same sentence, who to ask, a Back to the site link), still a 403
with no token written. A new optional `renderRefusal` option lets the site
render its own; its status is forced to 403.

**Nothing for a site to change.** The 403 body changes from plain text to HTML.

### A `required` the compiler cannot resolve is maybe-absent

`FieldValue` decided presence by testing `O extends { required: false }`, which
is unsound when `required` is a plain `boolean`: a field declared through a
variable typed `FieldOptions` produced a value the compiler treated as always
present. The test is now whether the option type carries `required: true`, so an
inline `text({ required: false })` still gives `string | undefined`, an
optionless `text()` still gives `string`, and a flag the compiler cannot resolve
gives `T | undefined`.

A site whose render function takes a field declared that way may have to handle
an `undefined` it was being told could not happen. Page content also reads as a
discriminated union keyed on `type` now, so a page's `blocks` type narrows on
the block it holds; no stored document or published schema changes.

### The alt override on an image is capped at `MAX_ALT_LENGTH`

An `image()` value's `alt` override was an unbounded string while the upload's
own alt was capped at 1000 characters, so `{ mediaId, alt }` could store a
paragraph that every page reusing the picture rendered into its `alt`
attribute. `MAX_ALT_LENGTH`, exported from the contract, is now the cap in both
places: `image()` compiles it to `maxLength` in the published JSON Schema, and
the CMS refuses a longer value at save with the limit the site's own schema
enforces.

A stored override over the cap now fails its read like any other invalid
content, so a block holding one falls back until an editor shortens it.

### A slot name is dot-separated segments, and rich text is depth-checked

`SLOT_NAME_PATTERN` was one character class with `.` allowed anywhere, so
`"home..hero"`, `".hero"` and `"home."` all passed and then named a page the CMS
could never match. The pattern is anchored per segment now, with the whole name
capped at 64 characters like a single-segment one, and `slot()` checks its
`page` option the same way, so a typo is caught beside the declaration. A site
using a name of that shape has to fix it when its config loads.

A rich text document nested deeper than `MAX_RICH_TEXT_LIST_DEPTH` (8) lists is
refused when content is validated rather than overflowing the stack inside the
recursive parse: the stored JSON Schema leaves the recursion unbounded, so the
depth is checked on the raw value first, without recursion.

### The CLIs say more, and ask for the pull token in the environment

`billet-cms-pull`'s help and error text name `CMS_EXPORT_TOKEN` before
`--token` — a flag lands in shell history and in a process listing, and the
token reads everything published — and `--token` still works.
`billet-cms-publish` prints the whole error, stack and all, for a failure it has
no written message for, instead of a one-line message that hides the cause.

## 0.1.1

The first release published by CI, through npm trusted publishing, so it
carries provenance. No code changes.

**Nothing for a site to change.**

## 0.1.0

First release. The block plugin a Billet site installs, and the contract the
site and the `billet-cms` service share.

**New package; no migration, and nothing an existing site has to change.**

### Added

- **The field vocabulary** (`text`, `richText`, `image`, `link`, `list`) and the
  block, slot and page-type builders (`block`, `slot`, `pageType`), each of
  which carries both the Zod schema stored content is validated against and the
  metadata the CMS builds its form from.
- **Publish on deploy** — `bunx billet-cms-publish` reads a site's
  `cms.config.ts` and writes its block types, page types and slots into the
  CMS's `cms_` tables as JSON Schema plus field metadata. It checks the
  contract version first and stops with a clear message when the CMS isn't set
  up or speaks a different version.
- **The site-side readers** (`@alexpricedev/billet-cms/server`): `getSlot`,
  `getPage`/`createCmsPageRoute` (the fallback catch-all, with 301s before
  pages), `listSitemapEntries`, `renderCmsImage` (`<CmsImage>`), and the rich
  text renderer. Reads are cached in memory and re-checked against
  `cms_meta.content_version` at most once a second.
- **Sign-in and the Edit content link** (`@alexpricedev/billet-cms/sign-in`,
  `./handoff`): `handleCmsSignIn` and `createEditContentLink` mint a single-use,
  short-lived token the CMS spends; the two services share the database and
  never a secret.
- **Preview** (`./preview`): `getPreviewAccess` reads the token the CMS put in
  `?cms_preview=`, and `applyPreview` adds the banner and the no-cache headers.
- **Export and pull** (`./cli/pull`, `bunx billet-cms-pull`): fetch a CMS's
  published content with an export token and replace local `cms_` content with
  it. One-way, refuses `NODE_ENV=production`, and images keep the production
  bucket's URLs.

### Notes

- The contract version this release speaks is `0.7.0`. The CMS service and the
  plugin must agree on it; publish checks.
