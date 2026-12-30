import {
  MAX_FILE_NAME_LENGTH,
  MAX_VIDEO_UPLOAD_BYTES,
} from "@alexpricedev/billet-cms/contract";
import type { ComponentChildren } from "preact";
import {
  FilenameChip,
  UsageList,
  usageSummary,
} from "../../components/cms/usage-list";
import {
  CaptionLanguageOptions,
  UploadProgress,
  VIDEO_TOO_LARGE,
  VIDEO_UPLOAD_RULE,
} from "../../components/cms/video-upload";
import { Flash } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import { getAssetUrl } from "../../services/assets";
import type { ContentUsage } from "../../services/content/usage";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import type { VideoIssue, VideoRecord } from "../../services/videos";
import {
  formatDay,
  formatDuration,
  formatFileSize,
  formatWhen,
} from "../../utils/format";

/** A one-line outcome, shown above the screen's content. */
export interface VideoNotice {
  kind: "success" | "warning";
  message: string;
}

const issueFor = (
  issues: VideoIssue[] | undefined,
  field: VideoIssue["field"],
) => issues?.find((issue) => issue.field === field)?.message ?? null;

/**
 * A form that sends one video. The script sends the file by itself, with
 * progress, then opens the video's page by submitting this form as the plain GET
 * it is; the file input has no name, so it adds nothing to that address.
 */
const SendVideoForm = ({
  url,
  csrfToken,
  inputId,
  label,
  help,
  action,
}: {
  url: string;
  csrfToken: string;
  inputId: string;
  label: string;
  help: ComponentChildren;
  action: string;
}) => (
  <form
    method="GET"
    className="form-card"
    data-video-send
    data-url={url}
    data-upload-csrf={csrfToken}
    data-max-bytes={MAX_VIDEO_UPLOAD_BYTES}
    data-too-large={VIDEO_TOO_LARGE}
  >
    <div className="form-card-body">
      <noscript>
        <p className="cms-noscript">Uploading a video needs JavaScript.</p>
      </noscript>
      <div className="form-field">
        <label htmlFor={inputId}>
          {label} <span className="cms-required">*</span>
        </label>
        <input
          id={inputId}
          type="file"
          accept="video/mp4,.mp4"
          required
          aria-describedby={`${inputId}-help`}
          data-video-file
        />
        <p className="cms-field-help" id={`${inputId}-help`}>
          {help}
        </p>
      </div>
      <UploadProgress />
    </div>
    <div className="form-card-footer">
      <button type="submit" className="btn btn-primary">
        {action}
      </button>
    </div>
  </form>
);

const UploadScript = () => (
  <script type="module" src={getAssetUrl("/assets/video-upload.js")} />
);

export interface VideosListProps {
  user: User;
  /** The CSRF token bound to the upload POST. */
  uploadCsrfToken: string;
  /** The CSRF token bound to the nav's sign-out POST. */
  navCsrfToken?: string;
  videos: VideoRecord[];
  /** The search the list is filtered by, echoed into the box. */
  search: string;
  notice?: VideoNotice | null;
}

/** The video library: every video, a search, and the upload form. */
export const VideosList = ({
  user,
  uploadCsrfToken,
  navCsrfToken,
  videos,
  search,
  notice,
}: VideosListProps) => (
  <Layout
    title={`Videos - ${SITE_NAME}`}
    name="cms"
    description="Upload and manage the videos the site plays."
    canonicalPath="/cms/videos"
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      title="Videos"
      description="Upload a video once and use it in any field that takes one. Replacing a video changes it everywhere it's used."
    />

    {notice && <Flash tone={notice.kind} title={notice.message} dismissible />}

    <section className="cms-page" aria-labelledby="videos-upload-heading">
      <h2 id="videos-upload-heading">Upload a video</h2>
      <SendVideoForm
        url="/cms/videos/upload"
        csrfToken={uploadCsrfToken}
        inputId="video-upload"
        label="Video"
        action="Upload"
        help={`${VIDEO_UPLOAD_RULE} It takes the file's name, which you can change afterwards.`}
      />
    </section>

    <section className="cms-page" aria-labelledby="videos-heading">
      <h2 id="videos-heading">All videos</h2>
      <form method="GET" action="/cms/videos" className="cms-record-search">
        <label className="sr-only" htmlFor="videos-search">
          Search videos
        </label>
        <input
          type="search"
          id="videos-search"
          name="q"
          value={search}
          placeholder="Search by name or filename"
        />
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
        {search !== "" && (
          <a className="btn btn-ghost" href="/cms/videos">
            Clear
          </a>
        )}
      </form>

      {videos.length === 0 ? (
        search !== "" ? (
          <div className="cms-empty-card" role="status">
            No videos match "{search}".
          </div>
        ) : (
          <div className="empty-state" role="status">
            <span className="empty-state-title">No videos yet</span>
            <span>Upload one above, or from a video field on a page.</span>
          </div>
        )
      ) : (
        <ul className="cms-file-list">
          {videos.map((video) => (
            <li key={video.id} className="cms-file-row">
              <a className="cms-file-name" href={`/cms/videos/${video.id}`}>
                {video.name}
              </a>
              <FilenameChip filename={video.filename} />
              <span className="cms-file-meta">
                {formatDuration(video.durationSeconds)} ·{" "}
                {formatFileSize(video.byteSize)} · {formatDay(video.updatedAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
    <UploadScript />
  </Layout>
);

export interface VideoDetailProps {
  user: User;
  /** The CSRF token bound to each of the page's own writes. */
  tokens: { rename: string; captions: string; replace: string };
  navCsrfToken?: string;
  video: VideoRecord;
  usage: ContentUsage[];
  notice?: VideoNotice | null;
  /** A refused rename or captions upload, with what the editor chose. */
  refused?: { name?: string; language?: string; issues: VideoIssue[] } | null;
}

/** One video: the player, its name, captions, a replace, uses and delete. */
export const VideoDetail = ({
  user,
  tokens,
  navCsrfToken,
  video,
  usage,
  notice,
  refused,
}: VideoDetailProps) => {
  const nameError = issueFor(refused?.issues, "name");
  const captionsError = issueFor(refused?.issues, "captions");
  return (
    <Layout
      title={`${video.name} - Videos - ${SITE_NAME}`}
      name="cms"
      description="Play, rename, caption, replace or delete a video."
      canonicalPath={`/cms/videos/${video.id}`}
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        breadcrumb={
          <>
            <a href="/cms/videos">Videos</a> / <span>{video.name}</span>
          </>
        }
        title={video.name}
        description={
          usage.length === 0 ? (
            "Nothing uses it."
          ) : (
            <>
              <a href="#uses">Used by {usageSummary(usage)}</a>.
            </>
          )
        }
        after={
          <p className="cms-media-meta">
            Video id <code>{video.id}</code>
          </p>
        }
      />

      {notice && (
        <Flash tone={notice.kind} title={notice.message} dismissible />
      )}

      <section className="cms-page" aria-labelledby="video-current-heading">
        <h2 id="video-current-heading">Current video</h2>
        {/* biome-ignore lint/a11y/useMediaCaption: a track is read across origins, which the bucket needn't allow; the captions are linked below. */}
        <video
          className="cms-video-player"
          controls
          playsInline
          preload="metadata"
          aria-label={video.name}
          src={video.url}
        />
        <dl className="cms-file-facts">
          <dt>Filename</dt>
          <dd>
            <code>{video.filename}</code>
          </dd>
          <dt>Length</dt>
          <dd>{formatDuration(video.durationSeconds)}</dd>
          <dt>Dimensions</dt>
          <dd>
            {video.width}×{video.height}
          </dd>
          <dt>Size</dt>
          <dd>{formatFileSize(video.byteSize)}</dd>
          <dt>Updated</dt>
          <dd>{formatWhen(video.updatedAt)} UTC</dd>
        </dl>
      </section>

      <section className="cms-page" aria-labelledby="video-name-heading">
        <h2 id="video-name-heading">Name</h2>
        <form
          method="POST"
          action={`/cms/videos/${video.id}`}
          className="form-card"
        >
          <input type="hidden" name="_csrf" value={tokens.rename} />
          <div className="form-card-body">
            <div className="form-field">
              <label htmlFor="video-rename">
                Name <span className="cms-required">*</span>
              </label>
              <input
                id="video-rename"
                name="name"
                type="text"
                value={refused?.name ?? video.name}
                required
                maxLength={MAX_FILE_NAME_LENGTH}
                aria-invalid={nameError ? "true" : undefined}
                aria-describedby={
                  nameError ? "video-rename-error" : "video-rename-help"
                }
              />
              {nameError && (
                <ul className="cms-field-errors" id="video-rename-error">
                  <li>{nameError}</li>
                </ul>
              )}
              <p className="cms-field-help" id="video-rename-help">
                What editors see when they choose a video. Visitors get the
                title typed beside it on each page.
              </p>
            </div>
          </div>
          <div className="form-card-footer">
            <button type="submit" className="cms-save btn btn-primary">
              Save name
            </button>
          </div>
        </form>
      </section>

      <section className="cms-page" aria-labelledby="video-captions-heading">
        <h2 id="video-captions-heading">Captions</h2>
        <form
          method="POST"
          action="/cms/videos/captions"
          encType="multipart/form-data"
          className="form-card"
        >
          <input type="hidden" name="_csrf" value={tokens.captions} />
          <input type="hidden" name="video" value={video.id} />
          <div className="form-card-body">
            <p>
              {video.captions ? (
                <>
                  This video has {video.captions.label} captions.{" "}
                  <a href={video.captions.url} target="_blank" rel="noopener">
                    Open the file
                  </a>
                </>
              ) : (
                "This video has no captions."
              )}
            </p>
            <div className="form-field">
              <label htmlFor="video-captions">
                Captions file <span className="cms-required">*</span>
              </label>
              <input
                id="video-captions"
                name="captions"
                type="file"
                accept=".vtt,text/vtt"
                required
                aria-invalid={captionsError ? "true" : undefined}
                aria-describedby={
                  captionsError ? "video-captions-error" : "video-captions-help"
                }
              />
              {captionsError && (
                <ul className="cms-field-errors" id="video-captions-error">
                  <li>{captionsError}</li>
                </ul>
              )}
              <p className="cms-field-help" id="video-captions-help">
                A WebVTT (.vtt) file. It shows everywhere the video is used as
                soon as it is uploaded, with nothing to publish.
              </p>
            </div>
            <div className="form-field">
              <label htmlFor="video-captions-language">Language</label>
              <select id="video-captions-language" name="language">
                <CaptionLanguageOptions
                  selected={refused?.language ?? video.captions?.language}
                />
              </select>
            </div>
          </div>
          <div className="form-card-footer">
            <button type="submit" className="btn btn-secondary">
              {video.captions ? "Replace captions" : "Upload captions"}
            </button>
            {video.captions && (
              <button
                type="submit"
                name="remove"
                value="1"
                className="btn btn-ghost"
                formNoValidate
              >
                Remove captions
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="cms-page" aria-labelledby="video-replace-heading">
        <h2 id="video-replace-heading">Replace</h2>
        <SendVideoForm
          url={`/cms/videos/${video.id}/replace`}
          csrfToken={tokens.replace}
          inputId="video-replace"
          label="New video"
          action="Replace video"
          help={`${VIDEO_UPLOAD_RULE} It plays everywhere this video is used as soon as it is uploaded, with nothing to publish.${
            video.captions ? " The captions stay, so check they still fit." : ""
          }`}
        />
      </section>

      <section
        id="uses"
        className="cms-page cms-file-uses"
        aria-labelledby="video-uses-heading"
      >
        <h2 id="video-uses-heading">Used by</h2>
        {usage.length === 0 ? (
          <p className="cms-delete-none">
            No page, shared content or record uses this video.
          </p>
        ) : (
          <UsageList usage={usage} />
        )}
        <p>
          <a
            className="cms-delete-button"
            href={`/cms/videos/${video.id}/delete`}
          >
            Delete video
          </a>
        </p>
      </section>
      <UploadScript />
    </Layout>
  );
};

export interface VideoDeleteConfirmProps {
  user: User;
  csrfToken: string;
  navCsrfToken?: string;
  video: VideoRecord;
  usage: ContentUsage[];
  /** True when a delete was refused because a use appeared after this loaded. */
  changed?: boolean;
}

/** The confirm step before a video is deleted; see `FileDeleteConfirm`. */
export const VideoDeleteConfirm = ({
  user,
  csrfToken,
  navCsrfToken,
  video,
  usage,
  changed,
}: VideoDeleteConfirmProps) => (
  <Layout
    title={`Delete ${video.name} - ${SITE_NAME}`}
    name="cms"
    description="Confirm deleting a video."
    canonicalPath={`/cms/videos/${video.id}/delete`}
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      breadcrumb={
        <>
          <a href="/cms/videos">Videos</a> /{" "}
          <a href={`/cms/videos/${video.id}`}>{video.name}</a> /{" "}
          <span>Delete</span>
        </>
      }
      title={`Delete “${video.name}”?`}
    />

    {changed && (
      <Flash
        tone="warning"
        title="Something started using this video since the page loaded. Check the list again."
        dismissible
      />
    )}

    <section className="cms-delete" aria-label="Confirm delete">
      <ul className="cms-delete-effects">
        <li>
          {video.captions
            ? "The video and its captions are removed from the bucket, and it stops playing."
            : "The video is removed from the bucket, and it stops playing."}{" "}
          This can't be undone.
        </li>
        <li>Anywhere that uses it shows no video on the site.</li>
      </ul>

      {usage.length === 0 ? (
        <p className="cms-delete-none">Nothing uses it.</p>
      ) : (
        <>
          <div className="cms-delete-group">
            <h2>Used by {usageSummary(usage)}</h2>
            <UsageList usage={usage} />
          </div>
          <p className="cms-delete-note">
            These lose their video once it is gone, and can't be saved or
            published until someone chooses another or removes it.
          </p>
        </>
      )}

      <div className="cms-delete-actions">
        <form method="POST" action={`/cms/videos/${video.id}/delete`}>
          <input type="hidden" name="_csrf" value={csrfToken} />
          <input type="hidden" name="uses" value={String(usage.length)} />
          <button type="submit" className="btn btn-danger-solid">
            {usage.length === 0 ? "Delete video" : "Delete anyway"}
          </button>
        </form>
        <a className="btn btn-secondary" href={`/cms/videos/${video.id}`}>
          Cancel
        </a>
      </div>
    </section>
  </Layout>
);
