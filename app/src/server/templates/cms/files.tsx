import {
  MAX_FILE_NAME_LENGTH,
  MAX_FILE_UPLOAD_BYTES,
} from "@alexpricedev/billet-cms/contract";
import { Flash } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type { FileIssue, FileRecord, FileUsage } from "../../services/files";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { formatDay, formatWhen } from "../../utils/format";

/** A one-line outcome, shown above the screen's content. */
export interface FileNotice {
  kind: "success" | "warning";
  message: string;
}

const MB = 1024 * 1024;

/** A byte count as an editor reads it: "820 KB", "3.4 MB". */
export const formatFileSize = (bytes: number): string =>
  bytes < MB
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / MB).toFixed(1)} MB`;

const CAP = `PDF up to ${Math.round(MAX_FILE_UPLOAD_BYTES / MB)} MB`;

const issueFor = (issues: FileIssue[] | undefined, field: FileIssue["field"]) =>
  issues?.find((issue) => issue.field === field)?.message ?? null;

const USAGE_PATHS: Record<FileUsage["kind"], string> = {
  page: "pages",
  slot: "slots",
  record: "records",
  menu: "menus",
};

const USAGE_KINDS: Record<FileUsage["kind"], [string, string]> = {
  page: ["page", "pages"],
  slot: ["slot", "slots"],
  record: ["record", "records"],
  menu: ["menu", "menus"],
};

/** "1 page", "2 pages and 1 menu": a kind with no uses is left out. */
const usageSummary = (usage: FileUsage[]): string => {
  const parts = (Object.keys(USAGE_KINDS) as FileUsage["kind"][])
    .map((kind) => {
      const count = usage.filter((entry) => entry.kind === kind).length;
      const [one, many] = USAGE_KINDS[kind];
      return count > 0 ? `${count} ${count === 1 ? one : many}` : null;
    })
    .filter((part): part is string => part !== null);
  return parts.length <= 2
    ? parts.join(" and ")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
};

/** Where a use is: live, in a draft, or both. */
const usageState = (entry: FileUsage): string =>
  entry.published && entry.draft
    ? "Published and draft"
    : entry.published
      ? "Published"
      : "Draft";

/** The list of everything linking to a file, shared by detail and delete. */
/**
 * A filename that ellipsises from the middle when it is too long for its row:
 * the stem shortens and the extension stays, so a list of PDFs still says
 * which is which. The full name is the chip's title.
 */
const FilenameChip = ({ filename }: { filename: string }) => {
  const dot = filename.lastIndexOf(".");
  const split = dot > 0 && filename.length - dot <= 6;
  return (
    <code className="cms-file-filename" title={filename}>
      <span className="cms-file-stem">
        {split ? filename.slice(0, dot) : filename}
      </span>
      {split && filename.slice(dot)}
    </code>
  );
};

const UsageList = ({ usage }: { usage: FileUsage[] }) => (
  <ul className="cms-delete-list">
    {usage.map((entry) => (
      <li key={`${entry.kind}:${entry.id}`}>
        <span>
          <a href={`/cms/${USAGE_PATHS[entry.kind]}/${entry.id}`}>
            {entry.label}
          </a>{" "}
          <code>{entry.detail}</code>
        </span>
        <span className="cms-file-use-state">{usageState(entry)}</span>
      </li>
    ))}
  </ul>
);

export interface FilesListProps {
  user: User;
  /** The CSRF token bound to the upload POST. */
  csrfToken: string;
  /** The CSRF token bound to the nav's sign-out POST. */
  navCsrfToken?: string;
  files: FileRecord[];
  /** The search the list is filtered by, echoed into the box. */
  search: string;
  notice?: FileNotice | null;
  /** A refused upload's issues and the name the editor typed. */
  refused?: { name: string; issues: FileIssue[] } | null;
}

/**
 * The files library: every PDF with its name, size and date, a search, and
 * the upload form.
 *
 * Unlike Media, the upload is a plain multipart form that redirects to the new
 * file: a PDF needs no alt text or crop, so there is nothing to stage, and the
 * screen works with JavaScript off.
 */
export const FilesList = ({
  user,
  csrfToken,
  navCsrfToken,
  files,
  search,
  notice,
  refused,
}: FilesListProps) => {
  const fileError = issueFor(refused?.issues, "file");
  const nameError = issueFor(refused?.issues, "name");
  return (
    <Layout
      title={`Files - ${SITE_NAME}`}
      name="cms"
      description="Upload and manage the PDFs the site links to."
      canonicalPath="/cms/files"
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        title="Files"
        description={`Upload a PDF once and link to it from any link field, menu or rich text. Replacing a file keeps every link pointing at it. ${CAP}.`}
      />

      {notice && (
        <Flash tone={notice.kind} title={notice.message} dismissible />
      )}

      <section className="cms-page" aria-labelledby="files-upload-heading">
        <h2 id="files-upload-heading">Upload a file</h2>
        <form
          method="POST"
          action="/cms/files"
          encType="multipart/form-data"
          className="form-card cms-file-upload"
        >
          <input type="hidden" name="_csrf" value={csrfToken} />
          <div className="form-card-body">
            <div className="form-field">
              <label htmlFor="file-upload">
                PDF <span className="cms-required">*</span>
              </label>
              <input
                id="file-upload"
                name="file"
                type="file"
                accept="application/pdf,.pdf"
                required
                aria-invalid={fileError ? "true" : undefined}
                aria-describedby={
                  fileError ? "file-upload-error" : "file-upload-help"
                }
              />
              {fileError && (
                <ul className="cms-field-errors" id="file-upload-error">
                  <li>{fileError}</li>
                </ul>
              )}
              <p className="cms-field-help" id="file-upload-help">
                {CAP}. Uploading a file the library already holds opens that
                file instead of adding a copy.
              </p>
            </div>
            <div className="form-field">
              <label htmlFor="file-name">Name</label>
              <input
                id="file-name"
                name="name"
                type="text"
                value={refused?.name ?? ""}
                maxLength={MAX_FILE_NAME_LENGTH}
                aria-invalid={nameError ? "true" : undefined}
                aria-describedby={
                  nameError ? "file-name-error" : "file-name-help"
                }
              />
              {nameError && (
                <ul className="cms-field-errors" id="file-name-error">
                  <li>{nameError}</li>
                </ul>
              )}
              <p className="cms-field-help" id="file-name-help">
                What editors see, and what a link reads as when it has no words
                of its own. Leave it blank to use the filename.
              </p>
            </div>
          </div>
          <div className="form-card-footer">
            <button type="submit" className="cms-save btn btn-primary">
              Upload
            </button>
          </div>
        </form>
      </section>

      <section className="cms-page" aria-labelledby="files-heading">
        <h2 id="files-heading">All files</h2>
        <form method="GET" action="/cms/files" className="cms-record-search">
          <label className="sr-only" htmlFor="files-search">
            Search files
          </label>
          <input
            type="search"
            id="files-search"
            name="q"
            value={search}
            placeholder="Search by name or filename"
          />
          <button type="submit" className="btn btn-secondary">
            Search
          </button>
          {search !== "" && (
            <a className="btn btn-ghost" href="/cms/files">
              Clear
            </a>
          )}
        </form>

        {files.length === 0 ? (
          search !== "" ? (
            <div className="cms-empty-card" role="status">
              No files match "{search}".
            </div>
          ) : (
            <div className="empty-state" role="status">
              <span className="empty-state-title">No files yet</span>
              <span>Upload a PDF above to link to it.</span>
            </div>
          )
        ) : (
          <ul className="cms-file-list">
            {files.map((file) => (
              <li key={file.id} className="cms-file-row">
                <a className="cms-file-name" href={`/cms/files/${file.id}`}>
                  {file.name}
                </a>
                <FilenameChip filename={file.filename} />
                <span className="cms-file-meta">
                  {formatFileSize(file.byteSize)} · {formatDay(file.updatedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Layout>
  );
};

export interface FileDetailProps {
  user: User;
  /** The CSRF token bound to the rename POST. */
  renameCsrfToken: string;
  /** The CSRF token bound to the replace POST. */
  replaceCsrfToken: string;
  navCsrfToken?: string;
  file: FileRecord;
  usage: FileUsage[];
  notice?: FileNotice | null;
  /** A refused rename or replace, with the name the editor typed. */
  refused?: { name?: string; issues: FileIssue[] } | null;
}

/**
 * One file: its name, the address the site serves it at, a replace, what
 * links to it, and delete.
 */
export const FileDetail = ({
  user,
  renameCsrfToken,
  replaceCsrfToken,
  navCsrfToken,
  file,
  usage,
  notice,
  refused,
}: FileDetailProps) => {
  const nameError = issueFor(refused?.issues, "name");
  const fileError = issueFor(refused?.issues, "file");
  return (
    <Layout
      title={`${file.name} - Files - ${SITE_NAME}`}
      name="cms"
      description="Rename, replace or delete a file."
      canonicalPath={`/cms/files/${file.id}`}
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        breadcrumb={
          <>
            <a href="/cms/files">Files</a> / <span>{file.name}</span>
          </>
        }
        title={file.name}
        description={
          usage.length === 0 ? (
            "Nothing links to it."
          ) : (
            <>
              <a href="#uses">Linked from {usageSummary(usage)}</a>.
            </>
          )
        }
        after={
          <p className="cms-media-meta">
            File id <code>{file.id}</code>
          </p>
        }
      />

      {notice && (
        <Flash tone={notice.kind} title={notice.message} dismissible />
      )}

      <section className="cms-page" aria-labelledby="file-current-heading">
        <h2 id="file-current-heading">Current file</h2>
        <dl className="cms-file-facts">
          <dt>Filename</dt>
          <dd>
            <code>{file.filename}</code>
          </dd>
          <dt>Size</dt>
          <dd>{formatFileSize(file.byteSize)}</dd>
          <dt>Updated</dt>
          <dd>{formatWhen(file.updatedAt)} UTC</dd>
          <dt>Address</dt>
          <dd>
            <a href={file.url} target="_blank" rel="noopener">
              Open the PDF
            </a>{" "}
            <span className="cms-field-help">
              Links in content name the file, not this address, so they keep
              working after a replace.
            </span>
          </dd>
        </dl>
      </section>

      <section className="cms-page" aria-labelledby="file-name-heading">
        <h2 id="file-name-heading">Name</h2>
        <form
          method="POST"
          action={`/cms/files/${file.id}`}
          className="form-card"
        >
          <input type="hidden" name="_csrf" value={renameCsrfToken} />
          <div className="form-card-body">
            <div className="form-field">
              <label htmlFor="file-rename">
                Name <span className="cms-required">*</span>
              </label>
              <input
                id="file-rename"
                name="name"
                type="text"
                value={refused?.name ?? file.name}
                required
                maxLength={MAX_FILE_NAME_LENGTH}
                aria-invalid={nameError ? "true" : undefined}
                aria-describedby={
                  nameError ? "file-rename-error" : "file-rename-help"
                }
              />
              {nameError && (
                <ul className="cms-field-errors" id="file-rename-error">
                  <li>{nameError}</li>
                </ul>
              )}
              <p className="cms-field-help" id="file-rename-help">
                What editors see, and what a link reads as when it has no words
                of its own. The address doesn't change.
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

      <section className="cms-page" aria-labelledby="file-replace-heading">
        <h2 id="file-replace-heading">Replace</h2>
        <form
          method="POST"
          action={`/cms/files/${file.id}/replace`}
          encType="multipart/form-data"
          className="form-card"
        >
          <input type="hidden" name="_csrf" value={replaceCsrfToken} />
          <div className="form-card-body">
            <div className="form-field">
              <label htmlFor="file-replace">
                New PDF <span className="cms-required">*</span>
              </label>
              <input
                id="file-replace"
                name="file"
                type="file"
                accept="application/pdf,.pdf"
                required
                aria-invalid={fileError ? "true" : undefined}
                aria-describedby={
                  fileError ? "file-replace-error" : "file-replace-help"
                }
              />
              {fileError && (
                <ul className="cms-field-errors" id="file-replace-error">
                  <li>{fileError}</li>
                </ul>
              )}
              <p className="cms-field-help" id="file-replace-help">
                {CAP}. Every link to this file opens the new one as soon as it
                is uploaded, with nothing to publish. The new file gets a new
                address, so nobody is served the old one from a cache.
              </p>
            </div>
          </div>
          <div className="form-card-footer">
            <button type="submit" className="btn btn-secondary">
              Replace file
            </button>
          </div>
        </form>
      </section>

      <section
        id="uses"
        className="cms-page cms-file-uses"
        aria-labelledby="file-uses-heading"
      >
        <h2 id="file-uses-heading">Linked from</h2>
        {usage.length === 0 ? (
          <p className="cms-delete-none">
            No page, shared content, record or menu links to this file.
          </p>
        ) : (
          <UsageList usage={usage} />
        )}
        <p>
          <a
            className="cms-delete-button"
            href={`/cms/files/${file.id}/delete`}
          >
            Delete file
          </a>
        </p>
      </section>
    </Layout>
  );
};

export interface FileDeleteConfirmProps {
  user: User;
  csrfToken: string;
  navCsrfToken?: string;
  file: FileRecord;
  usage: FileUsage[];
  /** True when a delete was refused because a use appeared after this loaded. */
  changed?: boolean;
}

/**
 * The confirm step before a file is deleted.
 *
 * It lists what links to the file, and the button says what it does: with
 * uses, "Delete anyway". The form posts how many uses it showed, so a use that
 * appears after this page rendered is not deleted over unseen: the controller
 * brings this page back with the new list instead.
 */
export const FileDeleteConfirm = ({
  user,
  csrfToken,
  navCsrfToken,
  file,
  usage,
  changed,
}: FileDeleteConfirmProps) => (
  <Layout
    title={`Delete ${file.name} - ${SITE_NAME}`}
    name="cms"
    description="Confirm deleting a file."
    canonicalPath={`/cms/files/${file.id}/delete`}
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <PageHeader
      breadcrumb={
        <>
          <a href="/cms/files">Files</a> /{" "}
          <a href={`/cms/files/${file.id}`}>{file.name}</a> /{" "}
          <span>Delete</span>
        </>
      }
      title={`Delete “${file.name}”?`}
    />

    {changed && (
      <Flash
        tone="warning"
        title="Something started linking to this file since the page loaded. Check the list again."
        dismissible
      />
    )}

    <section className="cms-delete" aria-label="Confirm delete">
      <ul className="cms-delete-effects">
        <li>
          The PDF is removed from the bucket and its address stops working. This
          can't be undone.
        </li>
        <li>
          Links to it stay in the content but stop linking on the site. Rich
          text keeps its words; a menu item linking to it is left out.
        </li>
      </ul>

      {usage.length === 0 ? (
        <p className="cms-delete-none">Nothing links to it.</p>
      ) : (
        <>
          <div className="cms-delete-group">
            <h2>Linked from {usageSummary(usage)}</h2>
            <UsageList usage={usage} />
          </div>
          <p className="cms-delete-note">
            These links stop working once the file is gone. Point them at
            another file first, or delete anyway.
          </p>
        </>
      )}

      <div className="cms-delete-actions">
        <form method="POST" action={`/cms/files/${file.id}/delete`}>
          <input type="hidden" name="_csrf" value={csrfToken} />
          <input type="hidden" name="uses" value={String(usage.length)} />
          <button type="submit" className="btn btn-danger-solid">
            {usage.length === 0 ? "Delete file" : "Delete anyway"}
          </button>
        </form>
        <a className="btn btn-secondary" href={`/cms/files/${file.id}`}>
          Cancel
        </a>
      </div>
    </section>
  </Layout>
);
