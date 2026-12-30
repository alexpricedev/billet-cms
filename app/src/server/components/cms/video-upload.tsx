/**
 * The upload half of a `video()` field that takes uploads.
 *
 * It is server-rendered whole, in both of its states, and `video-upload.ts`
 * only shows one and hides the other: a chosen video with its player and
 * captions, or the ways to choose one. The library is a `<select>`, as a link
 * field's files are, so nothing is fetched to fill it.
 *
 * The field posts the video's id and never its URL. A replace or a new domain
 * then changes no content.
 */
import {
  MAX_CAPTIONS_UPLOAD_BYTES,
  MAX_VIDEO_UPLOAD_BYTES,
} from "@alexpricedev/billet-cms/contract";
import type { JSX } from "preact";
import {
  CAPTION_LANGUAGES,
  DEFAULT_CAPTION_LANGUAGE,
  type VideoRecord,
} from "../../services/videos";
import { formatDuration, formatFileSize } from "../../utils/format";

const MB = 1024 * 1024;

/** The rule every upload form states, so the two can't drift. */
export const VIDEO_UPLOAD_RULE = `An H.264 MP4 up to ${MAX_VIDEO_UPLOAD_BYTES / MB} MB.`;

export const VIDEO_TOO_LARGE = `That video is larger than ${MAX_VIDEO_UPLOAD_BYTES / MB} MB. Export a smaller version and try again.`;

/** One video as the form and the upload script know it. */
export interface VideoOption {
  id: string;
  name: string;
  /** Where the current bytes are served, for the player in the form. */
  url: string;
  /** "1:02 · 1920×1080 · 12.3 MB". */
  meta: string;
  /** The language of its captions as an editor reads it, or `null`. */
  captions: string | null;
}

export const videoOption = (video: VideoRecord): VideoOption => ({
  id: video.id,
  name: video.name,
  url: video.url,
  meta: `${formatDuration(video.durationSeconds)} · ${video.width}×${video.height} · ${formatFileSize(video.byteSize)}`,
  captions: video.captions?.label ?? null,
});

/** What a form needs to offer uploads: the library, and a token for each write. */
export interface VideoLibrary {
  options: VideoOption[];
  /** Bound to `POST /cms/videos/upload`. */
  uploadCsrfToken: string;
  /** Bound to `POST /cms/videos/captions`. */
  captionsCsrfToken: string;
}

/** The languages captions can be in, with English chosen. */
export const CaptionLanguageOptions = ({
  selected = DEFAULT_CAPTION_LANGUAGE,
}: {
  selected?: string;
}): JSX.Element => (
  <>
    {CAPTION_LANGUAGES.map(({ code, label }) => (
      <option key={code} value={code} selected={code === selected}>
        {label}
      </option>
    ))}
  </>
);

/** Where an upload under way shows itself, shared with the library's forms. */
export const UploadProgress = (): JSX.Element => (
  <>
    <div className="cms-video-progress" data-video-progress hidden>
      <progress max={100} value={0} aria-label="Upload progress" />
      <button type="button" className="btn btn-ghost btn-sm" data-video-cancel>
        Cancel
      </button>
    </div>
    <p className="cms-video-status" role="status" data-video-status />
  </>
);

export const VideoUpload = ({
  library,
  value,
  errors,
  idFor,
}: {
  library: VideoLibrary;
  /** The id the field holds, or an empty string. */
  value: string;
  /** Validation messages about the video itself, such as one since deleted. */
  errors: string[];
  /** Ids for the parts; `undefined` inside a row, which can be cloned. */
  idFor: (suffix: string) => string | undefined;
}): JSX.Element => {
  const chosen = library.options.find(({ id }) => id === value) ?? null;
  return (
    <div
      className="cms-video-part"
      data-video-upload
      data-upload-csrf={library.uploadCsrfToken}
      data-captions-csrf={library.captionsCsrfToken}
      data-max-bytes={MAX_VIDEO_UPLOAD_BYTES}
      data-too-large={VIDEO_TOO_LARGE}
      data-max-captions-bytes={MAX_CAPTIONS_UPLOAD_BYTES}
    >
      <input type="hidden" data-video-upload-id value={value} />

      <div className="cms-video-chosen" data-video-chosen hidden={value === ""}>
        {/* biome-ignore lint/a11y/useMediaCaption: a track is read across origins, which the bucket needn't allow; the captions are named below. */}
        <video
          className="cms-video-player"
          controls
          playsInline
          preload="metadata"
          aria-label="Uploaded video"
          data-video-player
          src={chosen?.url}
          hidden={!chosen}
        />
        <p className="cms-video-missing" data-video-missing hidden={!!chosen}>
          This uploaded video isn't in the library any more. Remove it, then
          choose another.
        </p>
        <div className="cms-video-chosen-row">
          <p className="cms-video-name">
            <span data-video-name>{chosen?.name}</span>
            <span className="cms-video-meta" data-video-meta>
              {chosen?.meta}
            </span>
          </p>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            data-video-remove
          >
            Remove video
          </button>
        </div>
        <div
          className="cms-video-captions"
          data-video-captions
          hidden={!chosen}
        >
          <p className="cms-video-captions-state" data-video-captions-state>
            {chosen?.captions
              ? `Captions: ${chosen.captions}.`
              : "No captions yet."}
          </p>
          <div className="cms-video-actions">
            <select
              className="cms-video-select"
              data-video-captions-language
              aria-label="Captions language"
            >
              <CaptionLanguageOptions />
            </select>
            <button
              type="button"
              className="btn btn-secondary"
              data-video-captions-choose
            >
              Upload captions
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              data-video-captions-remove
              hidden={!chosen?.captions}
            >
              Remove captions
            </button>
            <input
              type="file"
              accept=".vtt,text/vtt"
              data-video-captions-file
              aria-label="Captions file"
              hidden
            />
          </div>
          <span className="cms-field-help">
            A WebVTT (.vtt) file. Captions belong to the video, so a change
            shows everywhere it's used, straight away.
          </span>
        </div>
      </div>

      <div
        className="cms-video-choose"
        data-video-choose-part
        hidden={value !== ""}
      >
        <span className="cms-video-or">Or use a video file</span>
        <div className="cms-video-actions">
          <button
            type="button"
            className="btn btn-secondary"
            data-video-choose
            aria-describedby={idFor("upload-help")}
          >
            Upload a video
          </button>
          <input
            type="file"
            accept="video/mp4,.mp4"
            data-video-file
            aria-label="Video file"
            hidden
          />
          <select
            className="cms-video-select"
            data-video-library
            aria-label="Choose an uploaded video"
            hidden={library.options.length === 0}
          >
            <option value="">Choose an uploaded video</option>
            {library.options.map((option) => (
              <option
                key={option.id}
                value={option.id}
                data-url={option.url}
                data-meta={option.meta}
                data-captions={option.captions ?? undefined}
              >
                {option.name}
              </option>
            ))}
          </select>
        </div>
        <span className="cms-field-help" id={idFor("upload-help")}>
          {VIDEO_UPLOAD_RULE}
        </span>
      </div>

      <UploadProgress />
      {errors.length > 0 && (
        <ul className="cms-field-errors">
          {errors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
    </div>
  );
};
