import { descriptionNote, descriptionPreview } from "@shared/search-preview";
import type { JSX } from "preact";
import { ContentFields } from "../../components/cms/content-fields";
import { DiscardDraft } from "../../components/cms/discard-draft";
import type { FieldError } from "../../components/cms/field-control";
import {
  ImagePicker,
  type PickerImage,
} from "../../components/cms/image-picker";
import { SaveBar } from "../../components/cms/save-bar";
import { StateBadge } from "../../components/cms/state-badge";
import type { VideoLibrary } from "../../components/cms/video-upload";
import { Flash, type FlashField } from "../../components/flash";
import { Icon } from "../../components/icons";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import { getAssetUrl } from "../../services/assets";
import type {
  BlockTypeRecord,
  FieldIssue,
  PageBlock,
  PageOption,
  PageRecord,
  PageSettingsInput,
  PageTypeRecord,
  RecordOptions,
  RevisionConflict,
  UnavailableBlock,
} from "../../services/content";
import type { BlockState } from "../../services/content/draft-changes";
import { normalisePageUrl } from "../../services/content/pages";
import type { FileOption } from "../../services/files";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { blockLabel } from "../../utils/block-title";
import { formatWhen } from "../../utils/format";
import { publishStatus } from "../../utils/publish-status";
import { PageBlocks } from "./page-blocks";

export interface PageFormProps {
  user: User;
  /** The CSRF token bound to the save POST. */
  formCsrfToken: string;
  /** The CSRF token bound to the publish POST. */
  publishCsrfToken: string;
  /** The CSRF token bound to the discard POST. */
  discardCsrfToken?: string;
  /** The CSRF token bound to the preview POST that mints a token. */
  previewCsrfToken: string;
  /** The CSRF token bound to the nav's sign-out POST. */
  navCsrfToken?: string;
  page: PageRecord;
  pageTypes: PageTypeRecord[];
  pageType: PageTypeRecord | null;
  blockTypes: BlockTypeRecord[];
  content: PageBlock[];
  /** The page type's own field values, when it declares fields. */
  pageFields?: Record<string, unknown>;
  /** Validation messages for those fields, keyed by top-level field name. */
  pageFieldErrors?: Map<string, FieldError[]>;
  /** The records a `ref` field offers, keyed by collection name. */
  refOptions?: RecordOptions;
  unavailable: UnavailableBlock[];
  /** The revision the editor loaded; a conflict's revision once one was shown. */
  baseRevisionId: string | null;
  /**
   * Base-revision indices of flagged blocks the editor removed. Re-rendered so
   * a failed save keeps the removal (review round 2).
   */
  removed?: number[];
  /** The newest revision, which is what Publish would make live. */
  latestRevisionId: string | null;
  /** When that revision was saved, for the status line. */
  latestRevisionAt: Date | null;
  /** The revision the site is currently rendering, when there is one. */
  publishedRevisionId: string | null;
  /** When the live revision was saved, for the status line. */
  publishedRevisionAt: Date | null;
  pages: PageOption[];
  /** The files a `link` field and a rich text link may point at. */
  files: FileOption[];
  /**
   * The uploads the page's `image` fields currently reference, keyed by media
   * id. One map serves every block, list row and slot field on the form.
   */
  pickerImages: Map<string, PickerImage>;
  /** Set only when a field here takes uploaded videos. */
  videoLibrary?: VideoLibrary;
  /** The current social image, read on the server for the picker's closed field. */
  socialImage?: PickerImage | null;
  /** The CSRF token bound to `POST /cms/media`, for the picker's drop zone. */
  uploadCsrfToken: string;
  /** Validation messages for the settings fields, keyed by field name. */
  settingsErrors?: Map<string, FieldError[]>;
  /** Validation messages for a block's fields, keyed by the block's index. */
  blockErrors?: Map<number, Map<string, FieldError[]>>;
  /**
   * Whole-block messages (the hero-first rule, the rich-text nesting bound),
   * keyed by the block's index. Shown on the block itself, and linked to from
   * the banner's summary line.
   */
  blockAlerts?: Map<number, string>;
  /** Every content issue, shown as a list above the blocks. */
  contentIssues?: FieldIssue[];
  conflict?: RevisionConflict | null;
  /**
   * True when the issues came from a refused publish rather than a save, so the
   * banner names the action the editor took.
   */
  refusedPublish?: boolean;
  notice?: {
    kind: "success" | "warning";
    message: string;
    /** A second line, e.g. how many empty blocks a save removed. */
    detail?: string;
  } | null;
  /**
   * The settings to show in the fields. Defaults to the page's stored settings;
   * a failed save passes what the editor typed so their input isn't discarded.
   */
  values?: PageSettingsInput & { pageType: string };
  /** How each block differs from the live page; absent when nothing is live. */
  blockStates?: BlockState[];
  /** The blocks to show open; the first one when absent. */
  openBlocks?: number[];
  /** Which half a phone shows first; both are on screen on a wide one. */
  panel?: EditorPanel;
  /** The site's address without its protocol, for the search preview. */
  siteHost?: string;
}

/** The page editor's two halves, which take turns on a narrow screen. */
export type EditorPanel = "content" | "settings";

/**
 * One line in the error banner's list.
 *
 * An issue at `blocks.N` rather than `blocks.N.field` has no control to mark —
 * the hero-first rule and the rich text nesting bound are the two that land
 * there — so it names the block (position and type) and links to the block,
 * which at 390 sits several screens below the banner (review round 2). A field
 * issue names the block the same way — position and the block's human label —
 * then the field, and links to the control the field renders, whose anchor is
 * the block's id prefix plus the field name. Anything else, or a block that
 * isn't on the page, has nothing to link to and stays plain text.
 */
const contentIssueField = (
  issue: FieldIssue,
  blocks: PageBlock[],
  blockTypes: BlockTypeRecord[],
  pageType: PageTypeRecord | null,
): FlashField => {
  // A page field's issue links to its control in the Details section.
  const pageField = /^fields\.([^.]+)/.exec(issue.path);
  if (pageField) {
    const name = pageField[1];
    const definition = pageType?.fields.find((field) => field.name === name);
    if (!definition) return { label: issue.message };
    return {
      id: `cms-page-field-${name}`,
      label: definition.label ?? name,
    };
  }
  const match = /^blocks\.(\d+)(?:\.(.+))?$/.exec(issue.path);
  if (!match) return { label: issue.message };
  const index = Number(match[1]);
  const block = blocks[index];
  const type = block?.type;
  if (typeof type !== "string" || type === "") return { label: issue.message };
  if (match[2] === undefined) {
    const summary = `Block ${index + 1} (${type}): ${issue.message}`;
    // A block the page type doesn't render as a card has no anchor to reach,
    // so the line stays plain text rather than being a link to nowhere.
    return index >= blocks.length
      ? { label: summary }
      : { id: `block-${index + 1}`, label: summary };
  }
  const field = match[2].split(".")[0];
  const definition = blockTypes.find((candidate) => candidate.name === type);
  const fieldLabel =
    definition?.fields.find((candidate) => candidate.name === field)?.label ??
    field;
  // The block's human label, never its slug. A row written before labels were
  // required may have none; `blockLabel` falls back to the humanised name until
  // the site republishes.
  const label = definition
    ? `Block ${index + 1} (${blockLabel(definition)}): ${fieldLabel}`
    : fieldLabel;
  return { id: `cms-block-${index}-${type}-${field}`, label };
};

const SettingsControl = ({
  name,
  label,
  help,
  value,
  errors,
  required,
  textarea,
  live,
  extra,
}: {
  name: string;
  label: string;
  help?: string;
  value: string;
  errors?: FieldError[];
  required?: boolean;
  textarea?: boolean;
  /** The stored value, so the client can tell when the input differs. */
  live?: string;
  /** A line under the field the editor's input can toggle; `id` is described. */
  extra?: { id: string; node: JSX.Element };
}) => {
  const invalid = errors !== undefined && errors.length > 0;
  const helpId = `${name}-help`;
  const errorId = `${name}-error`;
  const described = [
    help ? helpId : null,
    invalid ? errorId : null,
    extra?.id ?? null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="cms-field" data-field-kind="setting">
      <label className="cms-field-label" htmlFor={name}>
        {label}
        {required && <span className="cms-required"> *</span>}
      </label>
      {textarea ? (
        <textarea
          id={name}
          name={name}
          rows={3}
          aria-invalid={invalid ? "true" : undefined}
          aria-describedby={described || undefined}
        >
          {value}
        </textarea>
      ) : (
        <input
          type="text"
          id={name}
          name={name}
          value={value}
          data-url-live={live}
          aria-invalid={invalid ? "true" : undefined}
          aria-describedby={described || undefined}
        />
      )}
      {invalid && (
        <ul className="cms-field-errors" id={errorId}>
          {errors?.map((error, index) => (
            <li key={`${error.path}:${index}`}>{error.message}</li>
          ))}
        </ul>
      )}
      {help && (
        <span className="cms-field-help" id={helpId}>
          {help}
        </span>
      )}
      {extra?.node}
    </div>
  );
};

/**
 * The page editor: the page's settings, its blocks, and publishing alongside.
 *
 * Settings are drafted with the content: the title, SEO description, social
 * image and page type in the revision, the URL in `draft_url`. `page` holds the
 * draft's settings, and Publish makes them live. One save writes both, so the URL a redirect is
 * written for is the one the editor can see, and the content the site will
 * render is the one they just looked at.
 */
export const PageForm = ({
  user,
  formCsrfToken,
  publishCsrfToken,
  discardCsrfToken,
  previewCsrfToken,
  navCsrfToken,
  page,
  pageTypes,
  pageType,
  blockTypes,
  content,
  pageFields,
  pageFieldErrors,
  refOptions,
  unavailable,
  baseRevisionId,
  removed,
  latestRevisionId,
  latestRevisionAt,
  publishedRevisionId,
  publishedRevisionAt,
  pages,
  files,
  pickerImages,
  videoLibrary,
  socialImage,
  uploadCsrfToken,
  settingsErrors,
  blockErrors,
  blockAlerts,
  contentIssues,
  conflict,
  refusedPublish,
  notice,
  values,
  blockStates,
  openBlocks,
  panel = "content",
  siteHost = "",
}: PageFormProps) => {
  const settings = values ?? {
    pageType: page.pageType,
    // A saved address change waits for Publish, so the field shows the draft.
    url: page.draftUrl ?? page.url,
    title: page.title,
    seoDescription: page.seoDescription,
    socialImageId: page.socialImageId,
  };
  const hasDraft = latestRevisionId !== null;
  const upToDate =
    latestRevisionId !== null && latestRevisionId === publishedRevisionId;
  const canPublish = hasDraft && !upToDate;
  const status = publishStatus({
    latestRevisionAt,
    upToDate,
    published: publishedRevisionId !== null,
    publishedRevisionAt,
  });
  // A refused save shows what was typed, which no revision holds.
  const unsavedForm =
    Boolean(conflict) ||
    (!refusedPublish &&
      ((settingsErrors?.size ?? 0) > 0 || (contentIssues?.length ?? 0) > 0));

  // Only a saved draft URL that differs from the live one will redirect on
  // Publish. Earlier moves' redirects are already live and are not mentioned.
  const publishMessage = `The site picks it up within seconds.${
    page.draftUrl !== null && page.draftUrl !== page.url
      ? ` The old address ${page.url} will redirect to ${page.draftUrl}.`
      : ""
  }`;

  // The field starts at the stored address — the draft if one is pending — and
  // the warning compares what is typed with the *live* address, because that is
  // what Publish would move.
  const typedUrl = normalisePageUrl(settings.url);
  const storedUrl = page.draftUrl ?? page.url;
  const moving = typedUrl.ok ? typedUrl.url !== page.url : false;
  const movingTo = typedUrl.ok ? typedUrl.url : settings.url;
  // A saved draft URL sits in the breadcrumb beside the live one; anything
  // typed on top of it is a second, unsaved value.
  const draftPending = page.draftUrl !== null && page.draftUrl !== page.url;
  const unsaved = typedUrl.ok
    ? typedUrl.url !== storedUrl
    : settings.url.trim() !== storedUrl;

  const uneditable = pageType === null;
  const saveLabel = uneditable
    ? null
    : conflict
      ? "Overwrite and save"
      : "Save draft";

  // A site that predates labels has `label = ''` on every block type until it
  // republishes (migration 021). The editor falls back to the humanised name
  // (`blockLabel`), so nothing reads blank — but the names are not the site's
  // own, and this banner says why. Removed types are excluded: they cannot be
  // added, so they are not the editor's problem.
  const blockNamesMissing =
    pageType !== null &&
    blockTypes.some(
      (blockType) =>
        blockType.removedAt === null &&
        blockType.label === "" &&
        pageType.allowedBlocks.includes(blockType.name),
    );

  // The error banner lists every issue: a field links to its control, a whole
  // block links to the block, and an issue with neither (a page-limit rule, an
  // unreadable body) keeps its own message. The "Fix these N fields" line only
  // counts real fields — a whole-block issue has no field to fix, and telling
  // the editor to check marked blocks that aren't marked was the review-round-1
  // failure.
  const issueFields: FlashField[] = [];
  const seenIssueFields = new Set<string>();
  for (const issue of contentIssues ?? []) {
    const field = contentIssueField(issue, content, blockTypes, pageType);
    if (
      field.id?.startsWith("cms-block-") ||
      field.id?.startsWith("cms-page-field-")
    ) {
      if (seenIssueFields.has(field.id)) continue;
      seenIssueFields.add(field.id);
    }
    issueFields.push(field);
  }
  const fieldIssueCount = seenIssueFields.size;
  const fixLine =
    fieldIssueCount === 0
      ? undefined
      : fieldIssueCount === 1
        ? "Fix this field and try again:"
        : `Fix these ${fieldIssueCount} fields and try again:`;

  return (
    <Layout
      title={`${page.title} - ${SITE_NAME}`}
      name="cms"
      description="Edit a page's content and settings."
      canonicalPath={`/cms/pages/${page.id}`}
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        breadcrumb={
          <>
            <a href="/cms/pages">Pages</a> / <span>{page.url}</span>
            {draftPending && (
              <>
                {" "}
                <span>
                  <code>{page.draftUrl}</code> (not published)
                </span>
              </>
            )}
            {unsaved && (
              <>
                {" "}
                <span>(unsaved: {settings.url})</span>
              </>
            )}
          </>
        }
        title={page.title}
        badge={
          <StateBadge
            short
            state={
              publishedRevisionId === null
                ? { kind: "never" }
                : canPublish
                  ? { kind: "draft", since: latestRevisionAt ?? new Date() }
                  : { kind: "live" }
            }
          />
        }
      />

      {notice && (
        <Flash
          tone={notice.kind}
          title={notice.message}
          detail={notice.detail}
          dismissible
        />
      )}

      {conflict && (
        <Flash
          tone="warning"
          title={
            <>
              Someone saved a newer version while this form was open
              {conflict.authorEmail ? ` (${conflict.authorEmail})` : ""}, at{" "}
              {formatWhen(conflict.createdAt)} UTC.
            </>
          }
          detail={
            <>
              Saving now will create another draft on top of theirs.{" "}
              <a href={`/cms/pages/${page.id}`}>Load their version</a> instead
              to start from what they saved.
            </>
          }
          dismissible
        />
      )}

      {uneditable && (
        <Flash
          tone="warning"
          title={
            <>
              The page type <code>{page.pageType}</code> is no longer published,
              so this page can't be edited until it is declared again. Its
              content is kept.
            </>
          }
        />
      )}

      {blockNamesMissing && (
        <Flash
          tone="warning"
          title="Block names are missing. Redeploy the site to publish them."
        />
      )}

      {contentIssues && contentIssues.length > 0 && (
        <Flash
          tone="error"
          title={refusedPublish ? "Couldn't publish." : "Couldn't save draft."}
          detail={fixLine}
          fields={issueFields}
          dismissible
        />
      )}

      {/* Radios rather than buttons, so the switch works without JavaScript.
          They sit outside the form, where a change isn't an edit, and belong
          to it by id, so a save comes back to the same half. */}
      {!uneditable && (
        <fieldset className="cms-panel-switch" data-panel-switch>
          <legend className="sr-only">Show</legend>
          <label>
            <input
              type="radio"
              className="cms-panel-radio"
              name="panel"
              value="content"
              form="cms-page-form"
              checked={panel === "content"}
            />
            Content
          </label>
          <label>
            <input
              type="radio"
              className="cms-panel-radio"
              name="panel"
              value="settings"
              form="cms-page-form"
              checked={panel === "settings"}
            />
            Settings and SEO
          </label>
        </fieldset>
      )}

      {!uneditable && (
        <form
          id="cms-page-form"
          method="POST"
          action={`/cms/pages/${page.id}`}
          className="cms-page-form"
          data-cms-form
        >
          <input type="hidden" name="_csrf" value={formCsrfToken} />
          {/* The whole document, so a save without JavaScript round-trips the
              stored content unchanged. The editor rebuilds this on submit. */}
          <input
            type="hidden"
            name="content"
            value={JSON.stringify(
              pageFields
                ? { blocks: content, fields: pageFields }
                : { blocks: content },
            )}
            data-cms-content
          />
          <input
            type="hidden"
            name="base_revision"
            value={baseRevisionId ?? ""}
          />
          {/* Set by the editor when a save is what stands between them and the
              preview they asked for, so the redirect can bring them back to
              it. Empty on an ordinary save, and ignored without JavaScript. */}
          <input type="hidden" name="after" value="" data-save-after />
          {/* Flagged blocks the editor removed, by base-revision index. The
              client appends to this as Remove is pressed; re-rendered here so
              a failed save keeps the removal. */}
          <input
            type="hidden"
            name="removed_blocks"
            value={(removed ?? []).join(",")}
            data-cms-removed
          />
          {/* The types of empty blocks the client left out of the content, so
              the saved notice can say so. Always empty on render. */}
          <input
            type="hidden"
            name="dropped_blocks"
            value=""
            data-cms-dropped
          />

          {/* Which blocks are open, set by the editor on submit, so a save
              comes back to them. Without JavaScript the first one opens. */}
          <input type="hidden" name="open_blocks" value="" data-open-blocks />

          <div className="editor-layout">
            {/* One grid column: the page's own fields above its blocks. */}
            <div className="cms-page-main" data-panel="content">
              {pageType && pageType.fields.length > 0 && (
                // The page type's own fields. Their container is outside the
                // block list, so `cms-form.ts` reads them into `fields` and
                // never into a block.
                <section
                  className="cms-page-content-section cms-page-fields"
                  aria-label="Details"
                  data-cms-page-fields
                >
                  <h2>Details</h2>
                  <ContentFields
                    fields={pageType.fields}
                    content={pageFields ?? {}}
                    errorsByField={pageFieldErrors}
                    pages={pages}
                    files={files}
                    pickerImages={pickerImages}
                    videoLibrary={videoLibrary}
                    refOptions={refOptions}
                    uploadCsrfToken={uploadCsrfToken}
                    idPrefix="cms-page-field"
                  />
                </section>
              )}
              <section className="cms-page-content-section" aria-label="Blocks">
                <div className="cms-blocks-head">
                  <h2>Blocks</h2>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    data-fold-all
                    hidden
                  >
                    Open all
                  </button>
                </div>
                <noscript>
                  <p className="cms-noscript">
                    Editing rich text, lists and blocks needs JavaScript. You
                    can still save the stored content unchanged.
                  </p>
                </noscript>
                {pageType ? (
                  <PageBlocks
                    pageType={pageType}
                    blockTypes={blockTypes}
                    blocks={content}
                    unavailable={unavailable}
                    errorsByBlock={blockErrors}
                    alertsByBlock={blockAlerts}
                    pages={pages}
                    files={files}
                    pickerImages={pickerImages}
                    videoLibrary={videoLibrary}
                    refOptions={refOptions}
                    uploadCsrfToken={uploadCsrfToken}
                    states={blockStates}
                    openBlocks={openBlocks}
                  />
                ) : (
                  <p className="cms-blocks-empty">
                    The page type isn't published, so its blocks can't be
                    edited.
                  </p>
                )}
              </section>
            </div>

            <section
              className="cms-page-settings"
              aria-label="Settings and SEO"
              data-panel="settings"
            >
              <h2>Settings and SEO</h2>
              <SettingsControl
                name="title"
                label="Title"
                value={settings.title}
                errors={settingsErrors?.get("title")}
                required
              />
              <SettingsControl
                name="seoDescription"
                label="SEO description"
                help={descriptionNote(settings.seoDescription ?? "")}
                value={settings.seoDescription ?? ""}
                errors={settingsErrors?.get("seoDescription")}
                textarea
              />
              <div className="cms-field">
                <span className="cms-field-label">In search results</span>
                <div className="cms-search-preview" data-search-preview>
                  <small>
                    {siteHost}
                    <span data-search-url>{settings.url}</span>
                  </small>
                  <b data-search-title>{settings.title}</b>
                  <span data-search-description>
                    {descriptionPreview(settings.seoDescription ?? "")}
                  </span>
                </div>
              </div>
              <SettingsControl
                name="url"
                label="URL"
                help="The path the page is served at, e.g. /company."
                value={settings.url}
                errors={settingsErrors?.get("url")}
                required
                live={page.url}
                extra={{
                  id: "url-move",
                  node: (
                    <p
                      className="cms-field-help cms-url-move"
                      id="url-move"
                      data-url-move
                      hidden={!moving}
                    >
                      <span aria-hidden="true">⚠ </span>
                      {publishedRevisionId !== null ? (
                        <>
                          Publishing moves this page: <code>{page.url}</code>{" "}
                          will redirect to{" "}
                          <code data-url-move-to>{movingTo}</code>.
                        </>
                      ) : (
                        // A page that has never been published has nothing live
                        // to protect, so its address moves on Save — no
                        // redirect, and no waiting for Publish.
                        <>
                          Saving moves this page to{" "}
                          <code data-url-move-to>{movingTo}</code>.
                        </>
                      )}
                    </p>
                  ),
                }}
              />
              <ImagePicker
                name="socialImageId"
                label="Social image"
                help="Shown when this page is shared on social media. Choose an upload, or drop in a new one."
                value={settings.socialImageId ?? null}
                image={socialImage}
                errors={settingsErrors?.get("socialImageId")}
                uploadCsrfToken={uploadCsrfToken}
              />
              <div className="cms-field" data-field-kind="setting">
                <label className="cms-field-label" htmlFor="pageType">
                  Page type
                </label>
                <select
                  id="pageType"
                  name="pageType"
                  aria-invalid={
                    settingsErrors?.get("pageType") ? "true" : undefined
                  }
                  aria-describedby={
                    settingsErrors?.get("pageType")
                      ? "pageType-error"
                      : undefined
                  }
                >
                  {pageTypes
                    .filter(
                      (candidate) =>
                        candidate.removedAt === null ||
                        candidate.name === settings.pageType,
                    )
                    .map((candidate) => (
                      <option
                        value={candidate.name}
                        key={candidate.id}
                        selected={candidate.name === settings.pageType}
                      >
                        {candidate.label ?? candidate.name}
                      </option>
                    ))}
                  {/* A page whose type a deploy removed still has to show its
                    current type rather than silently switching on save. */}
                  {pageTypes.every(
                    (candidate) => candidate.name !== settings.pageType,
                  ) && (
                    <option value={settings.pageType}>
                      {settings.pageType}
                    </option>
                  )}
                </select>
                {settingsErrors?.get("pageType") && (
                  <ul className="cms-field-errors" id="pageType-error">
                    {settingsErrors.get("pageType")?.map((error, index) => (
                      <li key={`${error.path}:${index}`}>{error.message}</li>
                    ))}
                  </ul>
                )}
              </div>
              {/* Deleting goes through a confirm step that names the page, its
                  redirects and the pages linking to it, rather than deleting
                  on one click. It is a link, not a submit: the save payload
                  doesn't change. */}
              <a
                className="cms-delete-button"
                href={`/cms/pages/${page.id}/delete`}
              >
                Delete page
              </a>
            </section>
          </div>
        </form>
      )}

      <SaveBar
        formId="cms-page-form"
        status={status}
        unsaved={unsavedForm}
        canPublish={canPublish}
        saveLabel={saveLabel}
        publish={{
          action: `/cms/pages/${page.id}/publish`,
          csrfToken: publishCsrfToken,
          revisionId: latestRevisionId,
          title: `Publish '${page.title}'?`,
          message: publishMessage,
        }}
      >
        <a
          className="cms-history-link btn btn-ghost"
          href={`/cms/pages/${page.id}/history`}
        >
          History
        </a>
        {discardCsrfToken &&
          publishedRevisionId &&
          (canPublish || draftPending) && (
            <DiscardDraft
              action={`/cms/pages/${page.id}/discard`}
              csrfToken={discardCsrfToken}
              title={page.title}
            />
          )}
        {/* Preview mints a short-lived token and opens the site in a new tab
              with it, so the editor sees the draft without leaving the CMS.
              Disabled with no draft, and when the draft is already the live
              revision: from a clean page there is no unpublished change to
              preview. The preview guard enables it on the first edit — unsaved
              edits are an unpublished change — and that click saves first.
              Publish stays disabled in the same two cases. */}
        <form
          method="POST"
          action={`/cms/pages/${page.id}/preview`}
          target="_blank"
          rel="noopener"
        >
          <input type="hidden" name="_csrf" value={previewCsrfToken} />
          <button
            type="submit"
            className="cms-preview-button btn btn-secondary"
            disabled={!canPublish}
            aria-describedby={canPublish ? undefined : "publish-status"}
            data-preview-submit
          >
            Preview <Icon name="external-link" size={14} />
            <span className="sr-only">(opens in a new tab)</span>
          </button>
        </form>
      </SaveBar>

      {!uneditable && (
        <>
          <script type="module" src={getAssetUrl("/assets/cms-form.js")} />
          <script type="module" src={getAssetUrl("/assets/page-editor.js")} />
          <script type="module" src={getAssetUrl("/assets/image-picker.js")} />
          {videoLibrary && (
            <script
              type="module"
              src={getAssetUrl("/assets/video-upload.js")}
            />
          )}
        </>
      )}
    </Layout>
  );
};

export interface NewPageFormProps {
  user: User;
  csrfToken: string;
  navCsrfToken?: string;
  pageTypes: PageTypeRecord[];
  values: {
    pageType: string;
    url: string;
    title: string;
    seoDescription: string;
    socialImageId: string;
  };
  errors?: FieldError[];
  /** The current social image, when a failed create kept one. */
  socialImage?: PickerImage | null;
  /** The CSRF token bound to `POST /cms/media`, for the picker's drop zone. */
  uploadCsrfToken: string;
  /**
   * The page "Add page here" was pressed on. The URL starts under it, and the
   * page types are already narrowed to the ones it allows.
   */
  parent?: Pick<PageRecord, "id" | "title" | "url"> | null;
}

/** The create form: a page type and the settings it starts with. */
export const NewPageForm = ({
  user,
  csrfToken,
  navCsrfToken,
  pageTypes,
  values,
  errors,
  socialImage,
  uploadCsrfToken,
  parent = null,
}: NewPageFormProps) => {
  const errorsByField = new Map<string, FieldError[]>();
  for (const error of errors ?? []) {
    const list = errorsByField.get(error.path) ?? [];
    list.push(error);
    errorsByField.set(error.path, list);
  }

  return (
    <Layout
      title={`New page - ${SITE_NAME}`}
      name="cms"
      description="Create a page."
      canonicalPath="/cms/pages/new"
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        breadcrumb={
          <>
            <a href="/cms/pages">Pages</a> /{" "}
            {parent && (
              <>
                <a href={`/cms/pages#page-${parent.id}`}>{parent.title}</a> /{" "}
              </>
            )}
            <span>New</span>
          </>
        }
        title={parent ? `New page under ${parent.title}` : "New page"}
        description="Pick a page type, then choose the URL, title and SEO settings. You'll add blocks on the next screen, and nothing goes live until you publish."
      />

      {pageTypes.length === 0 ? (
        <Flash
          tone="warning"
          title="No page types are published yet."
          detail="Deploy the site, or check that its publish step ran against this database."
        />
      ) : (
        <form
          method="POST"
          action="/cms/pages/new"
          className="cms-page-form cms-new-page-form"
        >
          <input type="hidden" name="_csrf" value={csrfToken} />
          {parent && <input type="hidden" name="parent" value={parent.id} />}
          <div className="cms-field" data-field-kind="setting">
            <label className="cms-field-label" htmlFor="pageType">
              Page type
              <span className="cms-required"> *</span>
            </label>
            <select
              id="pageType"
              name="pageType"
              aria-invalid={errorsByField.get("pageType") ? "true" : undefined}
              aria-describedby={
                errorsByField.get("pageType") ? "pageType-error" : undefined
              }
            >
              {pageTypes
                .filter((candidate) => candidate.removedAt === null)
                .map((candidate) => (
                  <option
                    value={candidate.name}
                    key={candidate.id}
                    selected={candidate.name === values.pageType}
                  >
                    {candidate.label ?? candidate.name}
                  </option>
                ))}
            </select>
            {errorsByField.get("pageType") && (
              <ul className="cms-field-errors" id="pageType-error">
                {errorsByField.get("pageType")?.map((error, index) => (
                  <li key={`${error.path}:${index}`}>{error.message}</li>
                ))}
              </ul>
            )}
          </div>
          <SettingsControl
            name="url"
            label="URL"
            help="The path the page is served at, e.g. /company."
            value={values.url}
            errors={errorsByField.get("url")}
            required
          />
          <SettingsControl
            name="title"
            label="Title"
            value={values.title}
            errors={errorsByField.get("title")}
            required
          />
          <SettingsControl
            name="seoDescription"
            label="SEO description"
            help="Used for the meta description and social cards."
            value={values.seoDescription}
            errors={errorsByField.get("seoDescription")}
            textarea
          />
          <ImagePicker
            name="socialImageId"
            label="Social image"
            help="Shown when this page is shared on social media. Choose an upload, or drop in a new one."
            value={values.socialImageId}
            image={socialImage}
            errors={errorsByField.get("socialImageId")}
            uploadCsrfToken={uploadCsrfToken}
          />
          <button type="submit" className="cms-save btn btn-primary">
            Create page
          </button>
        </form>
      )}
      {pageTypes.length > 0 && (
        <script type="module" src={getAssetUrl("/assets/image-picker.js")} />
      )}
    </Layout>
  );
};

export interface PageUnavailableProps {
  user: User;
  page: PageRecord;
  navCsrfToken?: string;
}

/** A page whose page type a deploy removed: flagged, read-only, kept. */
export const PageUnavailable = ({
  user,
  page,
  navCsrfToken,
}: PageUnavailableProps) => (
  <Layout
    title={`${page.title} - ${SITE_NAME}`}
    name="cms"
    description="A page that can't be edited."
    canonicalPath={`/cms/pages/${page.id}`}
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      breadcrumb={
        <>
          <a href="/cms/pages">Pages</a> / <span>{page.url}</span>
        </>
      }
      title={page.title}
    />
    <Flash
      tone="warning"
      title={
        <>
          The page type <code>{page.pageType}</code> is no longer published.
          This page's content is kept but cannot be edited until it is declared
          again.
        </>
      }
    />
    {/* Without a published type there is no form and no settings box, so the
        page's only remaining action sits here, under the warning. */}
    <a className="cms-delete-button" href={`/cms/pages/${page.id}/delete`}>
      Delete page
    </a>
  </Layout>
);
