import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type { PageRecord, PageUsage } from "../../services/content";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";

export interface PageDeleteConfirmProps {
  user: User;
  /** The CSRF token bound to the delete POST. */
  csrfToken: string;
  /** The CSRF token bound to the nav's sign-out POST. */
  navCsrfToken?: string;
  page: PageRecord;
  /** The redirects and pages the delete would leave dangling. */
  usage: PageUsage;
}

const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/**
 * The confirm step before a page is deleted.
 *
 * Deleting a page is one click from the editor, so this stands between the two:
 * it says what the delete does, lists the redirects that point at the page and
 * the pages that link to it, so the editor sees what stops resolving. It is a
 * warning, not a gate — the button deletes whatever the lists say.
 */
export const PageDeleteConfirm = ({
  user,
  csrfToken,
  navCsrfToken,
  page,
  usage,
}: PageDeleteConfirmProps) => {
  const pointing = usage.redirects.length + usage.linkingPages.length;
  return (
    <Layout
      title={`Delete ${page.title} - ${SITE_NAME}`}
      name="cms"
      description="Confirm deleting a page."
      canonicalPath={`/cms/pages/${page.id}/delete`}
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        breadcrumb={
          <>
            <a href="/cms">Content</a> / <a href="/cms/pages">Pages</a> /{" "}
            <a href={`/cms/pages/${page.id}`}>{page.title}</a> /{" "}
            <span>Delete</span>
          </>
        }
        title={`Delete “${page.title}”?`}
      />

      <section className="cms-delete" aria-label="Confirm delete">
        <ul className="cms-delete-effects">
          <li>
            <code>{page.url}</code> stops answering until another page or
            redirect claims it.
          </li>
          <li>Its revisions stay in history.</li>
        </ul>

        {pointing === 0 ? (
          <p className="cms-delete-none">Nothing else points here.</p>
        ) : (
          <>
            {usage.redirects.length > 0 && (
              <div className="cms-delete-group">
                <h2>
                  {plural(
                    usage.redirects.length,
                    "redirect points",
                    "redirects point",
                  )}{" "}
                  here
                </h2>
                <ul className="cms-delete-list">
                  {usage.redirects.map((path) => (
                    <li key={path}>
                      <code>{path}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {usage.linkingPages.length > 0 && (
              <div className="cms-delete-group">
                <h2>
                  {plural(
                    usage.linkingPages.length,
                    "page links",
                    "pages link",
                  )}{" "}
                  here
                </h2>
                <ul className="cms-delete-list">
                  {usage.linkingPages.map((linking) => (
                    <li key={linking.id}>
                      <a href={`/cms/pages/${linking.id}`}>{linking.title}</a>
                      <code>{linking.url}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="cms-delete-note">
              These don't stop the delete. They stop working once the page is
              gone.
            </p>
          </>
        )}

        <div className="cms-delete-actions">
          <form method="POST" action={`/cms/pages/${page.id}/delete`}>
            <input type="hidden" name="_csrf" value={csrfToken} />
            <button type="submit" className="btn btn-danger-solid">
              Delete page
            </button>
          </form>
          <a className="btn btn-secondary" href={`/cms/pages/${page.id}`}>
            Cancel
          </a>
        </div>
      </section>
    </Layout>
  );
};
