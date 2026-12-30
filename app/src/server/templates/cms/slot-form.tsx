import { ContentFields } from "../../components/cms/content-fields";
import { DiscardDraft } from "../../components/cms/discard-draft";
import type { FieldError } from "../../components/cms/field-control";
import type { PickerImage } from "../../components/cms/image-picker";
import { SaveBar } from "../../components/cms/save-bar";
import type { VideoLibrary } from "../../components/cms/video-upload";
import { Flash, type FlashField } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import { getAssetUrl } from "../../services/assets";
import type {
  BlockTypeRecord,
  FieldIssue,
  RecordOptions,
  RevisionConflict,
  SlotRecord,
} from "../../services/content";
import type { FileOption } from "../../services/files";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { formatWhen } from "../../utils/format";
import { publishStatus } from "../../utils/publish-status";
import { slotTitle } from "../../utils/slot-title";

export interface SlotFormProps {
  user: User;
  /** The CSRF token bound to this form's save POST. */
  formCsrfToken: string;
  /** The CSRF token bound to the publish POST. */
  publishCsrfToken: string;
  /** The CSRF token bound to the discard POST. */
  discardCsrfToken?: string;
  /** The CSRF token bound to the nav's sign-out POST. */
  navCsrfToken?: string;
  slot: SlotRecord;
  blockType: BlockTypeRecord;
  content: Record<string, unknown>;
  /** The revision the editor loaded; a conflict's revision once one was shown. */
  baseRevisionId: string | null;
  /** The newest revision, which is what Publish would make live. */
  latestRevisionId: string | null;
  /** When that revision was saved, for the status line. */
  latestRevisionAt: Date | null;
  /** The revision the site is currently rendering, when there is one. */
  publishedRevisionId: string | null;
  /** When the live revision was saved, for the status line. */
  publishedRevisionAt: Date | null;
  /** Fields present in the saved content but no longer published (Q4). */
  removedFieldNames: string[];
  /**
   * The uploads the slot's `image` fields currently reference, keyed by media
   * id. One map serves the top-level fields and every list row.
   */
  pickerImages: Map<string, PickerImage>;
  /** Set only when a field here takes uploaded videos. */
  videoLibrary?: VideoLibrary;
  /** The records a `ref` field offers, keyed by collection name. */
  refOptions?: RecordOptions;
  /** The files a `link` field and a rich text link may point at. */
  files?: FileOption[];
  /** The CSRF token bound to `POST /cms/media`, for the pickers' drop zones. */
  uploadCsrfToken: string;
  errors?: FieldIssue[];
  conflict?: RevisionConflict | null;
  /**
   * True when the errors came from a refused publish rather than a save, so the
   * banner names the action the editor took.
   */
  refusedPublish?: boolean;
  /** A one-line outcome from a save, publish or restore. */
  notice?: { kind: "success" | "warning"; message: string } | null;
}

/** The top-level field a dotted issue path points at: `gallery.0.mediaId` → `gallery`. */
const topLevelField = (path: string): string => path.split(".")[0];

export const SlotForm = ({
  user,
  formCsrfToken,
  publishCsrfToken,
  discardCsrfToken,
  navCsrfToken,
  slot,
  blockType,
  content,
  baseRevisionId,
  latestRevisionId,
  latestRevisionAt,
  publishedRevisionId,
  publishedRevisionAt,
  removedFieldNames,
  pickerImages,
  videoLibrary,
  refOptions,
  files,
  uploadCsrfToken,
  errors,
  conflict,
  refusedPublish,
  notice,
}: SlotFormProps) => {
  const labelFor = (name: string): string => {
    const field = blockType.fields.find((candidate) => candidate.name === name);
    return field?.label ?? field?.name ?? name;
  };

  // Whether there is something to publish, and what the last publish left live.
  // A publish is a no-op when the newest revision is already the published one,
  // so the button is disabled rather than allowed to churn the version counter.
  const hasDraft = latestRevisionId !== null;
  const upToDate =
    latestRevisionId !== null && latestRevisionId === publishedRevisionId;
  // Publish is the committing action only when it would actually do something;
  // otherwise it is a greyed secondary button with a reason beside it.
  const canPublish = hasDraft && !upToDate;
  const status = publishStatus({
    latestRevisionAt,
    upToDate,
    published: publishedRevisionId !== null,
    publishedRevisionAt,
  });
  // A refused save shows what was typed, which no revision holds.
  const unsaved =
    Boolean(conflict) || (!refusedPublish && (errors?.length ?? 0) > 0);

  const errorsByField = new Map<string, FieldError[]>();
  for (const issue of errors ?? []) {
    const name = topLevelField(issue.path);
    const list = errorsByField.get(name) ?? [];
    list.push({ path: issue.path, message: issue.message });
    errorsByField.set(name, list);
  }

  // The error banner links each invalid field once, to the control it belongs
  // to. An issue outside the block's fields (`(content)`, `(form)`) has no
  // control to reach, so it keeps its own message as plain text.
  const issueFields: FlashField[] = [];
  const seenIssueFields = new Set<string>();
  for (const issue of errors ?? []) {
    const name = topLevelField(issue.path);
    if (!blockType.fields.some((candidate) => candidate.name === name)) {
      issueFields.push({ label: issue.message });
      continue;
    }
    const id = `cms-field-${name}`;
    if (seenIssueFields.has(id)) continue;
    seenIssueFields.add(id);
    issueFields.push({ id, label: labelFor(name) });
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
      title={`${slotTitle(slot)} - ${SITE_NAME}`}
      name="cms"
      description="Edit a slot's content."
      canonicalPath={`/cms/slots/${slot.id}`}
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        breadcrumb={
          <>
            <a href="/cms/slots">Shared content</a> /{" "}
            <span>{slotTitle(slot)}</span>
          </>
        }
        title={slotTitle(slot)}
        after={
          <p className="cms-slot-meta">
            <code>{slot.name}</code> · block <code>{blockType.name}</code>
          </p>
        }
      />

      {slot.removedAt && (
        <Flash
          tone="warning"
          title="This slot is no longer declared in the site's code. Its saved content is kept and can still be edited, but the site no longer reads it."
        />
      )}

      {notice && (
        <Flash tone={notice.kind} title={notice.message} dismissible />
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
              <a href={`/cms/slots/${slot.id}`}>Load their version</a> instead
              to start from what they saved.
            </>
          }
          dismissible
        />
      )}

      {errors && errors.length > 0 && (
        <Flash
          tone="error"
          title={refusedPublish ? "Couldn't publish." : "Couldn't save draft."}
          detail={fixLine}
          fields={issueFields}
          dismissible
        />
      )}

      {removedFieldNames.length > 0 && (
        <Flash
          tone="warning"
          title="These fields are no longer defined in code."
          detail="Their saved values are kept as they are and cannot be edited here:"
        >
          <ul className="flash-fields">
            {removedFieldNames.map((name) => (
              <li key={name}>
                <code>{name}</code>
              </li>
            ))}
          </ul>
        </Flash>
      )}

      <form
        id="cms-slot-form"
        method="POST"
        action={`/cms/slots/${slot.id}`}
        className="cms-slot-form"
        data-cms-form
      >
        <input type="hidden" name="_csrf" value={formCsrfToken} />
        {/* The whole document, so a save without JavaScript round-trips the
            stored content unchanged. The editor rebuilds this on submit. */}
        <input
          type="hidden"
          name="content"
          value={JSON.stringify(content)}
          data-cms-content
        />
        {/* The revision the editor loaded. A save writes only when this is still
            the newest; a conflict re-renders this as the newer revision, so the
            next save is a deliberate overwrite of the version they saw. */}
        <input
          type="hidden"
          name="base_revision"
          value={baseRevisionId ?? ""}
        />

        <noscript>
          <p className="cms-noscript">
            Editing rich text and lists needs JavaScript. You can still save the
            stored content unchanged.
          </p>
        </noscript>

        <ContentFields
          fields={blockType.fields}
          content={content}
          errorsByField={errorsByField}
          pickerImages={pickerImages}
          videoLibrary={videoLibrary}
          refOptions={refOptions}
          files={files}
          uploadCsrfToken={uploadCsrfToken}
        />
      </form>

      <SaveBar
        formId="cms-slot-form"
        status={status}
        unsaved={unsaved}
        canPublish={canPublish}
        saveLabel={conflict ? "Overwrite and save" : "Save draft"}
        publish={{
          action: `/cms/slots/${slot.id}/publish`,
          csrfToken: publishCsrfToken,
          revisionId: latestRevisionId,
          title: `Publish '${slotTitle(slot)}'?`,
          message: "The site picks it up within seconds.",
        }}
      >
        <a
          className="cms-history-link btn btn-ghost"
          href={`/cms/slots/${slot.id}/history`}
        >
          History
        </a>
        {discardCsrfToken && canPublish && publishedRevisionId && (
          <DiscardDraft
            action={`/cms/slots/${slot.id}/discard`}
            csrfToken={discardCsrfToken}
            title={slotTitle(slot)}
          />
        )}
      </SaveBar>

      <script type="module" src={getAssetUrl("/assets/cms-form.js")} />
      <script type="module" src={getAssetUrl("/assets/image-picker.js")} />
      {videoLibrary && (
        <script type="module" src={getAssetUrl("/assets/video-upload.js")} />
      )}
    </Layout>
  );
};

export interface SlotUnavailableProps {
  user: User;
  slot: SlotRecord;
  navCsrfToken?: string;
}

/** A slot whose block type is gone (Q4): flagged, not editable, not deleted. */
export const SlotUnavailable = ({
  user,
  slot,
  navCsrfToken,
}: SlotUnavailableProps) => (
  <Layout
    title={`${slotTitle(slot)} - ${SITE_NAME}`}
    name="cms"
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <p className="cms-breadcrumb">
      <a href="/cms/slots">Shared content</a> / <span>{slotTitle(slot)}</span>
    </p>
    <h1>{slotTitle(slot)}</h1>
    <Flash
      tone="warning"
      title={
        <>
          The block type <code>{slot.blockName}</code> for this slot is no
          longer published. Its saved content is kept but cannot be edited until
          it is declared again.
        </>
      }
    />
  </Layout>
);
