import { MAX_MENU_DESCRIPTION_LENGTH } from "@alexpricedev/billet-cms/fields";
import { DiscardDraft } from "../../components/cms/discard-draft";
import { LinkTypeIcon } from "../../components/cms/field-control";
import { Flash, type FlashField } from "../../components/flash";
import { Icon, type IconName } from "../../components/icons";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import type {
  MenuRecord,
  MenuRow,
  MenuRowKind,
  PlacedIssues,
  RevisionConflict,
  RowActionKind,
} from "../../services/content";
import {
  applyRowAction,
  canAdd,
  rowAbilities,
} from "../../services/content/menu-rows";
import type { PageOption } from "../../services/content/pages";
import type { FileOption } from "../../services/files";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { formatWhen } from "../../utils/format";
import { publishReason, publishStatusLine } from "../../utils/publish-status";
import { slotTitle } from "../../utils/slot-title";

export interface MenuFormProps {
  user: User;
  /** The CSRF token bound to this form's POST: every save and row action. */
  formCsrfToken: string;
  /** The CSRF token bound to the publish POST. */
  publishCsrfToken: string;
  /** The CSRF token bound to the discard POST. */
  discardCsrfToken?: string;
  navCsrfToken?: string;
  menu: MenuRecord;
  /** The tree as the editor's rows, depth first. */
  rows: MenuRow[];
  /** The CMS pages a page link offers. */
  pages: PageOption[];
  /** The files a file link offers. */
  files: FileOption[];
  /** The revision the editor loaded; a conflict's revision once one was shown. */
  baseRevisionId: string | null;
  latestRevisionId: string | null;
  latestRevisionAt: Date | null;
  publishedRevisionId: string | null;
  publishedRevisionAt: Date | null;
  /** Messages on rows and on the menu as a whole, from a refused save or publish. */
  issues?: PlacedIssues | null;
  /** Messages about the form itself, such as an expired page. */
  formErrors?: string[];
  conflict?: RevisionConflict | null;
  /** True when the issues came from a refused publish, not a save. */
  refusedPublish?: boolean;
  notice?: { kind: "success" | "warning"; message: string } | null;
}

const KIND_LABELS: Record<MenuRowKind, string> = {
  page: "Page",
  file: "File",
  url: "URL",
  label: "Label only",
};

const pageText = (page: PageOption): string => `${page.title} (${page.url})`;

const fileText = (file: FileOption): string =>
  `${file.name} (${file.filename})`;

/** How deep and how big the menu may be, for the line under its title. */
const limitsLine = (menu: MenuRecord): string => {
  const levels =
    menu.depth === 1 ? "one level" : `up to ${menu.depth} levels deep`;
  return menu.maxItems === null
    ? levels
    : `${levels}, ${menu.maxItems} item${menu.maxItems === 1 ? "" : "s"} at most`;
};

const Messages = ({ id, messages }: { id: string; messages?: string[] }) =>
  messages && messages.length > 0 ? (
    <ul className="cms-field-errors" id={id}>
      {messages.map((message) => (
        <li key={message}>{message}</li>
      ))}
    </ul>
  ) : null;

/**
 * Where a row button posts: the editor's own path, with the card the action
 * leaves the editor at as the fragment, so the re-rendered page opens on that
 * card rather than at the top. The server never sees the fragment.
 */
const actionTarget = (
  menu: MenuRecord,
  rows: MenuRow[],
  action: RowActionKind,
  row: number,
): string => {
  const landed = applyRowAction(rows, { kind: action, row }, menu).focus;
  return `/cms/menus/${menu.id}${landed === null ? "#cms-menu-form" : `#menu-item-${landed + 1}`}`;
};

/** One of a row's glyph buttons: it posts the form back with its action. */
const RowButton = ({
  action,
  row,
  icon,
  label,
  enabled,
  formAction,
}: {
  action: RowActionKind;
  row: number;
  icon: IconName;
  label: string;
  enabled: boolean;
  formAction: string;
}) => (
  <button
    type="submit"
    name="row_action"
    value={`${action}:${row}`}
    formAction={formAction}
    className="cms-block-move"
    aria-label={label}
    title={label.replace(/ item \d+/, "")}
    disabled={!enabled}
  >
    <Icon name={icon} size={14} />
  </button>
);

const MenuRowFields = ({
  row,
  index,
  rows,
  menu,
  pages,
  files,
  issues,
}: {
  row: MenuRow;
  index: number;
  rows: MenuRow[];
  menu: MenuRecord;
  pages: PageOption[];
  files: FileOption[];
  issues?: Map<string, string[]>;
}) => {
  const n = index + 1;
  const name = (part: string) => `rows.${index}.${part}`;
  const id = (part: string) => `menu-${n}-${part}`;
  const can = rowAbilities(rows, index, menu);
  const target = (action: RowActionKind) =>
    actionTarget(menu, rows, action, index);

  const chosen = pages.find((page) => page.id === row.pageId);
  const chosenFile = files.find((file) => file.id === row.fileId);
  const invalid = issues !== undefined && issues.size > 0;
  const aria = (part: string) =>
    issues?.has(part)
      ? {
          "aria-invalid": "true" as const,
          "aria-describedby": id(`${part}-error`),
        }
      : {};

  return (
    <li className="cms-menu-row" data-level={row.level} id={`menu-item-${n}`}>
      <fieldset
        className={
          invalid
            ? "cms-block cms-menu-item cms-block-alert"
            : "cms-block cms-menu-item"
        }
      >
        <legend className="cms-block-legend">
          Item {n}
          <span className="cms-menu-level"> · Level {row.level}</span>
        </legend>
        <div className="cms-block-actions">
          <RowButton
            action="up"
            row={index}
            icon="arrow-up"
            label={`Move item ${n} up`}
            enabled={can.up}
            formAction={target("up")}
          />
          <RowButton
            action="down"
            row={index}
            icon="arrow-down"
            label={`Move item ${n} down`}
            enabled={can.down}
            formAction={target("down")}
          />
          <RowButton
            action="outdent"
            row={index}
            icon="indent-decrease"
            label={`Move item ${n} out a level`}
            enabled={can.outdent}
            formAction={target("outdent")}
          />
          <RowButton
            action="indent"
            row={index}
            icon="indent-increase"
            label={`Move item ${n} in, under the item above`}
            enabled={can.indent}
            formAction={target("indent")}
          />
          <button
            type="submit"
            name="row_action"
            value={`remove:${index}`}
            formAction={target("remove")}
            className="cms-block-remove"
            aria-label={`Remove item ${n} and the items under it`}
          >
            Remove
          </button>
        </div>

        <Messages id={id("row-error")} messages={issues?.get("row")} />

        <input type="hidden" name={name("level")} value={String(row.level)} />

        <div className="cms-menu-fields">
          <div className="cms-menu-kind">
            <span className="cms-field-sublabel" id={id("kind-label")}>
              Type
            </span>
            {/* A real radio group, so the choice submits without JavaScript
                and `:has(input:checked)` decides which boxes show. */}
            <div
              className="cms-link-types"
              role="radiogroup"
              aria-labelledby={id("kind-label")}
            >
              {(["page", "file", "url", "label"] as const).map((kind) => (
                <label key={kind} className="cms-link-type">
                  <input
                    type="radio"
                    className="sr-only"
                    name={name("kind")}
                    value={kind}
                    checked={row.kind === kind}
                  />
                  {kind === "label" ? (
                    <Icon name="list-tree" size={14} />
                  ) : (
                    <LinkTypeIcon kind={kind} />
                  )}
                  <span>{KIND_LABELS[kind]}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="cms-menu-destination" data-menu-destination="page">
            <label className="cms-field-sublabel" htmlFor={id("page")}>
              Page
            </label>
            <select
              id={id("page")}
              name={name("page")}
              className="cms-menu-control"
              {...aria("page")}
            >
              <option value="" selected={row.pageId === ""}>
                Choose a page…
              </option>
              {/* A link keeps the page's id, so a stored link to a page that
                  has since been deleted still round-trips; the site drops it. */}
              {row.pageId !== "" && !chosen && (
                <option value={row.pageId} selected>
                  A page that no longer exists
                </option>
              )}
              {pages.map((page) => (
                <option
                  key={page.id}
                  value={page.id}
                  selected={page.id === row.pageId}
                >
                  {pageText(page)}
                </option>
              ))}
            </select>
            <Messages id={id("page-error")} messages={issues?.get("page")} />
          </div>

          <div className="cms-menu-destination" data-menu-destination="file">
            <label className="cms-field-sublabel" htmlFor={id("file")}>
              File
            </label>
            <select
              id={id("file")}
              name={name("file")}
              className="cms-menu-control"
              {...aria("file")}
            >
              <option value="" selected={row.fileId === ""}>
                Choose a file…
              </option>
              {/* As for a page: the id round-trips after the file is gone,
                  and the site drops the link. */}
              {row.fileId !== "" && !chosenFile && (
                <option value={row.fileId} selected>
                  A file that no longer exists
                </option>
              )}
              {files.map((file) => (
                <option
                  key={file.id}
                  value={file.id}
                  selected={file.id === row.fileId}
                >
                  {fileText(file)}
                </option>
              ))}
            </select>
            <Messages id={id("file-error")} messages={issues?.get("file")} />
          </div>

          <div className="cms-menu-destination" data-menu-destination="url">
            <label className="cms-field-sublabel" htmlFor={id("url")}>
              URL
            </label>
            {/* `type="text"`, as on a link field: a root-relative path or a
                fragment is a valid destination the browser's URL check would
                refuse. */}
            <input
              type="text"
              inputMode="url"
              id={id("url")}
              name={name("url")}
              className="cms-menu-control"
              placeholder="https://…"
              value={row.url}
              {...aria("url")}
            />
            <Messages id={id("url-error")} messages={issues?.get("url")} />
          </div>

          <label className="cms-menu-newtab">
            <input
              type="checkbox"
              className="cms-menu-newtab-box"
              name={name("new_tab")}
              value="1"
              checked={row.newTab}
            />
            Open in a new tab
          </label>

          <div className="cms-menu-text">
            <label className="cms-field-sublabel" htmlFor={id("label")}>
              Text
            </label>
            <input
              type="text"
              id={id("label")}
              name={name("label")}
              className="cms-menu-control"
              value={row.label}
              // A page or file link with no words reads as the page's title
              // or the file's name on the site, so that is what the empty box
              // shows.
              placeholder={
                (row.kind === "file" ? chosenFile?.name : chosen?.title) ?? ""
              }
              aria-describedby={
                issues?.has("label") ? id("label-error") : id("label-help")
              }
              aria-invalid={issues?.has("label") ? "true" : undefined}
            />
            <span className="cms-field-help" id={id("label-help")}>
              <span className="cms-menu-help-page">
                Optional for a page: leave it empty to show the page's title.
              </span>
              <span className="cms-menu-help-file">
                Optional for a file: leave it empty to show the file's name.
              </span>
              <span className="cms-menu-help-words">
                Required: the words the site shows.
              </span>
            </span>
            <Messages id={id("label-error")} messages={issues?.get("label")} />
          </div>

          {/* Only on a menu the site draws one for: a box whose words appear
              nowhere is worse than no box. */}
          {menu.descriptions && (
            <div className="cms-menu-text">
              <label className="cms-field-sublabel" htmlFor={id("description")}>
                Description
              </label>
              <input
                type="text"
                id={id("description")}
                name={name("description")}
                className="cms-menu-control"
                value={row.description}
                maxLength={MAX_MENU_DESCRIPTION_LENGTH}
                aria-describedby={
                  issues?.has("description")
                    ? id("description-error")
                    : id("description-help")
                }
                aria-invalid={issues?.has("description") ? "true" : undefined}
              />
              <span className="cms-field-help" id={id("description-help")}>
                Optional: a short line the site shows with this item.
              </span>
              <Messages
                id={id("description-error")}
                messages={issues?.get("description")}
              />
            </div>
          )}
        </div>

        <button
          type="submit"
          name="row_action"
          value={`add:${index}`}
          className="cms-menu-add-below btn btn-ghost btn-sm"
          disabled={!can.add}
          formAction={target("add")}
        >
          <Icon name="plus" size={14} />
          Add an item below
        </button>
      </fieldset>
    </li>
  );
};

/**
 * The menu editor: the tree as an outline of item cards, one per row.
 *
 * It is a plain form. Every button on a row — move, nest, un-nest, add,
 * remove — posts the whole form back with its action and the server answers
 * with the rows rearranged, nothing saved; Save draft posts the same form
 * without an action. So the editor needs no script at all, and a row action
 * loses nothing the editor typed.
 */
export const MenuForm = ({
  user,
  formCsrfToken,
  publishCsrfToken,
  discardCsrfToken,
  navCsrfToken,
  menu,
  rows,
  pages,
  files,
  baseRevisionId,
  latestRevisionId,
  latestRevisionAt,
  publishedRevisionId,
  publishedRevisionAt,
  issues,
  formErrors,
  conflict,
  refusedPublish,
  notice,
}: MenuFormProps) => {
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
  const publishWhy = publishReason(hasDraft, upToDate);
  const roomToAdd = canAdd(rows, menu);

  // The banner names each item with a problem once, linked to its card, and
  // says the menu-wide ones (the item cap, an expired page) in its own words.
  const issueFields: FlashField[] = [
    ...(formErrors ?? []).map((message) => ({ label: message })),
    ...(issues?.menu ?? []).map((message) => ({ label: message })),
    ...[...(issues?.byRow.keys() ?? [])]
      .sort((a, b) => a - b)
      .map((row) => ({ id: `menu-item-${row + 1}`, label: `Item ${row + 1}` })),
  ];
  const itemCount = issues?.byRow.size ?? 0;
  const fixLine =
    itemCount === 0
      ? undefined
      : itemCount === 1
        ? "Fix this item and try again:"
        : `Fix these ${itemCount} items and try again:`;

  return (
    <Layout
      title={`${slotTitle(menu)} - ${SITE_NAME}`}
      name="cms"
      description="Edit a menu."
      canonicalPath={`/cms/menus/${menu.id}`}
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        breadcrumb={
          <>
            <a href="/cms/menus">Menus</a> / <span>{slotTitle(menu)}</span>
          </>
        }
        title={slotTitle(menu)}
        description={menu.help ?? undefined}
        after={
          <p className="cms-slot-meta">
            <code>{menu.name}</code> · {limitsLine(menu)}
          </p>
        }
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
              <a href={`/cms/menus/${menu.id}`}>Load their version</a> instead
              to start from what they saved.
            </>
          }
          dismissible
        />
      )}

      {issueFields.length > 0 && (
        <Flash
          tone="error"
          title={refusedPublish ? "Couldn't publish." : "Couldn't save draft."}
          detail={fixLine}
          fields={issueFields}
          dismissible
        />
      )}

      <form
        id="cms-menu-form"
        method="POST"
        action={`/cms/menus/${menu.id}`}
        className="cms-menu-form"
      >
        {/* First in the form, so Enter in a box saves rather than pressing
            the first row's Move up: implicit submission uses the form's
            first submit button. */}
        <button type="submit" className="sr-only" tabIndex={-1}>
          Save draft
        </button>
        <input type="hidden" name="_csrf" value={formCsrfToken} />
        <input
          type="hidden"
          name="base_revision"
          value={baseRevisionId ?? ""}
        />

        {rows.length === 0 ? (
          <p className="cms-blocks-empty">
            This menu has no items yet. Add one below.
          </p>
        ) : (
          <ol className="cms-menu-rows" id="menu-items">
            {rows.map((row, index) => (
              <MenuRowFields
                key={`${index}:${row.level}`}
                row={row}
                index={index}
                rows={rows}
                menu={menu}
                pages={pages}
                files={files}
                issues={issues?.byRow.get(index)}
              />
            ))}
          </ol>
        )}

        <button
          type="submit"
          name="row_action"
          value="append"
          formAction={`/cms/menus/${menu.id}#menu-item-${rows.length + 1}`}
          className="cms-menu-append"
          disabled={!roomToAdd}
          aria-describedby={roomToAdd ? undefined : "menu-full"}
        >
          <Icon name="plus" size={16} />
          Add item
        </button>
        {!roomToAdd && (
          <p className="cms-action-reason" id="menu-full">
            This menu holds {menu.maxItems} item
            {menu.maxItems === 1 ? "" : "s"} at most. Remove one to add another.
          </p>
        )}
      </form>

      <section className="cms-actions" aria-label="Publishing">
        <p className="cms-publish-status" role="status">
          {status}
        </p>
        <div className="cms-action-buttons">
          <button
            type="submit"
            form="cms-menu-form"
            className={`cms-save btn ${canPublish ? "btn-secondary" : "btn-primary"}`}
          >
            {conflict ? "Overwrite and save" : "Save draft"}
          </button>
          <form
            method="POST"
            action={`/cms/menus/${menu.id}/publish`}
            data-confirm="The site picks it up within seconds."
            data-confirm-title={`Publish '${slotTitle(menu)}'?`}
            data-confirm-label="Publish"
            data-confirm-danger="false"
          >
            <input type="hidden" name="_csrf" value={publishCsrfToken} />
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
          {discardCsrfToken && canPublish && publishedRevisionId && (
            <DiscardDraft
              action={`/cms/menus/${menu.id}/discard`}
              csrfToken={discardCsrfToken}
              title={slotTitle(menu)}
            />
          )}
          <a
            className="cms-history-link btn btn-ghost"
            href={`/cms/menus/${menu.id}/history`}
          >
            History
          </a>
        </div>
        {publishWhy && (
          <p className="cms-action-reason">
            <span id="publish-reason">{publishWhy}</span>
          </p>
        )}
      </section>
    </Layout>
  );
};

export interface MenuUnavailableProps {
  user: User;
  menu: MenuRecord;
  navCsrfToken?: string;
}

/** A menu a deploy stopped declaring: flagged, kept, not editable. */
export const MenuUnavailable = ({
  user,
  menu,
  navCsrfToken,
}: MenuUnavailableProps) => (
  <Layout
    title={`${slotTitle(menu)} - ${SITE_NAME}`}
    name="cms"
    user={user}
    csrfToken={navCsrfToken}
    noindex
  >
    <p className="cms-breadcrumb">
      <a href="/cms/menus">Menus</a> / <span>{slotTitle(menu)}</span>
    </p>
    <h1>{slotTitle(menu)}</h1>
    <Flash
      tone="warning"
      title={
        <>
          The menu <code>{menu.name}</code> is no longer declared in the site's
          code. Its saved content is kept but cannot be edited until it is
          declared again.
        </>
      }
    />
  </Layout>
);
