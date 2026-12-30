# AGENTS.md

Billet CMS, a headless CMS for Billet sites. It is a Bun workspace:

- `app/` — the CMS service. A fork of Billet (ported up to v8.0.1) that runs on `cms.<domain>`
  and shares the site's Postgres database.
- `packages/billet-cms` — the block plugin sites install and the contract both
  sides share (`./contract`).

The spec and the decisions behind it live on the parent ticket, not in this
repo. This file is only the invariants.

## Working agreements

- Run everything through the root scripts: `bun run check`, `bun run test`,
  `bun run build`. They delegate into the workspaces. `bun run dev` starts the
  CMS with the root `.env` passed down with `--env-file`: nothing inside `app/`
  loads it on its own.
- A Conductor workspace gets its own port and its own two databases.
  `.conductor/settings.toml` runs `scripts/workspace.ts provision` on setup and
  `destroy` on archive; it rewrites the root `.env` (`PORT`, `APP_URL`,
  `DATABASE_URL`, `SESSION_COOKIE_NAME`) and `.env.test`'s `DATABASE_URL` with
  names carrying the workspace's slug. Never hardcode a port or a database name
  — read them from the env.
- `app/CLAUDE.md` is Billet's own guidance and still applies inside `app/`
  unless this file says otherwise.
- `app/.github/` came in with the verbatim Billet v5.1.0 copy and is inert:
  GitHub reads workflows, PR templates and dependabot only from the repository
  root, so `.github/` here is what runs.
- Never connect to a database other than the one named in `.env` /
  `.env.test`.
- Reviewers: read `REVIEW.md` first — what failure looks like here, the nit cap,
  paths to skip.

## Invariants

- **Every relation the CMS creates is `cms_`-prefixed** — tables, views,
  sequences, indexes and constraints alike. The CMS shares its database with the
  site's own Billet app, so an unprefixed name is a collision waiting to happen.
  `packages/billet-cms/src/contract/index.ts` is the single source of truth for
  the names.
- **`cms_migrations`, not `migrations`.** The site's app already has a
  `migrations` table.
- **Migrations run at boot**, inside one transaction that first takes a Postgres
  advisory lock, so any number of instances booting at once apply each migration
  exactly once. `runMigrations` in `app/src/server/database/migrate.ts`.
- **`cms_meta` is one row** (`id = 1`): `contract_version` is written by the CMS
  at boot; `content_version` is bumped on publish and polled by the plugin.
- **`cms_identities` is a view the CMS creates only if it is missing, and never
  replaces.** The site owns its definition (the default is the site's admins).
  A site migration that drops or retypes `users.id`, `users.email` or
  `users.role` must `DROP VIEW cms_identities` first — Postgres refuses the
  change while the view depends on the column — and the CMS rebuilds the default
  on its next boot; a site with its own definition recreates it in the same
  migration. `app/src/server/database/identity-view.ts`.
- **The contract version is `CONTRACT_VERSION`** in
  `packages/billet-cms/src/contract`. Bump it whenever stored rows change shape
  in a way an older CMS or site cannot read.
- **The database is the runtime contract, not the source of truth.** Block and
  page definitions live in site code and are published into `cms_` rows on
  deploy; the CMS never imports site code.
- **The CMS has no sign-in of its own; signing in always goes through the
  site.** A signed-out visit to a guarded page is sent to `/sign-in`, which
  redirects to `<SITE_APP_URL><CMS_SIGN_IN_PATH>` — a route the site mounts from
  the plugin (`handleCmsSignIn`, `packages/billet-cms/src/sign-in`).
  `SITE_APP_URL` is required: the CMS cannot sign anyone in without it, so
  `validateEnv` refuses to boot when it is missing or not a valid http(s) URL
  (`utils/env.ts`). That route resolves the site's own signed-in user, checks
  them against `cms_identities`
  (the view over the site's `users`; the default exposes its admins), and, for an
  identity, writes a single-use 60-second token into `cms_handoff_tokens` and
  sends the browser back to the CMS's `/handoff`, which spends it and starts a
  `cms_session`. A site user who is not in the view is refused with a 403 and
  gets no token; someone signed out on the site goes through the site's own login
  (password or magic link — the site's choice) first. **Known limitation:** a
  handoff token names the identity it was minted for, but a browser already
  signed in as a *different* admin is redirected from `/handoff`'s GET to `/cms`
  with its existing session, and the token simply expires unspent. Becoming the
  token's admin therefore needs a direct POST (which does replace the session,
  so the browser silently becomes the second person), and there is deliberately
  no "continue as X" confirmation step. Everyone the CMS can sign in is already
  an admin the site put in `cms_identities`.
  The CMS never inserts into, updates or deletes `users`, and never reads or
  writes password data. There is
  no `cms_users` table (Phase 3 dropped it) and no CMS magic-link sign-in (review
  round 4 removed it). A session stores the site user's id and re-reads the view
  on every request, so a site that removes an account ends the session at the
  next request. There is no CMS account to provision.
- **Four recorded exceptions to server-rendered interaction, and no more.**
  `src/client/components/preview-guard.ts` is the smaller one: Preview mints a
  token for the last *saved* revision, so pressed with unsaved edits on screen
  it shows older words and says nothing about why. The guard marks the form
  dirty on the first edit and, on a Preview pressed while it is dirty, asks
  first and offers the save. It reads no state of its own — a dirty flag, a
  hidden input and a `requestSubmit` — and with JavaScript off Preview posts
  exactly as it always did. It lives outside `cms-form.ts` because that bundle
  has a byte budget (`client/boundaries.test.ts`) and this is page chrome, not
  content serialisation. Two more pieces of page chrome are presentation only
  and not exceptions: `unsaved-status.ts` says "Unsaved changes" in the save
  bar and turns Publish off, because Publish sends the last saved revision, and
  `fold-rows.ts` keeps a folded menu item's line in step with its fields.
  `src/client/page-editor.ts` does the same for a page's blocks and its search
  preview, and opens a folded block that hides a control the editor is sent to;
  it is a bundle of its own because only the page editor needs it.

  The larger one: **the generated CMS form.**
  `src/client/cms-form.ts` is shipped for the block editor and
  the media focal-point picker: rich text is a `contenteditable` editor,
  repeatable lists are added and removed without a round trip, and an image
  field is serialised from the picker's hidden media-id input and the Alt text
  override. A long select (a ref's records, a link's pages) gets a search box
  that filters the options the server rendered beside it and writes the pick
  into the select. The server
  renders the stored document into the page and the script only walks that DOM
  back into a hidden `content` field (and, on a media form, moves the focal
  marker and the previews), so with JavaScript off the form still submits the
  stored content unchanged. Keep it to that: no fetching, no `JSON.parse`, no
  markup built from data — the same rules `client/boundaries.test.ts` enforces.

  The third: **the shared image picker and the Media page's uploader.**
  `src/client/image-picker.ts` backs `components/cms/image-picker.tsx`, the
  picker a page's social image and every block `image` field use. A library the
  editor searches, pages through and uploads into cannot be a plain form: it
  fetches `GET /cms/media/options`, XHRs files to `POST /cms/media` to report
  progress, and builds the grid's tiles from the JSON answer. It talks to those
  two routes and nothing else, builds every node with
  `createElement`/`textContent` (never `innerHTML`), and parses only those
  answers. The server still renders the closed field, the hidden media-id input
  and the dialog skeleton, so with JavaScript off the stored id submits
  unchanged. Inside an `image` field it also compares the width it reports with
  the field's rendered minimum and shows the field's warning line; it writes no
  state of its own beyond that.

  `src/client/upload-shared.ts` is that exception's upload half, shared by the
  picker and the Media page: one XHR to `POST /cms/media`, the CSRF retry and
  the JSON answer.

  `src/client/media-upload.ts` is the Media page's half of the same exception.
  A dropped or chosen file becomes a staged tile with a local preview and its
  own alt box, and nothing is sent until the editor uploads that tile or all of
  them; the tile shows progress, keeps the file and alt text on a refusal, and
  clears itself once its card is in the grid. The Media page's one-file form is
  gone, so like the picker it needs JavaScript, and the template says so. Every
  node is built with `createElement`/`textContent` and it adds no new departure
  of its own — it is the staged-tile state around `upload-shared.ts`.
  `boundaries.test.ts` allows those departures in those files under their own
  byte budgets; keep them there.

  The fourth: **the video upload.** `src/client/video-upload.ts` is loaded only
  by a form with a `video({ upload: true })` field and by the Videos screens. It
  XHRs the raw file to the two upload routes for progress and Cancel, posts
  captions, and swaps a field between a link and an upload. The library itself
  is a server-rendered `<select>`, and the video's id sits in a hidden input that
  `cms-form.ts` serialises, so a stored upload submits unchanged without it.
- **Preview is a token row, not an API.** `cms_preview_tokens` holds a hashed,
  30-minute, single-page token. The CMS mints
  one and opens `<SITE_APP_URL><path>?cms_preview=…`; the plugin
  (`packages/billet-cms/src/preview`, re-exported from `./server`) checks it and,
  for that subject only, renders the newest draft with a Preview banner and
  `Cache-Control: no-store` / `X-Robots-Tag: noindex`. Slots, menus and
  records have no preview: each belongs to no one page, so there is nowhere to
  show its draft (0.9.0 removed `cms_collections.preview_path` and the `record`
  subject; 0.16.0 removed `cms_slots.page`, `cms_slots.preview_path` and the
  `slot` subject; menus never had one). An unknown, expired or missing token
  is the published view; a preview bypasses the `content_version` cache for
  its page only, so the slots and menus on the page stay cached.

  Two things hang off that. The banner names **when the draft was saved**
  (`PreviewAccess.draftSavedAt`, read in the same query as the token), which is
  what lets an editor looking at words they did not type work out why. And a
  save carrying `after=preview` — the preview guard's doing — finishes by
  minting the token and redirecting on to the site rather than returning to the
  form: a save is a navigation, and a `target="_blank"` submitted after one has
  no user gesture behind it, so the tab it would open is blocked. That path
  lands in the same tab on purpose; the banner's "Back to the editor" is the
  way back.
- **Media lives in an S3-compatible bucket, behind `cms_media`.** The CMS
  uploads an image once (JPEG, PNG or WebP, sniffed from its bytes — SVG and
  animated GIF are refused), caps it at 20 MB and 100 megapixels, applies EXIF
  rotation then strips all metadata (GPS included), and stores a WebP plus a
  fallback at every fixed width the source can fill (`MEDIA_WIDTHS`, never an
  upscale). The row keeps the object keys and the public URLs, so the site needs
  no bucket configuration. **The key is the lasting part and the URL follows
  `MEDIA_PUBLIC_BASE_URL`**: at boot and hourly, `updateMediaAddresses`
  (`services/media/addresses.ts`) rebuilds any image or file URL that isn't the
  key under the current setting, and bumps `content_version`. The last instance
  to start decides the address (`cms_meta.media_address`), so an old one still
  running through a deploy can't move media back. It moves only rows
  whose objects are all in this CMS's bucket, because a `cms:pull` copy rightly
  names the source's. Never fix a blocked preview by adding an old domain to
  `img-src`. `image()` guidance (`minWidth`, `aspect`) is enforced
  when content is *saved*, not at upload — the same picture is a hero in one
  block and a thumbnail in another. Alt text is required, a use may override it,
  an image referenced by any **published** page or slot, or named as any page's
  social image (draft or published), cannot be deleted, and publishing a draft
  that names a deleted image is refused with "This image was deleted. Choose
  another." on the block (a save of that draft still succeeds, so the editor can
  pick another). A published **record** counts as a use exactly as a page or a
  slot does.

  Both of those read the **field metadata tree**, through `collectReferences` in
  `services/media/guidance.ts`, and both are only as deep as that walk. It has
  to follow a `list`'s `of` and a `group`'s `fields`, on the item's *value* —
  a list item is a bare value with no key to look itself up by, and getting
  that wrong once meant `image()` inside `list()` collected zero references, so
  neither the guidance nor the deleted-image refusal fired for a gallery.
  `guidance.test.ts` pins every nesting. The delete protection is the one that
  was never affected: it walks stored values (`collectMediaIds`), not metadata.

  The drivers (S3, the sandbox's local disk, the tests' memory store) come
  from `@alexpricedev/billet-storage`; `app/src/server/services/media/storage.ts`
  keeps only the CMS's own choice between them, which refuses uploads rather
  than falling back to disk when no bucket is set.
  The site renders one through `<CmsImage>` (`renderCmsImage`, reading the row
  with `getMedia`). The bucket is configured with `S3_BUCKET`,
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and `MEDIA_PUBLIC_BASE_URL` (plus
  `S3_REGION` / `S3_ENDPOINT` when the provider needs them); uploads are simply
  refused, with a message, until they are set. A site's CSP `img-src` must
  allow the bucket host, and `media-src` too if it plays uploaded videos.

  The MCP `upload_media` tool calls the same `createMedia` with
  `reuseIdentical`: every upload records `cms_media.content_sha256` (the bytes
  as sent), and only that tool answers a match with the existing row
  (`unchanged: true`), under an advisory lock on the hash. The bytes travel as
  base64 in the JSON-RPC call, so `MAX_REQUEST_BODY_BYTES` and the MCP SDK's own
  cap are sized for a base64'd file at the upload cap
  (`utils/request-body.ts`); lowering either silently caps MCP uploads below
  the web's.
- **Files are PDFs, behind `cms_files`, linked by id.** A table of their own
  (migration `031`), not rows in `cms_media`, whose columns are all about a
  picture. An upload is sniffed for `%PDF-` (the name and the browser's type
  are never trusted), capped at `MAX_FILE_UPLOAD_BYTES` (25 MB), and stored
  byte for byte at `files/<id>/<version>/<slug>.pdf` in the media bucket.
  Identical bytes always answer with the file that holds them, from the web or
  MCP, under an advisory lock on the hash. Content never stores a file's URL:
  a link field is `{type: "file", fileId}`, a rich text link mark carries
  `attrs.fileId` (drawn in the editor as `#cms-file-<id>`,
  `FILE_LINK_PREFIX` in `shared/protocol.ts`), and a menu item links the same
  way. The package's readers resolve the id when they read (`resolveFileLinks`
  in the page, slot and record readers, `resolveLink`, `getMenu`), so a
  replace — new bytes, `version` + 1, a new key, the old object deleted after
  the commit — moves every link at once with nothing republished, and a delete
  turns each link into its words. Every file write bumps `content_version`.
  Usage (`getFileUsage`) is computed live with `jsonb_path_exists` over the
  published and newest-draft revisions of pages, slots, records and menus; a
  delete is refused while it finds any, unless the caller confirms (the web's
  "Delete anyway", which posts how many uses it showed, or MCP `force`).
  Links to files are not checked on save, as page links aren't.
- **Collections are definitions; records are content.** A site declares
  `collection()`s in code and publishes them into `cms_collections`, as it does
  block and page types; the CMS never creates or edits one. Each record is a
  `cms_records` row (a stable id, a `position` for manual order, a `title`
  copied from the collection's title field on save) pointing at its published
  revision in `cms_revisions` (`target_type = 'record'`), drafted and
  published on its own. A collection the site stops declaring keeps its records
  but refuses edits. Creating a record or moving one takes
  `pg_advisory_xact_lock(hashtext('cms_records:' || name))`, so two creates
  never share a position. `services/content/records.ts`.
- **Menus are definitions; their trees are content.** A site declares
  `menu(name, { label, help, depth, max })` and publishes it into `cms_menus`
  (migration `030`, contract `0.19.0`) the way it publishes a slot: in
  declaration order, and marked `removed_at`, never deleted, when a deploy
  stops declaring it — its content is kept but refuses edits. The tree is a
  revision (`target_type = 'menu'`) holding `{ items }`: page links by id, URL
  links and label-only headings with children, each with an optional
  `description` on a menu declared with `descriptions: true` (migration `033`,
  contract `0.23.0`). A save is checked against the stored `depth`, `max_items`
  and `descriptions` with the plugin's own `menuContentSchema`, and
  draft, publish, history and restore follow the slot's rules
  (`services/content/menus.ts`). The editor (**Menus** in the sidebar) is a
  plain form: it posts the tree as a flat list of rows with a level, and the
  row buttons (add, remove, move, indent, outdent) post back and re-render
  without saving (`services/content/menu-rows.ts`), so it needs no client
  script and is not a fourth exception. Each row is a `<details>`: a closed
  row's fields still post, so folding never changes a save. The site's `getMenu` resolves page
  links on read and drops a dead one with its children; it validates against
  `MAX_MENU_DEPTH` rather than the declared depth, so a deploy that tightens a
  limit never takes a published menu off the site. Export and pull carry
  `cms_menus` and their published revisions.
- **A `ref` is checked on write and forgiven on read.** A save refuses an id
  that names no record in the ref's collection, except ids the revision being
  replaced already held (so deleting a record never makes its pickers
  unsaveable), and a publish refuses a ref to a collection the publish doesn't
  declare. The site's `getRecords` drops a deleted or unpublished record rather
  than failing the page. `services/content/refs.ts` walks refs through a list's
  `of` and a group's `fields`, like the image guidance walk.
- **Tags are content, kept in `cms_tags`; a `tag` field stores their ids.**
  One set every collection shares, managed on the Tags screen and the MCP tag
  tools through `services/content/tags.ts`, with no draft: every write bumps
  `content_version`, because the site filters records by slug and a rename or
  delete changes what a filter matches. A save checks tag ids the way it checks
  refs (`refs.ts` collects both; a tag use carries `TAG_OPTIONS_KEY` where a ref
  carries its collection), and the pickers get the tags under that same key in
  `RecordOptions`. On the site, `field-query.ts` turns a slug (or an id) into
  the matching ids inside the query, and an unknown tag matches nothing — never
  `@> '[]'`, which matches everything.
- **A page's settings are drafted with its content.** A save writes
  `settings` (page type, title, SEO description, social image) into the page's
  revision; the `cms_pages` columns are what the site serves, and Publish copies
  the revision's onto them. Only a never-published page's save writes the
  columns. Read a page to edit through `withDraftSettings`, never the row alone,
  or the next save drops what was drafted. A revision from before 0.26.0 has no
  `settings` and leaves the columns as they are. The URL's draft is
  `cms_pages.draft_url`.
- **A draft waits for Publish when its newest revision isn't the live one**, or
  when a page has a `draft_url` (an address change alone writes no revision).
  `services/content/pending-targets.ts` holds that rule for every kind, for the
  Drafts page and its sidebar count; a target with no revision, or one the site
  no longer declares (for a page, its type), isn't waiting. The count is read on every signed-in
  request, so keep that query to index lookups. An unpublished record has no
  published revision either, so it can't be told from one that was never live.
- **A save says which app made it.** `cms_revisions.connector` is the connected
  app's name, or `NULL` when a person saved in the CMS; `created_by` is the person
  either way. `mcpHandler` names the app once (`savingThrough` in
  `services/content/save-source.ts`) and `createRevision` reads it, so every
  revision must be written through `createRevision`.
- **A drafts-only MCP connection must not be able to change the live site.**
  `mcp/scopes.ts` lists every tool as `read`, `draft` or `live`, and a
  `content:draft` grant gets the first two. An unlisted tool is refused. A new
  tool, or a save that starts to write something the site reads, has to be
  weighed there; `services/content/live-effect.ts` covers the one save that
  already can (a page that isn't live writes its address and type at once).
- **Page fields live in the page's revision**, as `{ blocks, fields }`. A page
  type's `fields` are validated like one more block whose issue paths start at
  `fields.`, and a value for a field a deploy removed is carried by a save.
  Every place that rebuilds a page's content must keep `fields`: `asPageContent`
  does, and `carryUnavailableBlocks` merges the removed ones back.
- **The site's record and page queries bind every value and every field name.**
  `packages/billet-cms/src/server/field-query.ts` builds them, and a JSON value
  is cast `::text::jsonb`, never `::jsonb`: Bun JSON-encodes a string bound at a
  jsonb parameter, so `'["wales"]'` would arrive as a jsonb string and match
  nothing. Dates compare as text with `COLLATE "C"`, which is why a stored date
  is fixed-width wall-clock text with no zone.
- **A video is a stored provider and id, never a URL.** `video()` records
  `{provider: "youtube" | "vimeo", id, title}` (or `"upload"`, below), and the title is required and
  capped like alt text. The form posts the pasted link; `normaliseVideoContent`
  in `fields/video.ts` parses it before validation at every write path — slot
  and page drafts and the MCP tools — walking the metadata tree through a
  list's `of` and a group's `fields`, the same walk the image guidance uses.
  Only the provider's fixed embed origin is ever built (`videoEmbedUrl`). The
  site renders the stored value with `renderCmsVideo` (exported from
  `../server`), which returns the 16:9 player or `""` for a value that does not
  fit the schema. A site's CSP `frame-src` must allow
  `https://www.youtube-nocookie.com` and `https://player.vimeo.com`; the CMS's
  own headers allow the same two so the editor sees the saved video in the
  form.
- **Uploaded videos are opt-in per field, behind `cms_videos`.**
  `video({ upload: true })` also takes `{provider: "upload", id, title}`. It is
  off by default and has types of its own (`AnyVideoValue`), so a site that
  can't play uploads is never handed one. Migration `036` adds the table. The
  rules live in `services/videos/`: the MP4 is read from its bytes (`mp4.ts`),
  H.264 with AAC or no audio only, at most `MAX_VIDEO_UPLOAD_BYTES` (100 MB),
  with the `moov` box moved to the front. A stored video is
  `videos/<id>/<version>/<slug>.mp4`; identical bytes answer with the video that
  holds them, and a replace works like a file's. One captions track belongs to
  the video, not to the place that uses it, and is live at once. Every save and
  publish refuses an upload id that isn't in the library
  (`missingVideoIssues`); the site reads a deleted one as no video.
- **A CMS takes uploads only with `VIDEO_UPLOADS_ENABLED=true`.** Without it
  (`services/videos/config.ts`) the Videos screen, its routes, the upload
  control and the MCP video tools are gone, whatever the fields say. Links are
  unaffected. Stored uploads keep playing, and the form posts a saved one back
  (`data-video-kept-id`) so an unrelated save can't drop it.
- **A video is never held in memory, and only its routes take a large body.**
  `Bun.serve` has one `maxRequestBodySize`, sized for a video. `limitBodies`
  (`utils/body-limit.ts`) wraps every other route at `MAX_REQUEST_BODY_BYTES`;
  `videoUploadRoutes` is mounted outside it in `main.ts`. Those routes check the
  session, then the CSRF header, and only then stream the body to a temporary
  file, which is always removed. Add a route to the main table, not to
  `videoUploadRoutes`. MCP can list videos and set one, never upload one.
- **The sandbox and fixtures are dev-only.** The loader is the one thing besides the
  e2e suite that writes the site's `users`. `bun run sandbox`, `bun run fixtures` and
  `scripts/persona-session.ts` load Northwind Studio's people and content onto a
  local database, which means truncating the fixture site's `users` as well as the
  CMS's `cms_` content tables. Each refuses under `NODE_ENV=production` and
  unless the `DATABASE_URL` host is `localhost`, `127.0.0.1` or `::1`
  (`FIXTURES_ALLOW_REMOTE=1` overrides the host check), and runs that check
  *before* importing anything that opens a database pool
  (`scripts/sandbox-guard.ts`). Never run the loader against a real site's
  database. `MEDIA_LOCAL_DIR` is the same kind of seam: a local-disk media store
  for dev and tests, ignored in production. `runbooks/SANDBOX.md` has the commands,
  the personas and the fixture-to-story map.

## Porting Billet upgrades

`app/` was landed as Billet v5.1.0 verbatim and then stripped and renamed, and
has since been ported to v8.0.1.
`app/.billet-version` records which upstream release the tree came from — never
rename, strip or delete it, and bump it only when porting an upstream release
(D9).

To port an upstream release, diff against the tag and apply the changes on top
of this fork. The strip and the renames are the things that will conflict:

**Removed from upstream.** Todos (the demo resource); organisations and teams
(`organizations`, `organization_members`, `organization_invites`, `invites.ts`,
`teams-mode.ts`, the `/team` and `/invites` surfaces); password auth
(`passwords.ts`, password reset, `AUTH_MODE`); the user admin dashboard
(`/admin`, `middleware/admin.ts`); the seed script; Husky hooks; `scripts/qa-session.ts`;
the `csrfTokens` helper (`utils/csrf-tokens.ts`); the email-verification
banner and flow; `templates/accept-invite.tsx`. The CMS
itself then lost its own sign-in: the magic-link login (`/login`,
`/auth/callback`, the email service and its Resend provider, the captcha and
honeypot that guarded the form) is gone, and sign-in goes through the site —
see the invariant above. A later port also has to drop the starter **Forms
demo** that shipped on top of the fork: the `/forms` route,
`controllers/app/forms.tsx`, `templates/forms.tsx`, `client/pages/forms.ts` and
`forms.css` are all gone. It was a public, CSRF-protected POST endpoint the CMS
never needed, and nothing links to it. `components/form-field.tsx`,
`utils/form-action.ts`, `utils/form-data.ts` and `form-field.css` stay even
though nothing imports them: they are unused upstream helpers kept so a future
port diffs cleanly, not part of the demo page.

**Not taken from v6 to v8.** The v6 design system came *from* this CMS, so in
`src/client/*.css` and the shared components (`flash`, `page-header`, `nav`) the
fork's version wins; take only a real bug fix. The CMS keeps its own server-side
theme (`cms_user_preferences`), so upstream's theme toggle, `THEME_INIT_SCRIPT`
and its CSP hash are out, and `script-src` stays `'self'`. Also out: dev sign-in
links (`dev-login`), `next-path`, upstream's fixtures and personas, `DESIGN.md` /
`REVIEW.md` / `HEADLESS.md` (the root has its own), the git hooks, the `ws`
worktree commands, the rule that only `base.css` may style a `select`, and the
removal of `app/.railway`, which this fork still deploys with. `migrate.ts` stays
the fork's: every pending migration in one advisory-locked transaction, where
upstream has one transaction each. `services/bundles.ts` and `services/jobs.ts`
are upstream's modules with the CMS's own entries in the lists.

**Never change the session cookie name.** `SESSION_COOKIE_NAME` defaults to
`cms_session` in every environment (`services/sessions.ts`). Upstream has used
`__Host-session_id` in production as of v8 and warns at boot about a name
without the prefix; take neither. Renaming the cookie signs every editor out on
deploy. Upstream's tests and docs for it stay out too.

**Moved to the repository root.** `scripts/workspace.ts` and
`.conductor/settings.toml` arrived inside `app/` with the upstream copy and are
gone from there: Conductor reads `.conductor/` from the repository root only,
and the env files this repository provisions are the root `.env` and
`.env.test`, not an `app/.env` that does not exist. When porting a later
upstream release, apply its changes to both files at the root rather than
restoring the `app/` copies.

**Renamed to `cms_`.** `users` → `cms_users`, `sessions` → `cms_sessions`,
`user_tokens` → `cms_user_tokens`, `migrations` → `cms_migrations`. Indexes
carry the prefix first and end in `_idx`: `idx_sessions_user_id` →
`cms_sessions_user_id_idx`, and so on. The prefix has to come first so a
relation the CMS owns is recognisable in a list of `pg_class` names, and the
trailing `_idx` matches the site's own Billet app rather than an `idx_` prefix.
The migration files were rewritten against the new names and now also create
`cms_meta`; upstream migrations that add the removed columns do not apply.

**Kept, but on a renamed table.** `cms_users` was created by the
verbatim-copy milestone and dropped by migration `009_identities_and_handoff.ts`:
sign-in now reads the site's own accounts through `cms_identities`,
`cms_sessions.user_id` and `cms_user_tokens.user_id` name an identity, and there
is no foreign key because the view's rows belong to the site. `cms_user_tokens`
is the magic-link token table the fork inherited; the CMS's own magic-link
sign-in is gone (review round 4), so nothing writes it now, but it is left in
place as migration history rather than dropped. When porting an upstream
release, the sign-in service (`services/auth.ts`) will conflict where upstream
reads `cms_users` and mints magic links; this fork keeps only the identity
lookup and session helper, and sign-in goes through the plugin's handoff route.
