/**
 * Keeping saved media on the address the CMS serves media from now.
 *
 * Every image rendition, PDF, video and captions file is stored with its object
 * key *and* its whole public URL (`cms_media.variants`, `cms_files.url`,
 * `cms_videos.url` and `captions_url`), so a site can render one with no bucket configuration. The URL is the key under whatever
 * `MEDIA_PUBLIC_BASE_URL` was at the upload, so when a site moves to its own
 * domain everything uploaded before the move still names the old one: the
 * CMS's `img-src` blocks its preview, and the live site goes on loading it from
 * an address that may be switched off.
 *
 * The key is the lasting part, so this rebuilds the URL from it. It runs when
 * the CMS starts, which changing the setting makes it do, and hourly after
 * (`services/jobs.ts`), so a bucket that didn't answer at boot is tried again.
 *
 * **Only an object that is in this CMS's own bucket is moved.** A row can
 * rightly name an address this CMS doesn't serve: `cms:pull` copies the rows
 * and leaves the bytes in the source's bucket, and a copied database does the
 * same. Pointing those at this CMS's address would break images that work, so
 * a row whose objects aren't all here is left as it was.
 *
 * **The last instance to start decides the address.** While a deploy changes the
 * setting, an old instance still runs with the old one. Starting records the
 * instance's address in `cms_meta.media_address`; a later run moves nothing
 * unless that is still its own.
 *
 * Content names images, files and videos by id, so no page, draft or revision changes.
 */
import type { MediaVariant } from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { jsonbValue } from "../../utils/sql";
import { db } from "../database";
import { log } from "../logger";
import { getMediaStorage, type MediaStorage } from "./storage";

/** How many rows are checked against the bucket at once. */
const CHECKS_AT_ONCE = 8;

export interface UpdateAddressesOptions {
  /** Injected in tests; defaults to the process storage from the environment. */
  storage?: MediaStorage | null;
  sql?: SQL;
  /** Record this instance's address as the current one: its first run. */
  starting?: boolean;
}

export interface UpdateAddressesResult {
  /** Images whose renditions now have the current address. */
  images: number;
  /** PDFs that now have the current address. */
  files: number;
  /** Videos that now have the current address, their captions with them. */
  videos: number;
  /** Rows on another address whose objects this CMS's bucket didn't confirm. */
  left: number;
}

/** The order rows are written in, so two instances can't deadlock. */
const KINDS = ["images", "files", "videos"] as const;

/** A row on an old address: the objects it names, and how to move it. */
interface StaleRow {
  id: string;
  kind: (typeof KINDS)[number];
  keys: string[];
  /** Write the new address. False when the row changed or went meanwhile. */
  move: (tx: SQL) => Promise<boolean>;
}

/** The variants at the current address, or `null` for a hand-broken row. */
const currentVariants = (
  variants: unknown,
  storage: MediaStorage,
): MediaVariant[] | null => {
  if (!Array.isArray(variants)) return null;
  try {
    return (variants as MediaVariant[]).map((variant) => ({
      ...variant,
      webpUrl: storage.publicUrl(variant.webpKey),
      fallbackUrl: storage.publicUrl(variant.fallbackKey),
    }));
  } catch {
    return null;
  }
};

const staleImages = async (
  sql: SQL,
  storage: MediaStorage,
): Promise<StaleRow[]> => {
  const rows = (await sql`SELECT id, variants FROM cms_media`) as {
    id: string;
    variants: unknown;
  }[];
  return rows.flatMap(({ id, variants }) => {
    const next = currentVariants(variants, storage);
    if (!next) return [];
    const stored = variants as MediaVariant[];
    const stale = next.some(
      (variant, index) =>
        variant.webpUrl !== stored[index].webpUrl ||
        variant.fallbackUrl !== stored[index].fallbackUrl,
    );
    if (!stale) return [];
    return [
      {
        id,
        kind: "images" as const,
        keys: next.flatMap(({ webpKey, fallbackKey }) => [
          webpKey,
          fallbackKey,
        ]),
        // An upload's renditions never change after its insert, so the id is
        // enough to name what was read.
        move: async (tx) => {
          const moved = await tx`
            UPDATE cms_media SET variants = ${jsonbValue(next)}
            WHERE id = ${id} RETURNING id
          `;
          return moved.length > 0;
        },
      },
    ];
  });
};

const staleFiles = async (
  sql: SQL,
  storage: MediaStorage,
): Promise<StaleRow[]> => {
  const rows = (await sql`SELECT id, object_key, url FROM cms_files`) as {
    id: string;
    object_key: string;
    url: string;
  }[];
  return rows.flatMap(({ id, object_key: key, url }) => {
    let next: string;
    try {
      next = storage.publicUrl(key);
    } catch {
      return [];
    }
    if (next === url) return [];
    return [
      {
        id,
        kind: "files" as const,
        keys: [key],
        // A replace gives the file a new key and address, so only the version
        // that was read is moved. `updated_at` stays: it is when the file
        // changed, which editors see and `getFileByName` picks by.
        move: async (tx) => {
          const moved = await tx`
            UPDATE cms_files SET url = ${next}
            WHERE id = ${id} AND object_key = ${key} RETURNING id
          `;
          return moved.length > 0;
        },
      },
    ];
  });
};

const staleVideos = async (
  sql: SQL,
  storage: MediaStorage,
): Promise<StaleRow[]> => {
  const rows = (await sql`
    SELECT id, object_key, url, captions_key, captions_url FROM cms_videos
  `) as {
    id: string;
    object_key: string;
    url: string;
    captions_key: string | null;
    captions_url: string | null;
  }[];
  return rows.flatMap((row) => {
    const { id, object_key: key, captions_key: captionsKey } = row;
    let url: string;
    let captionsUrl: string | null;
    try {
      url = storage.publicUrl(key);
      captionsUrl = captionsKey && storage.publicUrl(captionsKey);
    } catch {
      return [];
    }
    if (url === row.url && captionsUrl === row.captions_url) return [];
    return [
      {
        id,
        kind: "videos" as const,
        keys: captionsKey ? [key, captionsKey] : [key],
        // Only what was read is moved, as with a file: new bytes or captions
        // since then came with the current address.
        move: async (tx) => {
          const moved = await tx`
            UPDATE cms_videos SET url = ${url}, captions_url = ${captionsUrl}
            WHERE id = ${id} AND object_key = ${key}
              AND captions_key IS NOT DISTINCT FROM ${captionsKey}::text
            RETURNING id
          `;
          return moved.length > 0;
        },
      },
    ];
  });
};

/** True when the bucket holds every one of `keys`. */
const holdsAll = async (
  storage: MediaStorage,
  keys: readonly string[],
): Promise<boolean> => {
  for (const key of new Set(keys)) {
    if ((await storage.get(key)) === null) return false;
  }
  return true;
};

/** What an instance's address is known by: where its bucket's media is served. */
const addressOf = (storage: MediaStorage): string => storage.publicUrl("media");

/** Rolls the move back when another instance's address took over meanwhile. */
class AddressChanged extends Error {}

/**
 * Move every saved address that isn't the current one, for objects this CMS's
 * bucket holds. Safe to run any number of times, and from several instances: a
 * row already on the current address is never touched.
 */
export const updateMediaAddresses = async (
  options: UpdateAddressesOptions = {},
): Promise<UpdateAddressesResult> => {
  const result: UpdateAddressesResult = {
    images: 0,
    files: 0,
    videos: 0,
    left: 0,
  };
  const storage =
    options.storage === undefined ? getMediaStorage() : options.storage;
  if (!storage) return result;

  const sql = options.sql ?? db;
  const address = addressOf(storage);
  if (options.starting) {
    await sql`UPDATE cms_meta SET media_address = ${address} WHERE id = 1`;
  } else {
    const [meta] = (await sql`
      SELECT media_address FROM cms_meta WHERE id = 1
    `) as { media_address: string | null }[];
    if (meta?.media_address !== address) return result;
  }

  const stale = [
    ...(await staleImages(sql, storage)),
    ...(await staleFiles(sql, storage)),
    ...(await staleVideos(sql, storage)),
  ];
  if (stale.length === 0) return result;

  const held: StaleRow[] = [];
  let failure: unknown = null;
  for (let start = 0; start < stale.length; start += CHECKS_AT_ONCE) {
    await Promise.all(
      stale.slice(start, start + CHECKS_AT_ONCE).map(async (row) => {
        try {
          if (await holdsAll(storage, row.keys)) held.push(row);
        } catch (error) {
          // Some buckets refuse, rather than deny knowing, a missing key. One
          // such row must not keep the rest on the old address.
          failure = error;
        }
      }),
    );
  }

  // Publishing locks the images it names in id order, and so does another
  // instance starting with this one. Any other order here could deadlock.
  held.sort(
    (a, b) =>
      KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || (a.id < b.id ? -1 : 1),
  );

  if (held.length > 0) {
    const moved = { images: 0, files: 0, videos: 0 };
    try {
      await sql.begin(async (tx) => {
        for (const row of held) {
          if (await row.move(tx)) moved[row.kind] += 1;
        }
        if (moved.images + moved.files + moved.videos === 0) return;
        // Sites cache what they read here against `content_version`, so without
        // the bump they would go on rendering the old address. The check is
        // part of the same write, so an instance starting with another address
        // either sees these rows or stops them.
        const current = await tx`
          UPDATE cms_meta
          SET content_version = content_version + 1,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = 1 AND media_address = ${address}
          RETURNING id
        `;
        if (current.length === 0) throw new AddressChanged();
      });
    } catch (error) {
      if (error instanceof AddressChanged) return result;
      throw error;
    }
    Object.assign(result, moved);
    log.info(
      "media",
      `Moved ${moved.images} images, ${moved.files} files and ${moved.videos} videos to the current MEDIA_PUBLIC_BASE_URL.`,
    );
  }

  result.left = stale.length - held.length;
  if (result.left > 0) {
    log.warn(
      "media",
      failure === null
        ? `Left ${result.left} images, files or videos on another address: they aren't in this CMS's bucket.`
        : `Left ${result.left} images, files or videos on another address; the bucket could not be checked for some: ${failure instanceof Error ? failure.message : String(failure)}`,
    );
  }
  return result;
};

let started = false;

/** The scheduled job: the first run in this process is the one at its start. */
export const runMediaAddresses = async (): Promise<void> => {
  const starting = !started;
  started = true;
  await updateMediaAddresses({ starting });
};
