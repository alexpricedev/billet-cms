/**
 * Reading the video library: turning the ids an uploaded `video()` value stores
 * into something a page can play.
 *
 * A `video({ upload: true })` field stores `{ provider: "upload", id, title }`
 * for an upload, never the file's URL, because a replace gives the video new
 * bytes under a new key and every page has to follow it:
 *
 *   const videos = await resolveCmsVideos(sql, [clip.id]);
 *   renderCmsVideo(clip, videos.get(clip.id));
 *
 * An id with no entry in the map is a video that was deleted, and the page
 * shows no video. The whole library is read in one query and cached against
 * `cms_meta.content_version`, as the files library is (see `./files`), so a
 * page asks for as many ids as it likes, and a replaced video or new captions
 * reach the site within about a second. A missing `cms_videos` table (a CMS
 * that has not run migration 036) is a skip and a log, and reads as empty.
 */
import type { SQL } from "bun";
import { TABLES } from "../contract";
import { ContentCache, readerCacheOptions } from "./cache";
import type { CmsFilesOptions } from "./files";
import { defaultSkipLogger } from "./log";

/** A video's captions, as a `<track>` needs them. */
export interface CmsVideoCaptions {
  /** The WebVTT file. */
  url: string;
  /** A language tag for `srclang`, e.g. `en`. */
  language: string;
  /** What the player's captions menu shows, e.g. "English". */
  label: string;
}

/** One uploaded video, as the site plays it. */
export interface CmsVideo {
  /** The MP4's public URL. Changes on every replace. */
  url: string;
  /** Always `video/mp4`. */
  contentType: string;
  width: number;
  height: number;
  durationSeconds: number;
  captions?: CmsVideoCaptions;
}

interface VideoRow {
  id: string;
  url: string;
  content_type: string;
  width: number;
  height: number;
  duration_seconds: number;
  captions_url: string | null;
  captions_language: string | null;
  captions_label: string | null;
}

const toVideo = (row: VideoRow): CmsVideo => {
  const video: CmsVideo = {
    url: row.url,
    contentType: row.content_type,
    width: row.width,
    height: row.height,
    durationSeconds: Number(row.duration_seconds),
  };
  if (row.captions_url && row.captions_language && row.captions_label) {
    video.captions = {
      url: row.captions_url,
      language: row.captions_language,
      label: row.captions_label,
    };
  }
  return video;
};

export type CmsVideosOptions = CmsFilesOptions;

export interface CmsVideosReader {
  /** The videos with these ids, keyed by id. One that is gone has no entry. */
  resolveVideos(ids: Iterable<string>): Promise<Map<string, CmsVideo>>;
  /** A hard reset: drop the cached library and re-read the version. */
  invalidate(): void;
}

export const createCmsVideos = (options: CmsVideosOptions): CmsVideosReader => {
  const { sql } = options;
  const onSkip = options.onSkip ?? defaultSkipLogger;

  const cache = new ContentCache<Map<string, CmsVideo>>({
    ...readerCacheOptions(sql, options, onSkip),
    load: async () => {
      const rows = (await sql.unsafe(
        `SELECT id, url, content_type, width, height, duration_seconds,
                captions_url, captions_language, captions_label
         FROM ${TABLES.videos}`,
      )) as VideoRow[];
      return new Map(rows.map((row) => [row.id, toVideo(row)]));
    },
  });

  return {
    async resolveVideos(ids) {
      const wanted = new Set(ids);
      const found = new Map<string, CmsVideo>();
      // Nothing to look up is the common page, and costs no query.
      if (wanted.size === 0) return found;
      try {
        const library = await cache.get("library");
        for (const id of wanted) {
          const video = library.get(id);
          if (video) found.set(id, video);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        onSkip(`could not read the CMS videos: ${message}`);
      }
      return found;
    },
    invalidate() {
      cache.invalidate();
    },
  };
};

const readers = new WeakMap<SQL, CmsVideosReader>();

export const getCmsVideosReader = (sql: SQL): CmsVideosReader => {
  const existing = readers.get(sql);
  if (existing) return existing;
  const reader = createCmsVideos({ sql });
  readers.set(sql, reader);
  return reader;
};

/**
 * The uploaded videos with these ids, using a process-wide reader for `sql`.
 *
 * Pass the `id` of every value whose `provider` is `"upload"`. A video that has
 * been deleted has no entry, so a page shows nothing in its place.
 */
export const resolveCmsVideos = (
  sql: SQL,
  ids: Iterable<string>,
): Promise<Map<string, CmsVideo>> => getCmsVideosReader(sql).resolveVideos(ids);
