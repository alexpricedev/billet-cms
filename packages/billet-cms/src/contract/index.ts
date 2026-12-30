/**
 * The contract between the CMS service and a site's Billet app.
 *
 * Both sides import this module. It is the single source of truth for the
 * version they must agree on, the names of the tables the CMS owns, the keys
 * stored in `cms_meta`, and the shape definitions take once the site publishes
 * them into the database.
 *
 * The database is the runtime contract, not the source of truth: block and
 * page definitions live in site code and are published into rows on deploy.
 * This module only fixes the parts both services must agree on before that
 * happens.
 */
import { createHash } from "node:crypto";

/**
 * The contract version the CMS writes into `cms_meta.contract_version` and the
 * site's publish step checks before it writes anything.
 *
 * Bump this whenever the stored rows change shape in a way an older site or CMS
 * cannot read. Phase 2 added the publish-time check, the field vocabulary and
 * the definition tables; it moved the stored field metadata from a flat list to
 * a tree, so a Phase 1 CMS cannot read a Phase 2 publish. Phase 3 adds the
 * revisions a CMS save writes, the published-revision pointer on `cms_slots`
 * and the single-use handoff tokens a site mints for the Edit content link and
 * CMS sign-in, and drops `cms_users` — sign-in now reads the site's own accounts through
 * `cms_identities` — so an older CMS cannot read a Phase 3 database. Phase 5 adds
 * `cms_pages` (the pages an editor creates against a page type) and `cms_redirects`
 * (the 301s a URL change writes), so the site's catch-all and the plugin's page
 * reader need both before they can serve a page at its URL. Phase 6 adds
 * `cms_preview_tokens` (the short-lived, single-subject tokens the CMS mints and
 * the plugin checks to render drafts) and `cms_slots.preview_path` (the site page
 * a slot lived on until 0.18.0, so the CMS's Preview button opened it), so an older
 * CMS cannot mint or read a preview. Phase 7 adds `cms_media` (the uploads an
 * editor reuses, with their renditions and focal point) and its stored variant
 * shape, so a site that reads an image through the plugin needs both before it
 * can render one. Phase 8 adds `cms_export_tokens` (the admin-created,
 * export-only credentials `cms:pull` presents) and `cms_audit` (the append-only
 * record of what was created, revoked and exported), and fixes the export
 * document a pull replaces local content with. Phase 9 adds the `group` field
 * kind and `FieldMetadata.fields`, so a block can declare a nested object and a
 * list can repeat one; an older CMS reading a published `group` has no control
 * to render it with, and an older site reading content written against one
 * cannot validate the nesting. Phase 9 adds an optional `title` to a link
 * value, the hover text an editor sees as "Hover text": both link branches are
 * strict, so an older CMS or site rejects a link that carries one. Phase 10
 * replaces `cms_pages.social_image` (a pasted URL) with `social_image_id`, a
 * reference into `cms_media`: a page row read or written by an older version
 * names a column that no longer exists, so both sides must move together.
 * Phase 11 adds a required `label` to a block type's stored document (and to
 * `cms_block_types`, which the CMS reads it from): an older site publishes
 * documents without one, and the CMS has no human name to show for its blocks,
 * so both sides must move together. A label-only change also moves the schema
 * hash, so a redeploy that renames a block re-publishes it. Phase 12 adds
 * `cms_page_sections` (the URL-pattern sections a site's `sections` declares,
 * which the Pages list groups pages under): the publish step writes them, so a
 * site that declares sections needs a CMS with the table, and an older CMS
 * cannot store what the newer site publishes. Phase 13 adds the `video` field
 * kind and its stored `{ provider, id, title }` value: an older CMS reading a
 * published `video` has no control to render it with, and an older site cannot
 * validate content written against one, so both sides must move together.
 * Phase 14 adds collections: `cms_collections` and `cms_records`, the `record`
 * revision and preview subject, the `date`, `number`, `boolean`, `select` and
 * `ref` field kinds, and a page type's typed `fields`, stored in a page's
 * revision beside `blocks`. An older CMS has no table to publish collections
 * into and no control for the new kinds; an older site cannot validate content
 * written with them. The export document moves to version 2 to carry records.
 * 0.15.0 takes record preview back out: a collection is data that many pages
 * render in many ways, so it names no page. `cms_collections` loses
 * `preview_path`, and `record` is no longer a preview subject — a site still
 * passing `previewPath` to `collection()` or `preview` to a record read no
 * longer compiles, and a 0.14 CMS would publish into a column that is gone.
 * 0.16.0 adds tags: `cms_tags`, one set of labels editors keep in the CMS and
 * every collection shares, and the `tag` field kind that stores their ids. An
 * older CMS has no table to keep them in and no control for the kind; an older
 * site cannot validate content written with one or filter on it.
 * 0.17.0 nests pages by URL. `cms_page_types` gains `children` (which page
 * types may sit under a page, and in what order), `cms_pages` gains
 * `position` (the order editors set by hand), and `cms_slots` gains `position`
 * (the slot's place in the site's config). An older CMS has none of the
 * columns this publish writes, and an older site cannot read `under`.
 * 0.18.0 unpins slots from pages. `cms_slots` loses `page` and `preview_path`,
 * and `slot` is no longer a preview subject: a slot is content the site reads
 * wherever it needs it, so no one page lists or previews it. A site still
 * passing `page` or `previewPath` to `slot()`, or `preview` to `getSlot`, no
 * longer compiles, and an older site would publish into columns that are gone.
 * 0.19.0 adds menus: `cms_menus` (what a site's `menu()` declarations publish:
 * the name, label, help, depth and item cap) and the `menu` revision target,
 * whose content is the `{ items }` tree an editor builds. Like a slot, a menu
 * has no preview. An older CMS has no table to publish menus into, and an
 * older site cannot read one.
 * 0.20.0 adds files: `cms_files` (the PDFs editors upload, each with a display
 * name, its current object key and public URL, and a version a replace
 * increments), and a third kind of link, `{ type: "file", fileId }`, in a
 * `link()` value, a menu item and a rich text link mark (`attrs.fileId`, with
 * no `href`). An older CMS has no table to keep files in; an older site's
 * published schemas refuse a file link, and its readers cannot resolve one.
 * 0.21.0 adds `cms_sidebar_links`: the links to the site's own screens a
 * site's `sidebarLinks` declare, which the CMS lists in its sidebar's Site
 * group. The publish step writes the table, so an older CMS has nowhere to
 * store what a newer site publishes.
 * 0.23.0 adds menu item descriptions: `cms_menus.descriptions` (whether a
 * site's `menu()` declared them) and `description` on a menu item. An older
 * CMS has no column for the publish step to write, and an older site's reader
 * refuses a menu holding a description and draws it empty.
 * 0.24.0 adds uploaded videos: `cms_videos` (the MP4s editors upload, each with
 * its size, length, captions, current object key and public URL), and a third
 * kind of video value, `{ provider: "upload", id, title }`, which only a
 * `video({ upload: true })` field takes. An older CMS has no table to keep
 * videos in and no control that offers one; an older site has no way to turn
 * the id into something a page can play. The export document moves to version 6
 * to carry the videos.
 */
export const CONTRACT_VERSION = "0.24.0";

/**
 * Every relation the CMS creates is prefixed with this, so a CMS instance can
 * share a database with the site it serves without either one clashing with the
 * other's tables, sequences, indexes or constraints.
 */
export const TABLE_PREFIX = "cms_";

/**
 * The path on the **site** that starts a CMS sign-in.
 *
 * The CMS has no sign-in of its own: a signed-out visit is sent to
 * `<SITE_APP_URL>${CMS_SIGN_IN_PATH}`, a route the site mounts from the plugin
 * (`handleCmsSignIn`). That route mints a single-use handoff token and sends the
 * browser back to the CMS, which spends it — the same mechanism as the Edit
 * content link, and no shared secret between the two services. Fixing the path
 * here is what lets both sides agree on it without importing each other.
 */
export const CMS_SIGN_IN_PATH = "/cms/sign-in";

/**
 * The query parameter the CMS puts a preview token in, and the plugin reads.
 *
 * The token is what turns a normal published read into a draft read on the
 * *site*, so the parameter is part of the contract: the CMS builds the URL, the
 * plugin parses it, and neither imports the other.
 */
export const PREVIEW_QUERY_PARAM = "cms_preview";

/** How long a preview token lives: about half an hour. */
export const PREVIEW_TOKEN_TTL_SECONDS = 30 * 60;

/**
 * The fixed widths the CMS generates for every upload, in pixels (Phase 7).
 *
 * Never an upscale: a width wider than the source is skipped, and the source
 * width itself is added when it sits above the widest fixed one, so the largest
 * rendition is always the source's own size. The site's `<CmsImage>` builds a
 * `srcset` from whatever variants the row carries, so both sides agree on the
 * ladder without either importing the other.
 */
export const MEDIA_WIDTHS = [480, 960, 1600, 2400] as const;

/** The largest upload the CMS accepts, in bytes — about 20 MB. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/**
 * The most pixels the CMS will decode.
 *
 * The source's dimensions are read from its header before Sharp touches it, so
 * a decompression bomb — a small file that expands to an enormous bitmap — is
 * refused before it can allocate that memory. 100 MP is far above any real
 * photograph and far below what would exhaust a container.
 */
export const MAX_UPLOAD_PIXELS = 100_000_000;

/**
 * The source types the CMS accepts.
 *
 * SVG is refused: it can carry scripts, and serving one from the bucket would
 * be stored XSS on a page that embedded it. GIF is refused too, animated or
 * not — it is not in the accepted set, and an animated GIF would be flattened
 * to a single frame by the conversion anyway.
 */
export const ALLOWED_UPLOAD_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type AllowedUploadType = (typeof ALLOWED_UPLOAD_TYPES)[number];

/**
 * The largest file (a PDF) the CMS accepts, in bytes — 25 MB.
 *
 * Separate from the image cap because a file is stored as sent, with nothing
 * decoded: the cap is about the bucket and the request, not a decoder's
 * memory, and a long report runs larger than a photograph.
 */
export const MAX_FILE_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * The one type of file the CMS stores. It is read from the bytes (`%PDF-`),
 * never from the browser's claim or the file's extension.
 */
export const FILE_CONTENT_TYPE = "application/pdf";

/** The longest display name a file or a video may have, in characters. */
export const MAX_FILE_NAME_LENGTH = 200;

/**
 * The largest video the CMS accepts, in bytes — 100 MB.
 *
 * A minute of good 1080p is usually well under it. The CMS never holds a video
 * in memory, so this is about the bucket and a visitor's connection.
 */
export const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024;

/**
 * The one type of video the CMS stores: an MP4 holding H.264 video and AAC
 * audio, or no audio. Read from the bytes, never from the browser's claim or
 * the file's extension.
 */
export const VIDEO_CONTENT_TYPE = "video/mp4";

/** The largest captions file the CMS accepts, in bytes — 1 MB. */
export const MAX_CAPTIONS_UPLOAD_BYTES = 1024 * 1024;

/** The one type of captions the CMS stores: WebVTT, read from the bytes. */
export const CAPTIONS_CONTENT_TYPE = "text/vtt; charset=utf-8";

/**
 * The longest alt text the CMS stores or accepts, in characters.
 *
 * This is the shared cap for both places alt text lives: the upload's own alt
 * on `cms_media` (`services/media`), and the per-use override an `image()`
 * value may carry (`alt` on the field's stored value). Alt text describes one
 * image for a screen reader; a good description is a sentence, and anything
 * past a few hundred characters has stopped being one. The cap is generous
 * enough never to bite real copy and small enough that a post can't stuff an
 * unbounded string into every page that renders the image.
 *
 * It reaches the content side through the vocabulary: `image()` compiles the
 * override to `maxLength` in the published JSON Schema, so the CMS refuses an
 * over-long value at save time with the same limit the site's own schema
 * enforces. Both sides importing the constant is what keeps them equal.
 */
export const MAX_ALT_LENGTH = 1000;

/** The focal point a new upload starts at: the centre. */
export const DEFAULT_FOCAL_POINT = { x: 0.5, y: 0.5 } as const;

/** Where the focal point sits on the image, each axis a fraction from 0 to 1. */
export interface FocalPoint {
  x: number;
  y: number;
}

/**
 * One rendition of an upload, as stored on `cms_media.variants`.
 *
 * `key` is the object key the CMS deletes; `url` is the public URL `<CmsImage>`
 * renders. Both are stored rather than derived so the site needs no bucket
 * configuration and an export carries working URLs. The CMS rebuilds the URLs
 * from the keys when its public media address changes, so read them from the
 * row and never keep a copy.
 */
export interface MediaVariant {
  width: number;
  height: number;
  /** Object key of the WebP rendition. */
  webpKey: string;
  /** Public URL of the WebP rendition. */
  webpUrl: string;
  /** Object key of the fallback rendition (JPEG, or PNG for a PNG source). */
  fallbackKey: string;
  /** Public URL of the fallback rendition. */
  fallbackUrl: string;
}

/**
 * Every table and view the CMS owns.
 *
 * `identities` is a view, not a table: the CMS does not own user accounts. The
 * default definition reads the site's own `users` table and the CMS creates it
 * only when it is missing, so a site can replace it with one that exposes
 * editor roles. Sign-in and every session read through it; there is no
 * `cms_users` table (Phase 3 dropped it).
 *
 * `user_preferences` holds what an editor chose for themselves — today the
 * `theme` (Light, Dark or System), saved on the account page and rendered into
 * every signed-in page. One row per identity, created on the first save; no
 * row means the `system` default.
 *
 * `block_types`, `page_types`, `slots` and `page_sections` hold what a site's
 * deploy publishes: the JSON Schema and field metadata the CMS builds its forms
 * from, the page type rules (allowed blocks, required blocks, limits), and the
 * URL-pattern sections the Pages list groups pages under.
 *
 * `revisions` is where every save lands: one immutable row per draft, keyed by
 * the page or slot it belongs to. `handoff_tokens` carries the single-use
 * tokens a site mints, written by the plugin and spent by the CMS — the Edit
 * content link and the CMS sign-in route both use it, so the CMS can hand a
 * signed-in site admin a session without a shared secret. `user_tokens` is
 * migration history: the CMS's own magic-link sign-in was removed, so nothing
 * writes it, but it is left in place rather than dropped.
 *
 * `pages` is the CMS's own content: one row per page an editor created against
 * a page type, with its settings (URL, title, SEO description, social image)
 * and a pointer at the published revision. `redirects` is what a page's URL
 * change writes — the old path points at the page id, so it survives a second
 * rename and the site's catch-all answers it before it looks for a page.
 *
 * `preview_tokens` is the other half of Preview: the CMS mints a short-lived,
 * single-subject token (one page or one slot) and opens the site with it in the
 * query string; the plugin reads the row to decide whether to render drafts. It
 * is never listed, revoked row by row or single-use — it expires after half an
 * hour and a sweep deletes it.
 *
 * `media` is the uploads library: one row per stored image, carrying its size,
 * its renditions and its focal point. An `image()` field stores only a
 * `mediaId`, so the site reads the row through the plugin's `<CmsImage>` and
 * gets the picture's dimensions, `srcset` and `object-position` back.
 *
 * `export_tokens` holds the admin-created credentials `cms:pull` presents to
 * `GET /export`: hashed, export-only (there is no other scope) and revocable.
 * `audit` is the append-only record of them — created, revoked and read — kept
 * so an operator can see who pulled content and when.
 *
 * `collections` holds what a deploy publishes for each `collection()` (its
 * schema, field metadata, title field and default order), and `records` is one
 * row per record in one: its manual position, a copy of its title and a
 * pointer at its published revision. A record's content is a revision with
 * `target_type = 'record'`, drafted and published like a slot's.
 *
 * `menus` holds what a deploy publishes for each `menu()` (its label, help,
 * depth and item cap, in declaration order) and a pointer at its published
 * revision. A menu's content is a revision with `target_type = 'menu'`.
 *
 * `files` is the files library: one row per uploaded PDF, with its display
 * name, the name it was uploaded as, and the object key and public URL of its
 * current bytes. A link stores only the file's id, so a replace (new bytes, a
 * new key, the same id) moves every link to the new URL without touching a
 * revision.
 *
 * `videos` is the video library: one row per uploaded MP4, with its display
 * name, its size and length, the object key and public URL of its current bytes,
 * and those of its captions when it has any. An uploaded `video()` value stores
 * only the row's id, for the same reason a link stores a file's.
 *
 * `sidebar_links` holds what a deploy publishes for `sidebarLinks`: one row per
 * link, in declaration order, with its label, its site path and its icon. A
 * link has no content and nothing points at it, so a publish that changes the
 * list replaces every row rather than marking any removed.
 */
export const TABLES = {
  migrations: "cms_migrations",
  meta: "cms_meta",
  sessions: "cms_sessions",
  userTokens: "cms_user_tokens",
  identities: "cms_identities",
  userPreferences: "cms_user_preferences",
  blockTypes: "cms_block_types",
  pageTypes: "cms_page_types",
  slots: "cms_slots",
  pageSections: "cms_page_sections",
  revisions: "cms_revisions",
  handoffTokens: "cms_handoff_tokens",
  pages: "cms_pages",
  redirects: "cms_redirects",
  previewTokens: "cms_preview_tokens",
  media: "cms_media",
  exportTokens: "cms_export_tokens",
  audit: "cms_audit",
  collections: "cms_collections",
  records: "cms_records",
  tags: "cms_tags",
  menus: "cms_menus",
  files: "cms_files",
  videos: "cms_videos",
  sidebarLinks: "cms_sidebar_links",
} as const;

export type TableName = (typeof TABLES)[keyof typeof TABLES];

/**
 * The keys the CMS keeps in `cms_meta`.
 *
 * `cms_meta` is exactly one row, `id = 1`, enforced by the table's primary key
 * and its `CHECK (id = 1)`. Migration 004 creates the table; the row itself is
 * upserted by the CMS at boot in `syncContractVersion`
 * (`app/src/server/database/migrate.ts`), which is also the only writer of
 * `contract_version`. The site's publish step reads that value and refuses to
 * write against a CMS it can't read, so the row must exist for a site to deploy.
 *
 * `media_address` is the CMS's own note of where it serves media, so instances
 * on different settings don't undo each other. Nothing outside the CMS reads it.
 *
 * `content_version` is the counter the site's plugin polls: it drops its
 * in-memory cache when the value moves, so a content change reaches a live site
 * within about a second instead of waiting for a TTL. It is bumped whenever
 * *published* content changes, and only then — a draft save leaves it alone.
 * Who bumps it:
 *
 * - the plugin's CLI — `billet-cms-publish` or `cms:pull` — when it changes a
 *   definition (a block, page type or slot), which changes what the site
 *   renders;
 * - the CMS, on a page or slot publish, a page create / rename / settings change
 *   / delete, a media alt-text or focal-point edit, a tag create, edit or
 *   delete, a file or video upload, replace, rename or delete, a change to a
 *   video's captions, and a move of saved media to a new address.
 */
export const META_KEYS = {
  contractVersion: "contract_version",
  contentVersion: "content_version",
} as const;

export type MetaKey = (typeof META_KEYS)[keyof typeof META_KEYS];

/**
 * True when `name` is a relation the CMS owns.
 *
 * Every relation the CMS creates carries the prefix, so the prefix alone is the
 * test; `TABLES` is kept only as the published list of what exists today.
 */
export const isCmsRelation = (name: string): boolean =>
  name.startsWith(TABLE_PREFIX);

/**
 * How a published definition is stored.
 *
 * The site's deploy publishes block types, slots and page types as a Zod
 * schema flattened to JSON Schema plus per-field metadata (labels, help text,
 * limits, image guidance). `format` identifies the document and `version` is
 * the format's own version, so a document written by an older publish can be
 * recognised and either read or flagged.
 */
export const STORED_SCHEMA_FORMAT = "billet-cms/schema";

export const STORED_SCHEMA_FORMAT_VERSION = 2;

/**
 * The shape of a tag's slug: lower-case words joined by hyphens, as a site
 * names one in `listRecords(…, { where: { tags: "planning" } })`. The CMS
 * refuses any other on create and edit.
 */
export const TAG_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The longest slug and label a tag may have. */
export const MAX_TAG_SLUG_LENGTH = 60;
export const MAX_TAG_LABEL_LENGTH = 60;

/**
 * The icons a sidebar link may name, each one the CMS draws (its `icons.tsx`
 * holds the same Lucide names). A site picks from these rather than shipping
 * an icon of its own: the CMS never renders site markup.
 */
export const SIDEBAR_LINK_ICONS = [
  "link",
  "external-link",
  "globe",
  "house",
  "file-text",
  "users",
  "user",
  "settings",
  "chart-column",
  "inbox",
  "mail",
  "calendar",
  "circle-help",
] as const;

export type SidebarLinkIcon = (typeof SIDEBAR_LINK_ICONS)[number];

/** The icon a sidebar link gets when its declaration names none. */
export const DEFAULT_SIDEBAR_LINK_ICON: SidebarLinkIcon = "link";

/** The most links a site may add to the sidebar. */
export const MAX_SIDEBAR_LINKS = 8;

/** The longest label a sidebar link may carry, in characters. */
export const MAX_SIDEBAR_LINK_LABEL_LENGTH = 40;

/** A `cms_sidebar_links` row, as the CMS reads it. */
export interface StoredSidebarLink {
  label: string;
  /** A site path, starting with one `/`; the CMS resolves it against the site. */
  href: string;
  icon: SidebarLinkIcon;
}

/** The vocabulary kind of a field, used to pick the CMS's form control. */
export type FieldKind =
  | "text"
  | "richText"
  | "image"
  | "video"
  | "link"
  | "list"
  | "group"
  | "date"
  | "number"
  | "boolean"
  | "select"
  | "ref"
  | "tag";

/** One choice a `select` field offers: the stored value and the editor's label. */
export interface SelectOption {
  value: string;
  label: string;
}

/** Upload guidance for an image field, checked by the CMS when an editor uploads. */
export interface ImageGuidance {
  /** The smallest source width the field accepts, in pixels. */
  minWidth?: number;
  /** The preferred aspect ratio, e.g. `"16:9"`. */
  aspect?: string;
}

/**
 * Guidance attached to one field, rendered by the CMS when it builds a form.
 *
 * This is the "field metadata tree": a `list` carries the metadata of its item
 * under `of` and a `group` carries its children under `fields`, so a form can
 * render a repeatable or nested control without the CMS ever importing site
 * code. Anything that walks the tree has to follow both — a walker that knows
 * only `of` reads a group as a leaf and silently ignores everything inside it.
 */
export interface FieldMetadata {
  /** The field name as it appears in the block's stored content. */
  name: string;
  /**
   * The vocabulary kind: text, richText, image, video, link, list, group,
   * date, number, boolean, select, ref or tag.
   */
  kind: FieldKind;
  label?: string;
  help?: string;
  /** Whether the field must be present in stored content. */
  required: boolean;
  /**
   * The upper bound: characters for text, entries for a list or a many
   * select/ref/tag, and the largest value for a number.
   */
  max?: number;
  /**
   * The lower bound: entries for a list or a many select/ref/tag, and the
   * smallest value for a number.
   */
  min?: number;
  /** Present for date fields: true when the value carries a wall-clock time. */
  time?: boolean;
  /** Present for number fields: true when only whole numbers are allowed. */
  integer?: boolean;
  /** Present for select fields: the choices, in declared order. */
  options?: SelectOption[];
  /** Present for select, ref and tag fields: true when the value is an array. */
  many?: boolean;
  /** Present for ref fields: the collection the referenced records belong to. */
  collection?: string;
  /** Present for image fields: the upload guidance. */
  image?: ImageGuidance;
  /**
   * Present for video fields that take an uploaded video as well as a link.
   * Absent, not `false`, when a field takes links only, so a field that never
   * turned uploads on publishes the same document it always has.
   */
  upload?: true;
  /** Present for list fields: the metadata of the repeated item. */
  of?: FieldMetadata;
  /** Present for group fields: the metadata of each child, in declared order. */
  fields?: FieldMetadata[];
}

/** The document published for one block type. */
export interface StoredSchema {
  format: typeof STORED_SCHEMA_FORMAT;
  version: typeof STORED_SCHEMA_FORMAT_VERSION;
  /** The block type name, unique within its kind. */
  name: string;
  /**
   * The block type's human name ("Full-width image"), shown to editors in the
   * CMS's legends and its Add block menu instead of the developer slug. Required
   * and never empty: `block()` refuses a blank label where the block is
   * declared. It is part of the schema hash, so renaming a block re-publishes
   * it even when its fields are unchanged.
   */
  label: string;
  /** JSON Schema generated from the field vocabulary, used to validate content. */
  jsonSchema: Record<string, unknown>;
  /** The field metadata tree, used to build the editor's form. */
  fields: FieldMetadata[];
  /** SHA-256 of `jsonSchema` and `fields`, for change detection on re-publish. */
  schemaHash: string;
}

/** How many of a block a page type allows, and where it may sit. */
export interface BlockLimit {
  max?: number;
  min?: number;
  position?: "top" | "bottom" | "any";
}

/** The document published for one page type. */
export interface StoredPageType {
  format: typeof STORED_SCHEMA_FORMAT;
  version: typeof STORED_SCHEMA_FORMAT_VERSION;
  name: string;
  label?: string;
  help?: string;
  /** The block type names a page of this type may contain. */
  allowedBlocks: string[];
  /** The block type names a page of this type must contain. */
  requiredBlocks: string[];
  /** Per-block limits, keyed by block type name. */
  limits: Record<string, BlockLimit>;
  /** JSON Schema for a page's content, generated from the allowed blocks. */
  jsonSchema: Record<string, unknown>;
  /**
   * The page type's own typed fields (an article's kind, date, author and
   * summary), when it declares any. They are stored in the page's revision
   * under `fields`, beside `blocks`, so they draft, preview and publish with
   * the page, and `listPages` filters on the published values.
   */
  fields?: FieldMetadata[];
  /** JSON Schema for the page's `fields` object, present with `fields`. */
  fieldsJsonSchema?: Record<string, unknown>;
  /**
   * The rules for pages filed under this one, when it declares any: which page
   * types may go there, and how they are ordered. See `PageChildren`.
   */
  children?: PageChildren;
  /** SHA-256 of the definition, for change detection on re-publish. */
  schemaHash: string;
}

/**
 * How the pages under a page are ordered.
 *
 * `manual` is the order editors set with Move up and Move down; `title` is A to
 * Z; `newest` and `oldest` go by when each page was created.
 */
export const CHILD_ORDERS = ["manual", "title", "newest", "oldest"] as const;
export type ChildOrder = (typeof CHILD_ORDERS)[number];

/**
 * A page type's rules for the pages under it, stored as `cms_page_types.children`.
 *
 * A page is "under" another when the other is its nearest ancestor by URL:
 * `/blog/launch` is under `/blog`. `allowed` names the page types that may be
 * filed there; empty means any. `order` is how the CMS lists them and how the
 * site's `listPages({ under })` returns them.
 */
export interface PageChildren {
  allowed: string[];
  order: ChildOrder;
}

/**
 * How a collection's records are ordered when nothing else is asked for: in
 * the order editors arranged them (`field: null`), or by one field.
 */
export interface CollectionOrder {
  /** The field to sort by, or `null` for the editors' manual order. */
  field: string | null;
  direction: "asc" | "desc";
}

/**
 * The document published for one collection: a list of records many pages
 * share (FAQs, people, events), each edited, drafted and published on its own.
 */
export interface StoredCollection {
  format: typeof STORED_SCHEMA_FORMAT;
  version: typeof STORED_SCHEMA_FORMAT_VERSION;
  name: string;
  /** The human name shown in the CMS ("FAQs"). */
  label: string;
  help?: string;
  /**
   * The text field that names a record in the editor's list, its search and
   * every ref picker.
   */
  titleField: string;
  order: CollectionOrder;
  /** JSON Schema for one record's content. */
  jsonSchema: Record<string, unknown>;
  /** The field metadata tree, used to build the record form. */
  fields: FieldMetadata[];
  schemaHash: string;
}

/**
 * Stable SHA-256 of a JSON-serialisable value.
 *
 * Used as the schema hash a re-publish compares against the stored row: two
 * deploys that declare the same thing produce the same hash and write nothing.
 * Object keys are sorted recursively first, so the hash depends on the values
 * alone and not on the order a deploy happened to build them in.
 */
export const hashJson = (value: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(canonicalJson(value)))
    .digest("hex");

/**
 * A copy of `value` with every object's keys sorted.
 *
 * Arrays keep their order — it is meaningful — while objects are rebuilt with
 * their keys in lexical order at every depth, so two structurally equal values
 * serialise identically. `JSON.stringify` drops an `undefined` value, so an
 * absent optional property and one set to `undefined` hash the same.
 */
const canonicalJson = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value === null || typeof value !== "object") return value;

  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonicalJson(record[key])]),
  );
};

/**
 * A page's settings as one of its revisions holds them, under `settings`
 * beside `blocks` and `fields`.
 *
 * The site serves the `cms_pages` columns; Publish copies these onto them. The
 * URL is not here: a changed address waits in `cms_pages.draft_url`.
 */
export interface PageRevisionSettings {
  pageType: string;
  title: string;
  seoDescription: string | null;
  socialImageId: string | null;
}

/**
 * The settings a page revision carries, or `null` for one that has none: every
 * revision saved before 0.26.0. Such a revision goes with the page's own
 * columns.
 */
export const readPageSettings = (
  content: Record<string, unknown>,
): PageRevisionSettings | null => {
  const settings = content.settings;
  if (typeof settings !== "object" || settings === null) return null;
  const { pageType, title, seoDescription, socialImageId } = settings as Record<
    string,
    unknown
  >;
  if (typeof pageType !== "string" || pageType === "") return null;
  if (typeof title !== "string" || title === "") return null;
  return {
    pageType,
    title,
    seoDescription: typeof seoDescription === "string" ? seoDescription : null,
    socialImageId: typeof socialImageId === "string" ? socialImageId : null,
  };
};

/**
 * The document `GET /export` returns and `cms:pull` consumes.
 *
 * Export is how a local or preview environment gets production content without
 * database credentials: an admin-created token authenticates the request, and
 * the pull replaces local `cms_` content with what came back. It is one-way —
 * nothing is ever pushed back — and it carries **published content only**:
 * pages, slots, menus, the published revisions those point at, redirects,
 * media, file and video rows, and published collection records. Drafts, users, sessions, tokens
 * and definitions are never in it.
 *
 * The shape is fixed here rather than in either service so the CMS's writer and
 * the pull's reader cannot drift. Every field is camelCase and every timestamp
 * an ISO-8601 string, because JSON has no dates.
 *
 * Images, files and videos are exported as their stored rows, whose URLs point
 * at the production bucket, so a pulled site keeps serving production media
 * without copying a byte.
 */
export const EXPORT_FORMAT = "billet-cms/export";

/**
 * Version 2 added `records`: a collection's published records travel with the
 * pages and slots that show them. Version 3 added `tags`, which records' tag
 * fields point at by id. Version 4 added `menus`, with their published
 * revisions among the others. Version 5 added `files`, which file links point
 * at by id. Version 6 added `videos`, which uploaded video values point at by
 * id. An older document is refused by a pull, which is also refused on
 * the contract version it carries.
 */
export const EXPORT_FORMAT_VERSION = 6;

/** A `cms_media` row, as the export carries it. */
export interface ExportedMedia {
  id: string;
  objectKey: string;
  contentType: string;
  byteSize: number;
  width: number;
  height: number;
  alt: string;
  focalX: number;
  focalY: number;
  variants: MediaVariant[];
  /** ISO-8601, so the document survives JSON. */
  createdAt: string;
  updatedAt: string;
}

/** A `cms_files` row, as the export carries it. Every file is exported. */
export interface ExportedFile {
  id: string;
  name: string;
  filename: string;
  contentType: string;
  byteSize: number;
  contentSha256: string;
  objectKey: string;
  url: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Where a video's captions are, and what a player calls them. */
export interface ExportedCaptions {
  objectKey: string;
  url: string;
  /** A language tag, e.g. `en` or `cy`. */
  language: string;
  /** What the player's menu shows, e.g. "English". */
  label: string;
}

/** A `cms_videos` row, as the export carries it. Every video is exported. */
export interface ExportedVideo {
  id: string;
  name: string;
  filename: string;
  contentType: string;
  byteSize: number;
  contentSha256: string;
  objectKey: string;
  url: string;
  version: number;
  width: number;
  height: number;
  durationSeconds: number;
  captions: ExportedCaptions | null;
  /**
   * How many captions files it has had. It names the next one's key, so a copy
   * has to carry on from it rather than reuse a key.
   */
  captionsVersion: number;
  createdAt: string;
  updatedAt: string;
}

/** A `cms_revisions` row, for a revision the exported content publishes. */
export interface ExportedRevision {
  id: string;
  targetType: "page" | "slot" | "record" | "menu";
  targetId: string;
  content: Record<string, unknown>;
  createdBy: string | null;
  createdAt: string;
}

/** A `cms_pages` row, with its settings and its published revision. */
export interface ExportedPage {
  id: string;
  pageType: string;
  url: string;
  title: string;
  seoDescription: string | null;
  socialImageId: string | null;
  publishedRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * The page's place among its siblings, as editors set it. Absent from an
   * export made before contract 0.17, which a pull reads as unmoved.
   */
  position?: number | null;
}

/** A `cms_slots` row. Only published slots are exported. */
export interface ExportedSlot {
  id: string;
  name: string;
  blockName: string;
  label: string | null;
  help: string | null;
  publishedRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * A `cms_menus` row. Only published menus are exported, and one a deploy
 * stopped declaring keeps its `removedAt`.
 */
export interface ExportedMenu {
  id: string;
  name: string;
  label: string | null;
  help: string | null;
  depth: number;
  maxItems: number | null;
  /** Whether the menu's items carry descriptions. */
  descriptions: boolean;
  position: number;
  removedAt: string | null;
  publishedRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A `cms_records` row. Only published records are exported. */
export interface ExportedRecord {
  id: string;
  collection: string;
  title: string;
  position: number;
  publishedRevisionId: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A `cms_tags` row. Every tag is exported, used or not. */
export interface ExportedTag {
  id: string;
  slug: string;
  label: string;
  createdAt: string;
  updatedAt: string;
}

/** A `cms_redirects` row, whose `to_page_id` is in `pages`. */
export interface ExportedRedirect {
  id: string;
  fromPath: string;
  toPageId: string;
  createdAt: string;
}

/** Everything `GET /export` returns. */
export interface CmsExport {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_FORMAT_VERSION;
  /** The CMS's contract version, so a pull can refuse a mismatched document. */
  contractVersion: string;
  /** The CMS's `content_version` at export time, for reference/logging. */
  contentVersion: number;
  /** When the export was produced. */
  exportedAt: string;
  pages: ExportedPage[];
  slots: ExportedSlot[];
  menus: ExportedMenu[];
  records: ExportedRecord[];
  tags: ExportedTag[];
  revisions: ExportedRevision[];
  redirects: ExportedRedirect[];
  media: ExportedMedia[];
  files: ExportedFile[];
  videos: ExportedVideo[];
}

/**
 * Read a value that claims to be an export document, or `null`.
 *
 * Deliberately shallow: it proves the envelope — the format marker, the version
 * and the ten arrays — so a pull fails with a clear message on a wrong URL, an
 * HTML error page or an incompatible CMS, without re-validating every row (the
 * CMS wrote those). A caller that gets `null` should report the URL it fetched,
 * not the value.
 */
export const asCmsExport = (value: unknown): CmsExport | null => {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.format !== EXPORT_FORMAT) return null;
  if (record.version !== EXPORT_FORMAT_VERSION) return null;
  const arrays = [
    "pages",
    "slots",
    "menus",
    "records",
    "tags",
    "revisions",
    "redirects",
    "media",
    "files",
    "videos",
  ] as const;
  if (!arrays.every((key) => Array.isArray(record[key]))) return null;
  return value as CmsExport;
};
