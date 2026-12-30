/**
 * `cms:pull`: replace local `cms_` content with a CMS's published export.
 *
 * A local or preview environment gets production content without database
 * credentials: an admin creates an export token in the CMS, and this command
 * fetches `GET /export` with it and writes the result into the local database.
 * It is deliberately **one-way** — nothing is ever pushed back — and it
 * **refuses to run under `NODE_ENV=production`**, because overwriting a live
 * site's content from another CMS is never what an operator meant.
 *
 * What it replaces: published pages, slots, menus, collection records, their
 * published revisions, redirects, and media, file and video rows. Because it deletes every local `cms_revisions` row before it
 * inserts, it **discards local drafts** too: anything not published on the
 * source CMS is gone from this database after a pull, and the export document
 * itself carries no draft. What it never touches: local block/page type
 * definitions (they come from the local deploy), users, sessions and tokens.
 * Images, files and videos keep the production bucket's URLs, so the local site
 * serves production media without copying a byte.
 *
 * The whole write is one transaction: a pull that fails part-way leaves the
 * local content as it was rather than a half-replaced site.
 */
import type { SQL } from "bun";
import { asCmsExport, type CmsExport, CONTRACT_VERSION } from "../../contract";

/** Refused because the command is destructive and production is not the target. */
export class PullRefusedError extends Error {
  constructor() {
    super(
      "cms:pull refuses to run with NODE_ENV=production. It replaces local cms_ " +
        "content with another CMS's, which is never right on a live site. Run " +
        "it in development or preview.",
    );
    this.name = "PullRefusedError";
  }
}

/** The remote answered with something that isn't an export document. */
export class ExportDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportDocumentError";
  }
}

export interface PullSummary {
  pages: number;
  slots: number;
  menus: number;
  records: number;
  tags: number;
  revisions: number;
  redirects: number;
  media: number;
  files: number;
  videos: number;
  /** The local `cms_meta.content_version` after the pull. */
  contentVersion: number;
}

export interface PullOptions {
  /** The CMS origin, e.g. `https://cms.example.com`. */
  from: string;
  /** The raw export token. */
  token: string;
  /** The local database. */
  sql: SQL;
  /** Injected for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
}

/**
 * The local database's `cms_meta.contract_version`, or `""` when the row is
 * missing (the local CMS has not migrated).
 */
const readLocalContractVersion = async (sql: SQL): Promise<string> => {
  const rows = (await sql`
    SELECT contract_version FROM cms_meta WHERE id = 1
  `) as { contract_version: string }[];
  return rows.length > 0 ? rows[0].contract_version : "";
};

/**
 * Refuse the write unless the local database speaks this plugin's contract.
 *
 * Checked inside the transaction, before the first DELETE, so a mismatched
 * database keeps every row it had. The source document is checked separately in
 * `pullFrom`; this is the other end of the same handshake.
 */
const assertLocalContractVersion = async (sql: SQL): Promise<void> => {
  const local = await readLocalContractVersion(sql);
  if (local !== CONTRACT_VERSION) {
    throw new ExportDocumentError(
      `This database's cms_meta speaks ${
        local || "no contract version"
      }, but this plugin speaks ${CONTRACT_VERSION}. Run the CMS migrations ` +
        "and publish this site, then pull again.",
    );
  }
};

/** Bump the local content version so the local site's cache drops. */
const bumpContentVersion = async (sql: SQL): Promise<number> => {
  const rows = (await sql`
    UPDATE cms_meta
    SET content_version = content_version + 1, updated_at = CURRENT_TIMESTAMP
    WHERE id = 1
    RETURNING content_version
  `) as { content_version: string | number }[];
  return rows.length > 0 ? Number(rows[0].content_version) : 0;
};

/**
 * Replace local content with the export, in one transaction.
 *
 * Children before parents on the way in and the reverse on the way out: the
 * deletes go redirects → pages/slots/menus/records → revisions → media so no
 * foreign key is violated, and the inserts go media/revisions →
 * pages/slots/menus/records → redirects. Tags, files and videos are replaced
 * too, since content points at them by id. Local collections are left alone: like block and page
 * types, they come from the local deploy.
 */
export const applyExport = async (
  sql: SQL,
  document: CmsExport,
): Promise<PullSummary> => {
  return await sql.begin(async (tx) => {
    // First statement in the transaction: a database on another contract never
    // reaches the deletes.
    await assertLocalContractVersion(tx);

    await tx`DELETE FROM cms_redirects`;
    await tx`DELETE FROM cms_pages`;
    await tx`DELETE FROM cms_slots`;
    await tx`DELETE FROM cms_menus`;
    await tx`DELETE FROM cms_records`;
    await tx`DELETE FROM cms_tags`;
    await tx`DELETE FROM cms_revisions`;
    await tx`DELETE FROM cms_media`;
    await tx`DELETE FROM cms_files`;
    await tx`DELETE FROM cms_videos`;

    for (const media of document.media) {
      // Bound as text and cast: an array is only safe to bind where the SQL
      // itself says one is expected, and a guarded pool refuses it otherwise.
      const variants = JSON.stringify(media.variants);
      await tx`
        INSERT INTO cms_media
          (id, object_key, content_type, byte_size, width, height, alt,
           focal_x, focal_y, variants, created_at, updated_at)
        VALUES (
          ${media.id}, ${media.objectKey}, ${media.contentType},
          ${media.byteSize}, ${media.width}, ${media.height}, ${media.alt},
          ${media.focalX}, ${media.focalY}, ${variants}::text::jsonb,
          ${new Date(media.createdAt)}, ${new Date(media.updatedAt)}
        )
      `;
    }

    // A file's row is its whole record: the bytes stay in the source's bucket
    // and the URL keeps pointing there, as an image's renditions do.
    for (const file of document.files) {
      await tx`
        INSERT INTO cms_files
          (id, name, filename, content_type, byte_size, content_sha256,
           object_key, url, version, created_at, updated_at)
        VALUES (
          ${file.id}, ${file.name}, ${file.filename}, ${file.contentType},
          ${file.byteSize}, ${file.contentSha256}, ${file.objectKey},
          ${file.url}, ${file.version}, ${new Date(file.createdAt)},
          ${new Date(file.updatedAt)}
        )
      `;
    }

    for (const video of document.videos) {
      const captions = video.captions;
      await tx`
        INSERT INTO cms_videos
          (id, name, filename, content_type, byte_size, content_sha256,
           object_key, url, version, width, height, duration_seconds,
           captions_key, captions_url, captions_language, captions_label,
           captions_version, created_at, updated_at)
        VALUES (
          ${video.id}, ${video.name}, ${video.filename}, ${video.contentType},
          ${video.byteSize}, ${video.contentSha256}, ${video.objectKey},
          ${video.url}, ${video.version}, ${video.width}, ${video.height},
          ${video.durationSeconds}, ${captions?.objectKey ?? null},
          ${captions?.url ?? null}, ${captions?.language ?? null},
          ${captions?.label ?? null}, ${video.captionsVersion},
          ${new Date(video.createdAt)}, ${new Date(video.updatedAt)}
        )
      `;
    }

    for (const revision of document.revisions) {
      await tx`
        INSERT INTO cms_revisions
          (id, target_type, target_id, content, created_by, created_at)
        VALUES (
          ${revision.id}, ${revision.targetType}, ${revision.targetId},
          ${revision.content}, ${revision.createdBy},
          ${new Date(revision.createdAt)}
        )
      `;
    }

    for (const page of document.pages) {
      await tx`
        INSERT INTO cms_pages
          (id, page_type, url, title, seo_description, social_image_id,
           published_revision_id, created_at, updated_at, position)
        VALUES (
          ${page.id}, ${page.pageType}, ${page.url}, ${page.title},
          ${page.seoDescription}, ${page.socialImageId}, ${page.publishedRevisionId},
          ${new Date(page.createdAt)}, ${new Date(page.updatedAt)},
          ${page.position ?? null}
        )
      `;
    }

    for (const slot of document.slots) {
      await tx`
        INSERT INTO cms_slots
          (id, name, block_name, label, help,
           published_revision_id, created_at, updated_at)
        VALUES (
          ${slot.id}, ${slot.name}, ${slot.blockName},
          ${slot.label}, ${slot.help},
          ${slot.publishedRevisionId}, ${new Date(slot.createdAt)},
          ${new Date(slot.updatedAt)}
        )
      `;
    }

    for (const menu of document.menus) {
      await tx`
        INSERT INTO cms_menus
          (id, name, label, help, depth, max_items, descriptions, position,
           removed_at, published_revision_id, created_at, updated_at)
        VALUES (
          ${menu.id}, ${menu.name}, ${menu.label}, ${menu.help},
          ${menu.depth}, ${menu.maxItems}, ${menu.descriptions},
          ${menu.position},
          ${menu.removedAt ? new Date(menu.removedAt) : null},
          ${menu.publishedRevisionId}, ${new Date(menu.createdAt)},
          ${new Date(menu.updatedAt)}
        )
      `;
    }

    for (const record of document.records) {
      await tx`
        INSERT INTO cms_records
          (id, collection, title, position, published_revision_id,
           created_by, created_at, updated_at)
        VALUES (
          ${record.id}, ${record.collection}, ${record.title},
          ${record.position}, ${record.publishedRevisionId},
          ${record.createdBy}, ${new Date(record.createdAt)},
          ${new Date(record.updatedAt)}
        )
      `;
    }

    for (const tag of document.tags) {
      await tx`
        INSERT INTO cms_tags (id, slug, label, created_at, updated_at)
        VALUES (
          ${tag.id}, ${tag.slug}, ${tag.label},
          ${new Date(tag.createdAt)}, ${new Date(tag.updatedAt)}
        )
      `;
    }

    for (const redirect of document.redirects) {
      await tx`
        INSERT INTO cms_redirects (id, from_path, to_page_id, created_at)
        VALUES (
          ${redirect.id}, ${redirect.fromPath}, ${redirect.toPageId},
          ${new Date(redirect.createdAt)}
        )
      `;
    }

    return {
      pages: document.pages.length,
      slots: document.slots.length,
      menus: document.menus.length,
      records: document.records.length,
      tags: document.tags.length,
      revisions: document.revisions.length,
      redirects: document.redirects.length,
      media: document.media.length,
      files: document.files.length,
      videos: document.videos.length,
      contentVersion: await bumpContentVersion(tx),
    };
  });
};

/**
 * The origin to call, from `--from`.
 *
 * Parsed with `new URL` rather than string-trimmed, so a typo fails here with a
 * clear message instead of somewhere in `fetch`, and `url.origin` drops any
 * path, query or fragment someone pasted alongside the host. `http` is allowed
 * only for `localhost` (and its loopback spellings), because an export carries
 * the whole published site and a bearer token across the network: anything but
 * TLS would hand both to whoever is on the path.
 */
const parseOrigin = (raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new ExportDocumentError("A CMS URL is required (--from <url>).");
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ExportDocumentError(
      `--from must be a full URL, for example https://cms.example.com (got "${raw}").`,
    );
  }

  const loopback = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  const httpAllowed = url.protocol === "http:" && loopback.has(url.hostname);
  if (url.protocol !== "https:" && !httpAllowed) {
    throw new ExportDocumentError(
      `--from must be https (got "${raw}"). Plain http is allowed only for localhost.`,
    );
  }

  return url.origin;
};

/**
 * Fetch an export and replace local content with it.
 *
 * The contract version is checked before anything is written: a document from a
 * CMS that speaks another version may have a shape this code cannot write, and
 * refusing is far better than a partial import. An empty version is refused for
 * the same reason — a document that does not say which contract it speaks
 * cannot be trusted to be this one. A wrong URL, an HTML error page or a 401 all
 * become a clear message naming what came back.
 */
export const pullFrom = async (options: PullOptions): Promise<PullSummary> => {
  if (process.env.NODE_ENV === "production") {
    throw new PullRefusedError();
  }

  const base = parseOrigin(options.from);
  const url = `${base}/export`;
  const doFetch = options.fetchImpl ?? fetch;

  const response = await doFetch(url, {
    headers: {
      Authorization: `Bearer ${options.token}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new ExportDocumentError(
      `The CMS at ${url} answered ${response.status} ${response.statusText}. ` +
        "Check the token and that the CMS is running.",
    );
  }

  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new ExportDocumentError(
      `The CMS at ${url} did not return JSON — check the URL points at the CMS.`,
    );
  }

  const document = asCmsExport(value);
  if (!document) {
    throw new ExportDocumentError(
      `The response from ${url} is not a billet-cms export document.`,
    );
  }

  if (document.contractVersion !== CONTRACT_VERSION) {
    throw new ExportDocumentError(
      document.contractVersion
        ? `Contract version mismatch: the CMS speaks ${document.contractVersion}, ` +
            `but this plugin speaks ${CONTRACT_VERSION}. Upgrade whichever is ` +
            "behind, then pull again."
        : `The export from ${url} does not name a contract version, so it cannot ` +
            `be trusted to speak this plugin's ${CONTRACT_VERSION}. Check the CMS ` +
            "has migrated, then pull again.",
    );
  }

  return applyExport(options.sql, document);
};
