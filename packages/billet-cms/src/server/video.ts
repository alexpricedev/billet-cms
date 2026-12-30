/**
 * Rendering a stored video value as a player, for the site.
 *
 * A `video()` field stores `{ provider, id, title }` — never the address the
 * editor pasted (see `../fields/video`). A site hands that value to
 * `renderCmsVideo`, the plugin's `<CmsVideo>`:
 *
 *   return renderCmsVideo(content.clip);
 *
 * The `<iframe>`'s `src` is built only by `videoEmbedUrl`, from the provider
 * and an id that already matches that provider's pattern. Nothing an editor
 * typed reaches the address: the two origins here are fixed, and a value whose
 * id does not fit — a hand-edited row, an import, an old revision — renders as
 * an empty string, the same way `renderCmsImage` renders a row with no
 * renditions. `title` is the iframe's accessible name and is required by the
 * stored schema; a missing or blank one is refused here too, because an
 * untitled frame is announced as just "frame".
 *
 * The box is 16:9 via `aspect-ratio`, so the player reserves its space before
 * the third-party document loads and does not shift the page. Both providers
 * are embedded in their privacy-friendly form: YouTube through
 * `youtube-nocookie.com`, Vimeo with `dnt=1`.
 *
 * An uploaded video (`provider: "upload"`) is the browser's own player instead.
 * Its value holds an id, so the caller resolves it first and passes the result:
 *
 *   const videos = await resolveCmsVideos(sql, [clip.id]);
 *   return renderCmsVideo(clip, videos.get(clip.id));
 *
 * With nothing resolved — the video was deleted — it renders as an empty string.
 */
import { MAX_ALT_LENGTH } from "../contract";
import { type AnyVideoValue, videoEmbedUrl } from "../fields/video";
import { escapeHtml } from "./rich-text";
import type { CmsVideo } from "./videos";

export interface RenderCmsVideoOptions {
  /**
   * Load the video and its captions with CORS (`crossorigin="anonymous"`).
   *
   * A browser refuses captions from another origin without it. Turn it on only
   * when the media origin sends `Access-Control-Allow-Origin`: with this set and
   * no such header, the video itself won't load either. A site that serves media
   * from its own origin needs neither.
   */
  crossOrigin?: boolean;
}

/** An address a player may load: http(s), or a path on the site itself. */
const isMediaUrl = (url: unknown): url is string =>
  typeof url === "string" && /^(?:https?:\/\/|\/(?!\/))/i.test(url);

const isSize = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;

/**
 * An uploaded video as `<video controls>`, or `""` when there is nothing to
 * play. The width and height reserve its space, as the embed's 16:9 box does.
 * `preload="metadata"` fetches the length and first frame, not the whole file.
 */
const renderUpload = (
  title: string,
  video: CmsVideo | null | undefined,
  options: RenderCmsVideoOptions,
): string => {
  if (!video || !isMediaUrl(video.url)) return "";

  const attributes = [
    `src="${escapeHtml(video.url)}"`,
    `aria-label="${escapeHtml(title)}"`,
    "controls",
    "playsinline",
    `preload="metadata"`,
  ];
  if (options.crossOrigin) attributes.push(`crossorigin="anonymous"`);
  if (isSize(video.width) && isSize(video.height)) {
    attributes.push(
      `width="${video.width}"`,
      `height="${video.height}"`,
      `style="aspect-ratio:${video.width}/${video.height};width:100%;height:auto"`,
    );
  } else {
    attributes.push(`style="width:100%;height:auto"`);
  }

  const { captions } = video;
  const track =
    captions && isMediaUrl(captions.url)
      ? `<track kind="captions" src="${escapeHtml(captions.url)}" srclang="${escapeHtml(captions.language)}" label="${escapeHtml(captions.label)}">`
      : "";
  return `<video ${attributes.join(" ")}>${track}</video>`;
};

/**
 * Render one video value as a 16:9 `<iframe>` or, for an uploaded video, as a
 * `<video>`; or `""` when it cannot be shown.
 *
 * `upload` is what `resolveCmsVideos` found for the value's id. It is ignored
 * for a YouTube or Vimeo video.
 *
 * The guard repeats the stored schema's checks on purpose. A public page reads
 * `cms_revisions`, which a hand edit or another writer can put anything into;
 * returning nothing is better than an iframe pointed at a URL of the row's
 * choosing, or a frame a screen reader cannot name.
 */
export const renderCmsVideo = (
  video: AnyVideoValue,
  upload?: CmsVideo | null,
  options: RenderCmsVideoOptions = {},
): string => {
  // `video` is typed as the stored shape, but a caller interpolating a row it
  // did not validate can still hand over a missing value.
  if (!video || typeof video !== "object") return "";

  const title = typeof video.title === "string" ? video.title.trim() : "";
  if (title === "" || title.length > MAX_ALT_LENGTH) return "";

  if (video.provider === "upload") return renderUpload(title, upload, options);

  const src = videoEmbedUrl(video);
  if (src === "") return "";

  const attributes = [
    `src="${escapeHtml(src)}"`,
    `title="${escapeHtml(title)}"`,
    `loading="lazy"`,
    `referrerpolicy="strict-origin-when-cross-origin"`,
    "allowfullscreen",
    `style="aspect-ratio:16/9;width:100%;border:0"`,
  ].join(" ");

  return `<iframe ${attributes}></iframe>`;
};
