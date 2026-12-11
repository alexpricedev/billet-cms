import {
  MAX_TAG_LABEL_LENGTH,
  MAX_TAG_SLUG_LENGTH,
} from "@alexpricedev/billet-cms/contract";
import { Flash } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type { TagIssue, TagRecord } from "../../services/content";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";

/** What a refused form posted, so it re-renders with the editor's words. */
export interface TagFormState {
  /** The tag being edited, or `null` for the new-tag form. */
  tagId: string | null;
  slug: string;
  label: string;
  issues: TagIssue[];
}

export interface TagsPageProps {
  user: User;
  navCsrfToken?: string;
  /** The CSRF token bound to the new-tag form's POST. */
  createCsrfToken: string;
  /** One token per tag's save form, keyed by tag id. */
  saveCsrfTokens: Record<string, string>;
  /** One token per tag's delete form, keyed by tag id. */
  deleteCsrfTokens: Record<string, string>;
  tags: TagRecord[];
  /** How many records carry each tag, keyed by tag id. */
  uses: ReadonlyMap<string, number>;
  /** A one-line outcome, e.g. after a delete. */
  notice?: string | null;
  /** The form a refused post came from, re-rendered with its issues. */
  refused?: TagFormState | null;
}

const issueFor = (state: TagFormState | null, field: TagIssue["field"]) =>
  state?.issues.find((issue) => issue.field === field)?.message ?? null;

const usesText = (count: number): string =>
  count === 0 ? "No records" : count === 1 ? "1 record" : `${count} records`;

/** The two inputs every tag form has: the name and the slug. */
const TagInputs = ({
  idBase,
  label,
  slug,
  state,
  slugHelp,
  slugHelpId,
}: {
  idBase: string;
  label: string;
  slug: string;
  state: TagFormState | null;
  /** Help printed under the slug box. */
  slugHelp?: string;
  /** Or the id of one help line shared by every row, printed once. */
  slugHelpId?: string;
}) => {
  const labelError = issueFor(state, "label");
  const slugError = issueFor(state, "slug");
  return (
    <>
      <div className="form-field">
        <label htmlFor={`${idBase}-label`}>
          Name <span className="cms-tag-required">(required)</span>
        </label>
        <input
          id={`${idBase}-label`}
          name="label"
          type="text"
          value={label}
          maxLength={MAX_TAG_LABEL_LENGTH}
          aria-required="true"
          aria-invalid={labelError ? "true" : undefined}
          aria-describedby={labelError ? `${idBase}-label-error` : undefined}
        />
        {labelError && (
          <ul className="cms-field-errors" id={`${idBase}-label-error`}>
            <li>{labelError}</li>
          </ul>
        )}
      </div>
      <div className="form-field">
        <label htmlFor={`${idBase}-slug`}>Slug</label>
        <input
          id={`${idBase}-slug`}
          name="slug"
          type="text"
          value={slug}
          maxLength={MAX_TAG_SLUG_LENGTH}
          aria-invalid={slugError ? "true" : undefined}
          aria-describedby={[
            slugHelpId ?? (slugHelp ? `${idBase}-slug-help` : null),
            slugError ? `${idBase}-slug-error` : null,
          ]
            .filter(Boolean)
            .join(" ")}
        />
        {slugError && (
          <ul className="cms-field-errors" id={`${idBase}-slug-error`}>
            <li>{slugError}</li>
          </ul>
        )}
        {slugHelp && (
          <p className="cms-field-help" id={`${idBase}-slug-help`}>
            {slugHelp}
          </p>
        )}
      </div>
    </>
  );
};

/**
 * The Tags screen: every tag with its name, slug and how many records carry
 * it, each editable in place, and the form that adds one.
 *
 * Every form is a plain POST that redirects back here, so the screen works
 * with JavaScript off; a refused form re-renders with what the editor typed.
 */
export const TagsPage = ({
  user,
  navCsrfToken,
  createCsrfToken,
  saveCsrfTokens,
  deleteCsrfTokens,
  tags,
  uses,
  notice,
  refused,
}: TagsPageProps) => {
  const newState = refused && refused.tagId === null ? refused : null;
  return (
    <Layout
      title={`Tags - ${SITE_NAME}`}
      name="cms"
      description="The tags records carry, shared by every collection."
      canonicalPath="/cms/tags"
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        title="Tags"
        description="Tags group records across every collection. A page that shows a tag shows every published record that carries it, so tagging a record adds it there."
      />

      {notice && <Flash tone="success" title={notice} dismissible />}

      <section className="cms-page" aria-labelledby="tags-heading">
        <h2 id="tags-heading">All tags</h2>
        {tags.length === 0 ? (
          <div className="empty-state" role="status">
            <span className="empty-state-title">No tags yet</span>
            <span>Add one below, then tick it on a record.</span>
          </div>
        ) : (
          <div className="cms-tag-table">
            {/* The column names, once: every row's own labels are visually
                hidden above a phone's width, where each row is a line. */}
            <div className="cms-tag-head" aria-hidden="true">
              <span>Name</span>
              <span>Slug</span>
              <span>Used by</span>
            </div>
            <ul className="cms-tag-list">
              {tags.map((tag) => {
                const state = refused?.tagId === tag.id ? refused : null;
                const formId = `tag-form-${tag.id}`;
                return (
                  <li key={tag.id} className="cms-tag-row">
                    <form
                      id={formId}
                      method="POST"
                      action={`/cms/tags/${tag.id}`}
                      className="cms-tag-form"
                      aria-label={`Edit ${tag.label}`}
                    >
                      <input
                        type="hidden"
                        name="_csrf"
                        value={saveCsrfTokens[tag.id] ?? ""}
                      />
                      <TagInputs
                        idBase={`tag-${tag.id}`}
                        label={state?.label ?? tag.label}
                        slug={state?.slug ?? tag.slug}
                        state={state}
                        slugHelpId="tags-slug-help"
                      />
                    </form>
                    <span className="cms-tag-uses">
                      {usesText(uses.get(tag.id) ?? 0)}
                    </span>
                    <span className="cms-tag-actions">
                      <button
                        type="submit"
                        form={formId}
                        className="btn btn-secondary btn-sm cms-tag-save"
                        aria-label={`Save ${tag.label}`}
                      >
                        Save
                      </button>
                      <form
                        method="POST"
                        action={`/cms/tags/${tag.id}/delete`}
                        className="cms-inline-form"
                        data-confirm="Records keep their other tags. Pages showing this tag show nothing for it."
                        data-confirm-title={`Delete '${tag.label}'?`}
                        data-confirm-label="Delete"
                      >
                        <input
                          type="hidden"
                          name="_csrf"
                          value={deleteCsrfTokens[tag.id] ?? ""}
                        />
                        <button
                          type="submit"
                          className="btn btn-ghost btn-sm cms-tag-delete"
                          aria-label={`Delete ${tag.label}`}
                        >
                          Delete
                        </button>
                      </form>
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="cms-field-help cms-tag-note" id="tags-slug-help">
              Sites name a tag by its slug. Changing one stops any page
              filtering by the old slug.
            </p>
          </div>
        )}
      </section>

      <section className="cms-page" aria-labelledby="tags-new-heading">
        <h2 id="tags-new-heading">New tag</h2>
        <form
          method="POST"
          action="/cms/tags"
          className="form-card cms-tag-create"
        >
          <input type="hidden" name="_csrf" value={createCsrfToken} />
          <div className="form-card-body">
            <div className="form-card-row">
              <TagInputs
                idBase="tag-new"
                label={newState?.label ?? ""}
                slug={newState?.slug ?? ""}
                state={newState}
                slugHelp="Leave it blank to make one from the name."
              />
            </div>
          </div>
          <div className="form-card-footer">
            <button type="submit" className="cms-save btn btn-primary">
              Add tag
            </button>
          </div>
        </form>
      </section>
    </Layout>
  );
};
