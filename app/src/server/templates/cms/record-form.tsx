import { ContentFields } from "../../components/cms/content-fields";
import { DiscardDraft } from "../../components/cms/discard-draft";
import type { FieldError } from "../../components/cms/field-control";
import type { PickerImage } from "../../components/cms/image-picker";
import { Flash, type FlashField } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import { getAssetUrl } from "../../services/assets";
import type {
  CollectionRecord,
  FieldIssue,
  RecordOptions,
  RevisionConflict,
} from "../../services/content";
import type { FileOption } from "../../services/files";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { formatWhen } from "../../utils/format";
import { publishReason, publishStatusLine } from "../../utils/publish-status";

export interface RecordFormProps {
  user: User;
  navCsrfToken?: string;
  collection: CollectionRecord;
  /** The record being edited, or `null` for a new one (`/new`). */
  record: { id: string; title: string } | null;
  /** CSRF tokens bound to each POST the page can make; absent for a new record. */
  tokens: {
    save: string;
    publish?: string;
    discard?: string;
    unpublish?: string;
    duplicate?: string;
    delete?: string;
    upload: string;
  };
  content: Record<string, unknown>;
  baseRevisionId: string | null;
  latestRevisionId: string | null;
  latestRevisionAt: Date | null;
  publishedRevisionId: string | null;
  publishedRevisionAt: Date | null;
  removedFieldNames: string[];
  pickerImages: Map<string, PickerImage>;
  refOptions: RecordOptions;
  /** The files a `link` field and a rich text link may point at. */
  files?: FileOption[];
  errors?: FieldIssue[];
  conflict?: RevisionConflict | null;
  refusedPublish?: boolean;
  notice?: { kind: "success" | "warning"; message: string } | null;
}

const topLevelField = (path: string): string => path.split(".")[0];

/**
 * One record's editor: the collection's fields, generated like a slot's, with
 * Save, Publish, Unpublish, Duplicate and Delete. A new record has only Save —
 * there is nothing to publish, copy or delete until its first draft exists. There is no
 * Preview: a collection is data many pages render, so a record has no page of
 * its own to open.
 */
export const RecordForm = ({
  user,
  navCsrfToken,
  collection,
  record,
  tokens,
  content,
  baseRevisionId,
  latestRevisionId,
  latestRevisionAt,
  publishedRevisionId,
  publishedRevisionAt,
  removedFieldNames,
  pickerImages,
  refOptions,
  files,
  errors,
  conflict,
  refusedPublish,
  notice,
}: RecordFormProps) => {
  const listPath = `/cms/collections/${collection.name}`;
  const action = record ? `/cms/records/${record.id}` : `${listPath}/new`;
  const title = record ? record.title || "Untitled" : "New record";
  const labelFor = (name: string): string => {
    const field = collection.fields.find((f) => f.name === name);
    return field?.label ?? field?.name ?? name;
  };

  const hasDraft = latestRevisionId !== null;
  const upToDate =
    latestRevisionId !== null && latestRevisionId === publishedRevisionId;
  const canPublish = hasDraft && !upToDate;
  const status = publishStatusLine({
    latestRevisionAt,
    upToDate,
    published: publishedRevisionId !== null,
    publishedRevisionAt,
  });
  const publishWhy = record ? publishReason(hasDraft, upToDate) : null;

  const errorsByField = new Map<string, FieldError[]>();
  const issueFields: FlashField[] = [];
  const seen = new Set<string>();
  for (const issue of errors ?? []) {
    const name = topLevelField(issue.path);
    const list = errorsByField.get(name) ?? [];
    list.push({ path: issue.path, message: issue.message });
    errorsByField.set(name, list);
    if (!collection.fields.some((field) => field.name === name)) {
      issueFields.push({ label: issue.message });
      continue;
    }
    const id = `cms-field-${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    issueFields.push({ id, label: labelFor(name) });
  }
  const fixLine =
    seen.size === 0
      ? undefined
      : seen.size === 1
        ? "Fix this field and try again:"
        : `Fix these ${seen.size} fields and try again:`;

  return (
    <Layout
      title={`${title} - ${collection.label} - ${SITE_NAME}`}
      name="cms"
      description={`Edit a record in ${collection.label}.`}
      canonicalPath={action}
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        breadcrumb={
          <>
            <a href="/cms/collections">Collections</a> /{" "}
            <a href={listPath}>{collection.label}</a> / <span>{title}</span>
          </>
        }
        title={title}
      />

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
              <a href={action}>Load their version</a> instead to start from what
              they saved.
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
        id="cms-record-form"
        method="POST"
        action={action}
        className="cms-slot-form"
        data-cms-form
      >
        <input type="hidden" name="_csrf" value={tokens.save} />
        <input
          type="hidden"
          name="content"
          value={JSON.stringify(content)}
          data-cms-content
        />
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
          fields={collection.fields}
          content={content}
          errorsByField={errorsByField}
          pickerImages={pickerImages}
          refOptions={refOptions}
          files={files}
          uploadCsrfToken={tokens.upload}
        />
      </form>

      <section className="cms-actions" aria-label="Publishing">
        {record && (
          <p className="cms-publish-status" role="status">
            {status}
          </p>
        )}
        <div className="cms-action-buttons">
          <button
            type="submit"
            form="cms-record-form"
            className={`cms-save btn ${canPublish ? "btn-secondary" : "btn-primary"}`}
          >
            {conflict ? "Overwrite and save" : "Save draft"}
          </button>
          {record && tokens.publish && (
            <form
              method="POST"
              action={`/cms/records/${record.id}/publish`}
              data-confirm="The site picks it up within seconds."
              data-confirm-title={`Publish '${title}'?`}
              data-confirm-label="Publish"
              data-confirm-danger="false"
            >
              <input type="hidden" name="_csrf" value={tokens.publish} />
              <input
                type="hidden"
                name="revision"
                value={latestRevisionId ?? ""}
              />
              <button
                type="submit"
                className={`cms-publish-button btn ${canPublish ? "btn-primary" : "btn-secondary"}`}
                disabled={!canPublish}
                aria-describedby={publishWhy ? "publish-reason" : undefined}
              >
                Publish
              </button>
            </form>
          )}
          {record && tokens.discard && canPublish && publishedRevisionId && (
            <DiscardDraft
              action={`/cms/records/${record.id}/discard`}
              csrfToken={tokens.discard}
              title={title}
              history={false}
            />
          )}
          {record && tokens.unpublish && publishedRevisionId && (
            <form
              method="POST"
              action={`/cms/records/${record.id}/unpublish`}
              data-confirm="The site stops showing it within seconds, everywhere it appears. Its drafts are kept."
              data-confirm-title={`Unpublish '${title}'?`}
              data-confirm-label="Unpublish"
              data-confirm-danger="true"
            >
              <input type="hidden" name="_csrf" value={tokens.unpublish} />
              <button type="submit" className="btn btn-ghost">
                Unpublish
              </button>
            </form>
          )}
          {record && tokens.duplicate && (
            <form
              method="POST"
              action={`/cms/records/${record.id}/duplicate`}
              data-confirm="The copy is a new, unpublished draft of the last saved version. Changes on this page that you haven't saved aren't copied."
              data-confirm-title={`Duplicate '${title}'?`}
              data-confirm-label="Duplicate"
              data-confirm-danger="false"
            >
              <input type="hidden" name="_csrf" value={tokens.duplicate} />
              <button type="submit" className="btn btn-ghost">
                Duplicate
              </button>
            </form>
          )}
          {record && tokens.delete && (
            <form
              method="POST"
              action={`/cms/records/${record.id}/delete`}
              data-confirm="Pages that show it lose it at once. This can't be undone."
              data-confirm-title={`Delete '${title}'?`}
              data-confirm-label="Delete"
              data-confirm-danger="true"
            >
              <input type="hidden" name="_csrf" value={tokens.delete} />
              <button type="submit" className="cms-delete-button btn btn-ghost">
                Delete
              </button>
            </form>
          )}
        </div>
        {publishWhy && (
          <p className="cms-action-reason">
            <span id="publish-reason">{publishWhy}</span>
          </p>
        )}
      </section>

      <script type="module" src={getAssetUrl("/assets/cms-form.js")} />
      <script type="module" src={getAssetUrl("/assets/image-picker.js")} />
    </Layout>
  );
};
