/**
 * Keeping saved media on the address the CMS serves media from now.
 *
 * Every image rendition and every PDF is stored with its object key *and* its
 * whole public URL (`cms_media.variants`, `cms_files.url`), so a site can
 * render one with no bucket configuration. The URL is the key under whatever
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
 * Content names images and files by id, so no page, draft or revision changes.
 */
import type { MediaVariant } from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { jsonbValue } from "../../utils/sql";
import { bumpContentVersion } from "../content/publishing";
import { db } from "../database";
import { log } from "../logger";
import { getMediaStorage, type MediaStorage } from "./storage";

/** How many rows are checked against the bucket at once. */
const CHECKS_AT_ONCE = 8;

export interface UpdateAddressesOptions {
  /** Injected in tests; defaults to the process storage from the environment. */
  storage?: MediaStorage | null;
  sql?: SQL;
}

export interface UpdateAddressesResult {
  /** Images whose renditions now have the current address. */
  images: number;
  /** PDFs that now have the current address. */
  files: number;
  /** Rows on another address whose objects this CMS's bucket didn't confirm. */
  left: number;
}

/** A row on an old address: the objects it names, and how to move it. */
interface StaleRow {
  kind: "images" | "files";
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

/**
 * Move every saved address that isn't the current one, for objects this CMS's
 * bucket holds. Safe to run any number of times, and from several instances: a
 * row already on the current address is never touched.
 */
export const updateMediaAddresses = async (
  options: UpdateAddressesOptions = {},
): Promise<UpdateAddressesResult> => {
  const result: UpdateAddressesResult = { images: 0, files: 0, left: 0 };
  const storage =
    options.storage === undefined ? getMediaStorage() : options.storage;
  if (!storage) return result;

  const sql = options.sql ?? db;
  const stale = [
    ...(await staleImages(sql, storage)),
    ...(await staleFiles(sql, storage)),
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

  if (held.length > 0) {
    await sql.begin(async (tx) => {
      for (const row of held) {
        if (await row.move(tx)) result[row.kind] += 1;
      }
      // Sites cache images and files against this, so without it they would
      // go on rendering the old address.
      if (result.images + result.files > 0) await bumpContentVersion(tx);
    });
    log.info(
      "media",
      `Moved ${result.images} images and ${result.files} files to the current MEDIA_PUBLIC_BASE_URL.`,
    );
  }

  result.left = stale.length - held.length;
  if (result.left > 0) {
    log.warn(
      "media",
      failure === null
        ? `Left ${result.left} images or files on another address: they aren't in this CMS's bucket.`
        : `Left ${result.left} images or files on another address; the bucket could not be checked for some: ${failure instanceof Error ? failure.message : String(failure)}`,
    );
  }
  return result;
};
