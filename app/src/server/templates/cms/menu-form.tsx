import { MAX_MENU_DESCRIPTION_LENGTH } from "@alexpricedev/billet-cms/fields";
import {
  type MenuItemParts,
  menuItemGoes,
  menuItemTitle,
} from "@shared/menu-summary";
import { DiscardDraft } from "../../components/cms/discard-draft";
import { LinkTypeIcon } from "../../components/cms/field-control";
import { SaveBar } from "../../components/cms/save-bar";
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
import { publishStatus } from "../../utils/publish-status";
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
  /** The row a row action left the editor at, which renders open. */
  openRow?: number | null;
  /** The rows are what the editor posted or rearranged, not a saved revision. */
  unsavedRows?: boolean;
}

const KIND_LABELS: Record<MenuRowKind, string> = {
  page: "Page",
  file: "File",
  url: "URL",
  label: "Label only",
};

/** The types in the order the switch offers them. */
const MENU_KINDS = ["page", "file", "url", "label"] as const;

/** What a link reads as once the page or file behind it is deleted. */
const GONE = {
  page: "A page that no longer exists",
  file: "A file that no longer exists",
};

const KindIcon = ({ kind, size = 14 }: { kind: MenuRowKind; size?: number }) =>
  kind === "label" ? (
    <Icon name="list-tree" size={size} />
  ) : (
    <LinkTypeIcon kind={kind} size={size} />
  );

/** What a row's closed line says, before the editor changes it. */
const rowParts = (
  row: MenuRow,
  pages: PageOption[],
  files: FileOption[],
): MenuItemParts => {
  const link = { kind: row.kind, label: row.label, newTab: row.newTab };
  if (row.kind === "page") {
    const page = pages.find(({ id }) => id === row.pageId);
    const gone = row.pageId === "" ? "" : GONE.page;
    return {
      ...link,
      targetName: page?.title ?? gone,
      target: page?.url ?? gone,
    };
  }
  if (row.kind === "file") {
    const file = files.find(({ id }) => id === row.fileId);
    const gone = row.fileId === "" ? "" : GONE.file;
    return {
      ...link,
      targetName: file?.name ?? gone,
      target: file?.filename ?? gone,
    };
  }
  return {
    ...link,
    targetName: "",
    target: row.kind === "url" ? row.url : "",
  };
};

/** How many items sit under a row, which Remove takes with it. */
const rowsUnder = (rows: MenuRow[], index: number): number => {
  const after = rows.slice(index + 1);
  const end = after.findIndex((row) => row.level <= rows[index].level);
  return end === -1 ? after.length : end;
};

const pageText = (page: PageOption): string => `${page.title} (${page.url})`;

const fileText = (file: FileOption): string =>
  `${file.name} (${file.filename})`;

/** How the outline works and how deep it goes, for the line under its title. */
const introLine = (menu: MenuRecord): string =>
  menu.depth === 1
    ? "Select an item to change it. This menu has one level."
    : `Select an item to change it. Items can sit up to ${menu.depth} levels deep.`;

const itemWord = (count: number): string => (count === 1 ? "item" : "items");

/** How much of the menu is used, beside Add item. */
const countLine = (rows: MenuRow[], menu: MenuRecord): string =>
  menu.maxItems === null
    ? `${rows.length} ${itemWord(rows.length)}`
    : `${rows.length} of ${menu.maxItems} ${itemWord(menu.maxItems)}`;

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
 * row rather than at the top. The server never sees the fragment.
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
  item,
  label,
  enabled,
  formAction,
}: {
  action: RowActionKind;
  row: number;
  icon: IconName;
  /** The item's words, so a screen reader hears which one it moves. */
  item: string;
  label: string;
  enabled: boolean;
  formAction: string;
}) => (
  <button
    type="submit"
    name="row_action"
    value={`${action}:${row}`}
    formAction={formAction}
    className="btn btn-icon"
    aria-label={`${label}: ${item}`}
    title={label}
    disabled={!enabled}
  >
    <Icon name={icon} size={16} />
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
  open,
}: {
  row: MenuRow;
  index: number;
  rows: MenuRow[];
  menu: MenuRecord;
  pages: PageOption[];
  files: FileOption[];
  issues?: Map<string, string[]>;
  open: boolean;
}) => {
  const n = index + 1;
  const name = (part: string) => `rows.${index}.${part}`;
  const id = (part: string) => `menu-${n}-${part}`;
  const can = rowAbilities(rows, index, menu);
  const under = rowsUnder(rows, index);
  const target = (action: RowActionKind) =>
    actionTarget(menu, rows, action, index);

  const chosen = pages.find((page) => page.id === row.pageId);
  const chosenFile = files.find((file) => file.id === row.fileId);
  const invalid = issues !== undefined && issues.size > 0;
  const parts = rowParts(row, pages, files);
  const title = menuItemTitle(parts);
  const aria = (part: string) =>
    issues?.has(part)
      ? {
          "aria-invalid": "true" as const,
          "aria-describedby": id(`${part}-error`),
        }
      : {};

  return (
    <li className="cms-menu-row" data-level={row.level} id={`menu-item-${n}`}>
      <details
        className={
          invalid ? "cms-menu-item cms-menu-item-alert" : "cms-menu-item"
        }
        open={open || invalid}
        data-menu-item
      >
        <summary className="cms-fold-summary">
          {/* All four are here and the checked type's shows, as with the
              destinations below, so the icon follows without a script. */}
          {MENU_KINDS.map((kind) => (
            <span key={kind} className="cms-fold-icon" data-menu-icon={kind}>
              <KindIcon kind={kind} size={16} />
            </span>
          ))}
          <span className="cms-fold-text">
            <span className="cms-fold-title" data-fold-title>
              {title}
            </span>
            <span className="cms-fold-meta" data-fold-meta>
              {menuItemGoes(parts)}
            </span>
          </span>
          {row.level > 1 && (
            <span className="sr-only">(level {row.level})</span>
          )}
          {invalid && <span className="cms-fold-alert">Needs fixing</span>}
          <Icon name="chevron-right" className="cms-fold-chevron" />
        </summary>
        <fieldset className="cms-menu-panel">
          <legend className="sr-only">{title}</legend>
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
                {MENU_KINDS.map((kind) => (
                  <label key={kind} className="cms-link-type">
                    <input
                      type="radio"
                      className="sr-only"
                      name={name("kind")}
                      value={kind}
                      checked={row.kind === kind}
                    />
                    <KindIcon kind={kind} />
                    <span>{KIND_LABELS[kind]}</span>
                  </label>
                ))}
              </div>
            </div>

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
              <Messages
                id={id("label-error")}
                messages={issues?.get("label")}
              />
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
                    {GONE.page}
                  </option>
                )}
                {pages.map((page) => (
                  <option
                    key={page.id}
                    value={page.id}
                    data-name={page.title}
                    data-target={page.url}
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
                    {GONE.file}
                  </option>
                )}
                {files.map((file) => (
                  <option
                    key={file.id}
                    value={file.id}
                    data-name={file.name}
                    data-target={file.filename}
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

            {/* Only on a menu the site draws one for: a box whose words appear
              nowhere is worse than no box. */}
            {menu.descriptions && (
              <div className="cms-menu-text cms-menu-description">
                <label
                  className="cms-field-sublabel"
                  htmlFor={id("description")}
                >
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

          <div className="cms-menu-actions">
            <RowButton
              action="up"
              row={index}
              icon="arrow-up"
              item={title}
              label="Move up"
              enabled={can.up}
              formAction={target("up")}
            />
            <RowButton
              action="down"
              row={index}
              icon="arrow-down"
              item={title}
              label="Move down"
              enabled={can.down}
              formAction={target("down")}
            />
            <RowButton
              action="outdent"
              row={index}
              icon="indent-decrease"
              item={title}
              label="Move out a level"
              enabled={can.outdent}
              formAction={target("outdent")}
            />
            <RowButton
              action="indent"
              row={index}
              icon="indent-increase"
              item={title}
              label="Move in, under the item above"
              enabled={can.indent}
              formAction={target("indent")}
            />
            <button
              type="submit"
              name="row_action"
              value={`add:${index}`}
              className="btn btn-ghost"
              disabled={!can.add}
              formAction={target("add")}
            >
              <Icon name="plus" size={16} />
              Add below
            </button>
            <button
              type="submit"
              name="row_action"
              value={`remove:${index}`}
              formAction={target("remove")}
              className="btn btn-ghost cms-menu-remove"
            >
              {under === 0 ? "Remove" : `Remove with ${under} under it`}
            </button>
          </div>
        </fieldset>
      </details>
    </li>
  );
};

/**
 * The menu editor: the tree as an outline, one line per item in one card.
 *
 * Each row is a `<details>`: closed it says the item's words and where it goes,
 * open it holds the item's fields and its buttons. A closed row's fields still
 * submit, so folding never changes what is saved. A row renders open when it
 * has something to fix, or when the last action left the editor at it.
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
  openRow = null,
  unsavedRows = false,
}: MenuFormProps) => {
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
  const unsaved =
    Boolean(conflict) ||
    (!refusedPublish &&
      (unsavedRows || Boolean(issues) || (formErrors?.length ?? 0) > 0));
  const roomToAdd = canAdd(rows, menu);

  // The banner names each item with a problem once, linked to its card, and
  // says the menu-wide ones (the item cap, an expired page) in its own words.
  const issueFields: FlashField[] = [
    ...(formErrors ?? []).map((message) => ({ label: message })),
    ...(issues?.menu ?? []).map((message) => ({ label: message })),
    ...[...(issues?.byRow.keys() ?? [])]
      .sort((a, b) => a - b)
      .map((row) => ({
        id: `menu-item-${row + 1}`,
        label: rows[row]
          ? menuItemTitle(rowParts(rows[row], pages, files))
          : `Item ${row + 1}`,
      })),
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
        after={<p className="cms-menu-intro">{introLine(menu)}</p>}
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
                open={index === openRow}
              />
            ))}
          </ol>
        )}

        <div className="cms-menu-foot">
          <button
            type="submit"
            name="row_action"
            value="append"
            formAction={`/cms/menus/${menu.id}#menu-item-${rows.length + 1}`}
            className="btn btn-secondary"
            disabled={!roomToAdd}
            aria-describedby={roomToAdd ? undefined : "menu-full"}
          >
            <Icon name="plus" size={16} />
            Add item
          </button>
          {roomToAdd ? (
            <p className="cms-menu-count">{countLine(rows, menu)}</p>
          ) : (
            <p className="cms-menu-count" id="menu-full">
              This menu holds {menu.maxItems} {itemWord(menu.maxItems ?? 0)} at
              most. Remove one to add another.
            </p>
          )}
        </div>
      </form>

      <SaveBar
        formId="cms-menu-form"
        status={status}
        unsaved={unsaved}
        canPublish={canPublish}
        saveLabel={conflict ? "Overwrite and save" : "Save draft"}
        publish={{
          action: `/cms/menus/${menu.id}/publish`,
          csrfToken: publishCsrfToken,
          revisionId: latestRevisionId,
          title: `Publish '${slotTitle(menu)}'?`,
          message: "The site picks it up within seconds.",
        }}
      >
        <a
          className="cms-history-link btn btn-ghost"
          href={`/cms/menus/${menu.id}/history`}
        >
          History
        </a>
        {discardCsrfToken && canPublish && publishedRevisionId && (
          <DiscardDraft
            action={`/cms/menus/${menu.id}/discard`}
            csrfToken={discardCsrfToken}
            title={slotTitle(menu)}
          />
        )}
      </SaveBar>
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
