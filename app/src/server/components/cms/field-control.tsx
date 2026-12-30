import {
  type FieldMetadata,
  MAX_ALT_LENGTH,
} from "@alexpricedev/billet-cms/contract";
import {
  type RichTextDocument,
  type VideoProvider,
  videoEmbedUrl,
} from "@alexpricedev/billet-cms/fields";
import { renderCmsVideo } from "@alexpricedev/billet-cms/server";
import type { ComponentChildren, JSX } from "preact";
import type { PageOption } from "../../services/content/pages";
import {
  type RecordOptions,
  TAG_OPTIONS_KEY,
} from "../../services/content/record-options";
import type { FileOption } from "../../services/files";
import { Icon } from "../icons";
import { ImagePicker, type PickerImage } from "./image-picker";
import { RichTextView } from "./rich-text";
import { type VideoLibrary, VideoUpload } from "./video-upload";

/**
 * One CMS form control, generated from the field metadata a site published.
 *
 * The CMS never imported the site's block code, so everything here comes from
 * `FieldMetadata`: the kind picks the control, `max`/`min` the limits, and for a
 * list the item metadata is nested under `of`, which is what lets a repeatable
 * control be built recursively.
 *
 * Controls are `data-*` driven rather than named inputs. The editor's save is a
 * single hidden `content` field holding the whole JSON document (see the
 * `cms-form` client script): with JavaScript on, that field is rebuilt from
 * these controls; with it off, the stored JSON is submitted unchanged, so the
 * form still round-trips a save that changes nothing.
 *
 * Every control carries an accessible name: a `<label for>` where one control
 * matches the field, a `<fieldset>`/`<legend>` where several do. A list row has
 * no stable id — a row can be cloned — so it is named with `aria-label`
 * instead.
 */

const EMPTY_DOCUMENT: RichTextDocument = { type: "doc", content: [] };

/** Last-resort scope for a link with no id or row name; see `radioName`. */
let unscopedLink = 0;

const asRichTextDocument = (value: unknown): RichTextDocument => {
  if (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "doc"
  ) {
    return value as RichTextDocument;
  }
  return EMPTY_DOCUMENT;
};

const asString = (value: unknown): string =>
  typeof value === "string" ? value : "";

interface ValueRecord {
  [key: string]: unknown;
}

const asRecord = (value: unknown): ValueRecord =>
  typeof value === "object" && value !== null ? (value as ValueRecord) : {};

/** One validation message, pointing at a field by dotted path. */
export interface FieldError {
  path: string;
  message: string;
}

export interface FieldControlProps {
  field: FieldMetadata;
  value: unknown;
  /** Id base for the label/control pair; absent for a row without a stable id. */
  idBase?: string;
  /** Validation messages for this control, if any. */
  errors?: FieldError[];
  /**
   * An accessible name to use instead of the field's own label. List rows use
   * it: a row's item field is named "item" in the metadata, so the list's own
   * label — "Tags" rather than a second "item" — names each row. A row is also
   * where ids stop, because a cloned row would repeat them.
   */
  labelOverride?: string;
  /**
   * Where a control sits in the tree, for the few things that need to differ
   * between two copies even when ids can't: a radio group's `name` has to be
   * unique per link, or picking a type in one list row unchecks it in the next.
   */
  nameScope?: string;
  /**
   * Whether this control is a direct child of a `group`.
   *
   * A group heading owns the group's one required marker, so a child never
   * repeats it: two asterisks stacked over one column read as two labels for
   * the same thing. The child is still `aria-required`; only the visible
   * marker is the group's to show.
   */
  inGroup?: boolean;
  /** The CMS pages a `link` field may point at, for the internal-link picker. */
  pages?: PageOption[];
  /** The files a `link` field and a rich text link may point at. */
  files?: FileOption[];
  /** The records a `ref` field may point at, keyed by collection name. */
  refOptions?: RecordOptions;
  /**
   * The uploads the form's `image` fields currently reference, keyed by media
   * id. One read covers every field and list row; an id with no entry is an
   * upload that no longer exists, which the picker says so the editor replaces
   * it.
   */
  pickerImages?: Map<string, PickerImage>;
  /** Set only when a field here takes uploaded videos. */
  videoLibrary?: VideoLibrary;
  /**
   * The CSRF token bound to `POST /cms/media`, for the pickers' drop zones.
   * Required: an omitted token would render pickers that only fail at upload
   * time, so every form that can hold an image field must mint one.
   */
  uploadCsrfToken: string;
}

const describedBy = (...ids: (string | undefined)[]): string | undefined => {
  const present = ids.filter((id): id is string => Boolean(id));
  return present.length > 0 ? present.join(" ") : undefined;
};

const fieldName = (field: FieldMetadata): string => field.label ?? field.name;

/**
 * A list field's help text, with its maximum spelled out.
 *
 * The Add button disables at `max`, so the editor is told "Up to N items"
 * instead of discovering the limit through a refused save. The field's own
 * `help` is kept and the limit joined into the single help element the
 * control's `aria-describedby` points at.
 */
const listHelp = (field: FieldMetadata): string | undefined => {
  const limit =
    field.max === undefined
      ? null
      : `Up to ${field.max} ${field.max === 1 ? "item" : "items"}.`;
  if (field.help && limit) return `${field.help} ${limit}`;
  return field.help ?? limit ?? undefined;
};

const FieldLabelText = ({
  field,
  inGroup = false,
}: {
  field: FieldMetadata;
  inGroup?: boolean;
}): JSX.Element => (
  <>
    {fieldName(field)}
    {!inGroup && field.required && <span className="cms-required"> *</span>}
  </>
);

/**
 * A group heading: the container's title, never a second label.
 *
 * A group owns exactly one required marker, and it sits here. A required group
 * carries the asterisk; an optional one says "Optional" beside its name, and
 * its parts carry no marker of their own — inside a group they are required (or
 * not) by the group's own state, so a second asterisk would read as a second
 * label for the same control.
 *
 * An optional link is optional only while it is empty: once the editor starts
 * filling it in, it has become a link that must be complete, so the asterisk
 * takes the place of "Optional". Both are rendered and the stylesheet swaps
 * them, because "in use" is what CSS reads from the inputs themselves.
 *
 * `text` is the field's own name, or the list's name when the row overrides it.
 * The marker belongs to the control, not the word, so an overridden heading
 * carries it too — otherwise a required link in a list row has no marker
 * anywhere, since its sub-labels never render one.
 */
const HeadingText = ({
  text,
  field,
  inGroup = false,
}: {
  text: string;
  field: FieldMetadata;
  inGroup?: boolean;
}): JSX.Element => {
  if (inGroup) return <>{text}</>;
  if (field.required) {
    return (
      <>
        {text}
        <span className="cms-required"> *</span>
      </>
    );
  }
  return (
    <>
      {text}
      {field.kind === "link" && <span className="cms-required"> *</span>}
      <span className="cms-field-optional"> Optional</span>
    </>
  );
};

const GroupLabelText = ({
  field,
  inGroup = false,
}: {
  field: FieldMetadata;
  inGroup?: boolean;
}): JSX.Element => (
  <HeadingText text={fieldName(field)} field={field} inGroup={inGroup} />
);

const FieldHelp = ({
  help,
  id,
  className,
}: {
  help?: string;
  id?: string;
  className?: string;
}): JSX.Element | null =>
  help ? (
    <span
      className={className ? `cms-field-help ${className}` : "cms-field-help"}
      id={id}
    >
      {help}
    </span>
  ) : null;

const FieldErrors = ({
  errors,
  id,
}: {
  errors?: FieldError[];
  id?: string;
}): JSX.Element | null =>
  errors && errors.length > 0 ? (
    <ul className="cms-field-errors" id={id}>
      {errors.map((error, index) => (
        <li key={`${error.path}:${index}`}>{error.message}</li>
      ))}
    </ul>
  ) : null;

/**
 * The errors that belong to one box of a multi-part field.
 *
 * Paths arrive dotted and rooted at the field (`cta.url`, or `feature.cta.url`
 * when the control sits below a group). Matching only the last segment would
 * hand a whole-field error for a field literally named "title" or "url" to
 * that part's box, so the match names the field's own path.
 */
const partErrors = (
  errors: FieldError[] | undefined,
  fieldName: string,
  part: string,
): FieldError[] =>
  (errors ?? []).filter(
    (error) =>
      error.path === `${fieldName}.${part}` ||
      error.path.endsWith(`.${fieldName}.${part}`),
  );

/** The five destinations a link field offers, in the switch's order. */
const LINK_TYPES = ["url", "page", "file", "email", "phone"] as const;
type LinkType = (typeof LINK_TYPES)[number];

const LINK_TYPE_LABELS: Record<LinkType, string> = {
  url: "URL",
  page: "Page",
  file: "File",
  email: "Email",
  phone: "Phone",
};

/**
 * The paths each kind draws inside the shared 14px line icon.
 *
 * The five share every svg attribute, so only the shapes differ; `url` is the
 * globe, `page` a document, `file` a document with a download arrow, `email`
 * an envelope and `phone` a handset.
 */
const LINK_TYPE_PATHS: Record<LinkType, JSX.Element> = {
  url: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11" />
      <path d="M8 2.5c1.5 1.6 2.3 3.4 2.3 5.5S9.5 11.9 8 13.5C6.5 11.9 5.7 10.1 5.7 8S6.5 4.1 8 2.5Z" />
    </>
  ),
  page: (
    <>
      <path d="M4 2.5h5l3 3v8H4z" />
      <path d="M9 2.5v3h3" />
    </>
  ),
  file: (
    <>
      <path d="M4 2.5h5l3 3v8H4z" />
      <path d="M8 7v4.5" />
      <path d="m6.2 9.8 1.8 1.8 1.8-1.8" />
    </>
  ),
  email: (
    <>
      <rect x="2" y="4" width="12" height="8" rx="1" />
      <path d="m2.5 4.5 5.5 4 5.5-4" />
    </>
  ),
  phone: (
    <path d="M5.5 2.5c.4 0 .7.2.9.6l.7 1.5c.2.4.1.8-.2 1.1l-.8.7a8 8 0 0 0 3.3 3.3l.7-.8c.3-.3.7-.4 1.1-.2l1.5.7c.4.2.6.5.6.9v1.4c0 .6-.5 1.1-1.1 1.1A10.4 10.4 0 0 1 2.5 3.6c0-.6.5-1.1 1.1-1.1h1.9Z" />
  ),
};

/**
 * The 14px line icons on the type switch and inside the destination input.
 *
 * Decorative: the switch option's own text names it, and the input has a
 * visually hidden label, so every icon is `aria-hidden`.
 */
export const LinkTypeIcon = ({
  kind,
  size = 14,
}: {
  kind: LinkType;
  size?: number;
}): JSX.Element => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {LINK_TYPE_PATHS[kind]}
  </svg>
);

/**
 * One destination wrapper: the visually hidden label, its type icon, the
 * control, and the error list when this is the selected type and it has one.
 *
 * Five destinations share this markup, so the wiring lives here rather than
 * being repeated per control; `active` is what decides whether the error list
 * is rendered under a destination the editor can currently see.
 */
const pageText = (page: PageOption): string => `${page.title} (${page.url})`;

const fileText = (file: FileOption): string =>
  `${file.name} (${file.filename})`;

/**
 * A select's options again, as a search box over a list: a ref to 150 FAQs or
 * a link to one of a few hundred pages is a dropdown nobody can scroll
 * through. It ships hidden beside the select inside a `data-pick` wrapper; the
 * editor script reveals it, hides the select and writes each pick back into
 * the select, which stays the value the form saves — so without JavaScript
 * the dropdown still works.
 */
const SearchPick = ({
  label,
  query,
  options,
  required,
  invalid,
  describedBy,
}: {
  label: string;
  /** The current pick's text, shown in the box. */
  query: string;
  options: {
    value: string;
    text: string;
    selected: boolean;
    /** Shown after the text, and matched by the search like it. */
    tags?: string[];
  }[];
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
}): JSX.Element => (
  <div className="cms-pick-search" data-pick-search hidden>
    <input
      type="text"
      className="cms-pick-query"
      role="combobox"
      autocomplete="off"
      aria-autocomplete="list"
      aria-expanded="false"
      aria-label={label}
      aria-required={required ? "true" : undefined}
      aria-invalid={invalid ? "true" : undefined}
      aria-describedby={describedBy}
      placeholder="Search…"
      value={query}
      data-pick-query
    />
    <div
      className="cms-pick-options"
      role="listbox"
      aria-label={label}
      hidden
      data-pick-options
    >
      {options.map((option) => (
        <div
          key={option.value}
          role="option"
          tabIndex={-1}
          aria-selected={option.selected ? "true" : "false"}
          data-value={option.value}
        >
          {option.text}
          {option.tags && option.tags.length > 0 && (
            // A space before it, so the search reads "Title Tag", not "TitleTag".
            <>
              {" "}
              <span className="cms-pick-tags">{option.tags.join(", ")}</span>
            </>
          )}
        </div>
      ))}
      <div className="cms-pick-none" hidden data-pick-none>
        No match
      </div>
    </div>
  </div>
);

const LinkDestination = ({
  kind,
  label,
  htmlFor,
  active,
  errors,
  errorId,
  children,
}: {
  kind: LinkType;
  label: string;
  htmlFor?: string;
  active: boolean;
  errors: FieldError[];
  errorId?: string;
  children: JSX.Element;
}): JSX.Element => (
  <div className="cms-link-destination" data-link-destination={kind}>
    <label className="sr-only" htmlFor={htmlFor}>
      {label}
    </label>
    <span className="cms-link-icon" aria-hidden="true">
      <LinkTypeIcon kind={kind} />
    </span>
    {children}
    {active && <FieldErrors errors={errors} id={errorId} />}
  </div>
);

const RichTextToolbar = ({
  editorId,
  files,
}: {
  editorId?: string;
  files?: FileOption[];
}): JSX.Element => (
  <div
    className="cms-rte-toolbar"
    role="toolbar"
    aria-label="Formatting"
    aria-controls={editorId}
  >
    <button
      type="button"
      data-rich-command="bold"
      aria-label="Bold"
      title="Bold"
    >
      <Icon name="bold" />
    </button>
    <button
      type="button"
      data-rich-command="italic"
      aria-label="Italic"
      title="Italic"
    >
      <Icon name="italic" />
    </button>
    <button
      type="button"
      data-rich-command="h2"
      aria-label="Heading 2"
      title="Heading 2 (press again for normal text)"
    >
      <Icon name="heading-2" />
    </button>
    <button
      type="button"
      data-rich-command="h3"
      aria-label="Heading 3"
      title="Heading 3 (press again for normal text)"
    >
      <Icon name="heading-3" />
    </button>
    <button
      type="button"
      data-rich-command="h4"
      aria-label="Heading 4"
      title="Heading 4 (press again for normal text)"
    >
      <Icon name="heading-4" />
    </button>
    <button
      type="button"
      data-rich-command="bulletList"
      aria-label="Bullet list"
      title="Bullet list"
    >
      <Icon name="list" />
    </button>
    <button
      type="button"
      data-rich-command="orderedList"
      aria-label="Numbered list"
      title="Numbered list"
    >
      <Icon name="list-ordered" />
    </button>
    <button
      type="button"
      data-rich-command="link"
      aria-label="Link"
      title="Link"
    >
      <Icon name="link" />
    </button>
    {/* Links the selected words to a file. A rich text file link stores the
        file's id and the site reads it with the file's current URL, so a
        pasted URL would break on the next replace; this is the way to make
        one. Like the rest of the toolbar it needs the editor script. */}
    {files && files.length > 0 && (
      <select
        className="cms-rte-file"
        data-rich-file
        aria-label="Link to a file"
        title="Link the selected words to a file"
      >
        <option value="">File…</option>
        {files.map((file) => (
          <option key={file.id} value={file.id}>
            {file.name}
          </option>
        ))}
      </select>
    )}
  </div>
);

const SUBLABEL_CLASS = "cms-field-sublabel";

/**
 * A small label for one control inside a composite field.
 *
 * It is a real `<label for>` when the control has an id, and a plain span when
 * it does not (a list row); the control carries `aria-label` in that case.
 */
const SubControlLabel = ({
  htmlFor,
  children,
}: {
  htmlFor?: string;
  children: ComponentChildren;
}): JSX.Element =>
  htmlFor ? (
    <label className={SUBLABEL_CLASS} htmlFor={htmlFor}>
      {children}
    </label>
  ) : (
    <span className={SUBLABEL_CLASS}>{children}</span>
  );

const ListItemControl = ({
  field,
  value,
  listLabel,
  nameScope,
  placeholder = false,
  pages,
  files,
  refOptions,
  pickerImages,
  videoLibrary,
  uploadCsrfToken,
}: {
  field: FieldMetadata;
  value: unknown;
  /** The list's own label, so every Add/Remove names the list it belongs to. */
  listLabel: string;
  /** Where the row sits, so a link in it gets radio names of its own. */
  nameScope: string;
  /**
   * The one row an empty list renders so a required list has somewhere to type.
   * It is not a stored entry, so the client drops it while it holds nothing —
   * a row the editor added is a real one and is kept.
   */
  placeholder?: boolean;
  pages?: PageOption[];
  /** The files a `link` field and a rich text link may point at. */
  files?: FileOption[];
  refOptions?: RecordOptions;
  pickerImages?: Map<string, PickerImage>;
  /** Set only when a field here takes uploaded videos. */
  videoLibrary?: VideoLibrary;
  uploadCsrfToken: string;
}): JSX.Element => (
  <div
    className="cms-list-item"
    data-list-item
    data-list-item-placeholder={placeholder ? "" : undefined}
  >
    {/* The row's label repeats the list's heading, so it is visually hidden
        (CSS) and stays only as the control's name; the row's own controls,
        the same arrows and Remove a block has, sit beside its fields. */}
    <FieldControl
      field={field}
      value={value}
      labelOverride={listLabel}
      nameScope={nameScope}
      pages={pages}
      files={files}
      refOptions={refOptions}
      pickerImages={pickerImages}
      videoLibrary={videoLibrary}
      uploadCsrfToken={uploadCsrfToken}
    />
    {/* Up and Down move the row; the client reads rows in DOM order, so a
        moved row saves in its new place with nothing renumbered. With
        JavaScript off the buttons do nothing and the stored order stands. */}
    <div className="cms-list-actions">
      <button
        type="button"
        className="cms-block-move cms-row-control"
        data-list-up
        aria-label={`Move up in ${listLabel}`}
        title="Move up"
      >
        <Icon name="arrow-up" size={14} />
      </button>
      <button
        type="button"
        className="cms-block-move cms-row-control"
        data-list-down
        aria-label={`Move down in ${listLabel}`}
        title="Move down"
      >
        <Icon name="arrow-down" size={14} />
      </button>
      <button
        type="button"
        className="cms-block-remove cms-row-control"
        data-list-remove
        aria-label={`Remove from ${listLabel}`}
      >
        Remove
      </button>
    </div>
  </div>
);

/** The label of a single-input control, or its list-row stand-in. */
const ControlLabel = ({
  field,
  controlId,
  labelOverride,
  inGroup,
}: {
  field: FieldMetadata;
  controlId?: string;
  labelOverride?: string;
  inGroup: boolean;
}): JSX.Element =>
  labelOverride ? (
    <span className="cms-field-label">{labelOverride}</span>
  ) : (
    <label className="cms-field-label" htmlFor={controlId}>
      <FieldLabelText field={field} inGroup={inGroup} />
    </label>
  );

export const FieldControl = ({
  field,
  value,
  idBase,
  errors,
  labelOverride,
  nameScope,
  inGroup = false,
  pages,
  files,
  refOptions,
  pickerImages,
  videoLibrary,
  uploadCsrfToken,
}: FieldControlProps): JSX.Element => {
  const required = field.required;
  const invalid = errors && errors.length > 0;
  // Rows pass no idBase: their controls are named by `aria-label` alone.
  const controlId = labelOverride ? undefined : (idBase ?? field.name);
  const idFor = (suffix: string): string | undefined =>
    controlId ? `${controlId}-${suffix}` : undefined;
  const helpId = idFor("help");
  const errorId = idFor("error");
  // Only ids that render: FieldHelp needs `field.help`, FieldErrors needs errors.
  const described = describedBy(
    field.help ? helpId : undefined,
    invalid ? errorId : undefined,
  );
  const countId = idFor("count");

  switch (field.kind) {
    case "text": {
      // A field that allows more than a long line is still one plain string, so
      // the control is picked from `max` alone — there is no field option. A
      // three-row textarea (the client grows it as the editor types) gives them
      // room to see the words; at 120 or under, an input keeps its one line.
      const multiline = field.max !== undefined && field.max > 120;
      const textDescribedBy =
        field.max === undefined ? described : describedBy(described, countId);
      const label = labelOverride ? (
        <span className="cms-field-label">{labelOverride}</span>
      ) : (
        <label className="cms-field-label" htmlFor={controlId}>
          <FieldLabelText field={field} inGroup={inGroup} />
        </label>
      );
      return (
        <div
          className="cms-field"
          data-field
          data-field-kind="text"
          data-field-name={field.name}
        >
          {/* The counter shares the label's row instead of taking one of its
              own under the box, where the empty space above it read as a wider
              gap to the next field. It keeps its id and live region, so
              `aria-describedby` and `cms-form.ts` are unchanged. Only a field
              with a counter gets the flex row: without one the label stays a
              direct grid child, so it spans the row and the whole line focuses
              the control. */}
          {field.max === undefined ? (
            label
          ) : (
            <div className="cms-field-label-row">
              {label}
              <p
                className="cms-field-help cms-char-count"
                id={countId}
                aria-live="polite"
                data-char-count
                data-char-max={field.max}
              >
                {asString(value).length} / {field.max}
              </p>
            </div>
          )}
          {multiline ? (
            <textarea
              id={controlId}
              data-text-input
              rows={3}
              aria-label={labelOverride}
              aria-required={required ? "true" : undefined}
              aria-invalid={invalid ? "true" : undefined}
              aria-describedby={textDescribedBy}
            >
              {asString(value)}
            </textarea>
          ) : (
            <input
              type="text"
              id={controlId}
              data-text-input
              value={asString(value)}
              aria-label={labelOverride}
              aria-required={required ? "true" : undefined}
              aria-invalid={invalid ? "true" : undefined}
              aria-describedby={textDescribedBy}
            />
          )}
          {field.max !== undefined && !invalid && (
            <p className="cms-field-errors" data-char-over hidden>
              Use {field.max} characters or fewer.
            </p>
          )}
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={field.help} id={helpId} />
        </div>
      );
    }

    case "richText": {
      // The editor carries the id, not the fieldset: two elements sharing one
      // id makes the label point at whichever the browser saw last, and the
      // editor — the actual textbox — would have no name of its own.
      const labelId = idFor("label");
      return (
        <fieldset
          className="cms-field"
          data-field
          data-field-kind="richText"
          data-field-name={field.name}
          data-rich-text-field
          aria-label={labelOverride}
        >
          {labelOverride ? (
            <span className="cms-field-label" id={labelId}>
              {labelOverride}
            </span>
          ) : (
            <legend className="cms-field-label" id={labelId}>
              <FieldLabelText field={field} inGroup={inGroup} />
            </legend>
          )}
          <RichTextToolbar editorId={controlId} files={files} />
          {/* biome-ignore lint/a11y/useSemanticElements: a rich text editor is a contenteditable document, not a single-line input or a textarea */}
          <div
            className="cms-rich-text"
            id={controlId}
            data-rich-text
            contentEditable={true}
            tabIndex={0}
            role="textbox"
            aria-multiline="true"
            aria-labelledby={controlId ? labelId : undefined}
            aria-label={controlId ? undefined : labelOverride}
            aria-required={required ? "true" : undefined}
            aria-invalid={invalid ? "true" : undefined}
            aria-describedby={described}
          >
            <RichTextView document={asRichTextDocument(value)} />
          </div>
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={field.help} id={helpId} />
        </fieldset>
      );
    }

    case "image": {
      const image = asRecord(value);
      const mediaId = asString(image.mediaId);
      // A stored id with no upload row is not an empty field: the picker says
      // "Upload not found" and the editor replaces it, while a save still
      // validates the id the content holds.
      const pickerImage = mediaId ? pickerImages?.get(mediaId) : undefined;
      return (
        <fieldset
          className="cms-field"
          data-field
          data-field-kind="image"
          data-field-name={field.name}
          data-image-min-width={field.image?.minWidth}
          id={controlId}
          aria-label={labelOverride}
          aria-invalid={invalid ? "true" : undefined}
          aria-describedby={described}
        >
          {labelOverride ? (
            <span className="cms-field-label">{labelOverride}</span>
          ) : (
            <legend className="cms-field-label">
              <FieldLabelText field={field} inGroup={inGroup} />
            </legend>
          )}
          {/* A fieldset's legend is outside its grid, so the field's 6px gap
              does not sit between the heading and a help line. The class puts
              that gap back; a list row's span label is a grid item and must not
              get it twice. */}
          <FieldHelp
            help={field.help}
            id={helpId}
            className={labelOverride ? undefined : "cms-image-help"}
          />
          {/* The picker and the alt override are spaced like separate fields;
              the wrapper is also where the heading's extra air comes from (see
              the image rules in cms.css): `after-label` subtracts the 6px a
              span label's grid gap already contributes, and `after-help` lets
              the help line keep the 6px. */}
          <div
            className={`cms-image-parts${
              labelOverride ? " cms-image-parts-after-label" : ""
            }${field.help ? " cms-image-parts-after-help" : ""}`}
          >
            {/* The shared picker is the field's first part. Its own legend is
                visually hidden so the field's heading names it once. It gets
                no id prefix: a block or list row is cloned from a `<template>`,
                so every copy would carry the same ids, and the picker needs
                none — its legend names the fieldset it sits in, and the dialog
                falls back to an aria-label. */}
            <ImagePicker
              label={labelOverride ?? fieldName(field)}
              labelHidden
              value={mediaId || null}
              image={pickerImage}
              uploadCsrfToken={uploadCsrfToken}
            />
            <div className="cms-image-part">
              <SubControlLabel htmlFor={idFor("alt")}>Alt text</SubControlLabel>
              <input
                type="text"
                id={idFor("alt")}
                data-image-alt
                aria-label={controlId ? undefined : "Alt text"}
                value={asString(image.alt)}
                maxLength={MAX_ALT_LENGTH}
                aria-describedby={idFor("alt-help")}
              />
              <span className="cms-field-help" id={idFor("alt-help")}>
                Optional. Leave blank to use the upload's own alt text. Up to{" "}
                {MAX_ALT_LENGTH} characters.
              </span>
            </div>
          </div>
          <FieldErrors errors={errors} id={errorId} />
          {field.image?.minWidth && (
            <span className="cms-field-help">
              Needs at least {field.image.minWidth}px wide
            </span>
          )}
          {/* A too-narrow image is a warning, not a refusal (part 10), so the
              server has no field error to put here. The picker reports the
              width of the upload it drew, and the client compares it with this
              fieldset's `data-image-min-width` — two numbers the server already
              rendered, so nothing is built from data. After a save the notice
              above the form carries the same warning. */}
          <p
            className="cms-field-warning"
            role="status"
            data-image-warning
            hidden
          />
        </fieldset>
      );
    }

    case "video": {
      const video = asRecord(value);
      const provider: VideoProvider | null =
        video.provider === "youtube" || video.provider === "vimeo"
          ? video.provider
          : null;
      const videoId = asString(video.id);
      const title = asString(video.title);
      // Uploads are offered only where the site's field asked for them; without
      // that the control is exactly the link and title boxes it always was.
      const uploads = field.upload ? videoLibrary : undefined;
      const uploadedId = video.provider === "upload" ? videoId : "";
      // An uploaded video on a CMS that has since turned uploads off. Its id is
      // posted back, or the next save would drop it from the page.
      const keptId = uploads ? "" : uploadedId;
      // The embed address for a stored value. `videoEmbedUrl` checks the id
      // against its provider's pattern, so a hand-edited row gets no player and
      // no address of its own.
      const storedEmbed = provider
        ? videoEmbedUrl({ provider, id: videoId })
        : "";
      // The editor uses the site's renderer so the two players cannot drift.
      // It refuses an invalid id or a missing/over-long title; a save that was
      // refused posts `{url, title}` back, which likewise produces no player.
      const embedHtml = provider
        ? renderCmsVideo({ provider, id: videoId, title })
        : "";
      // A saved video shows its canonical page in the link box — what the
      // editor would have pasted — while a refused one keeps exactly what they
      // typed so they can correct it.
      const linkValue =
        storedEmbed === ""
          ? asString(video.url)
          : provider === "youtube"
            ? `https://www.youtube.com/watch?v=${videoId}`
            : `https://vimeo.com/${videoId}`;

      // Errors arrive with the whole dotted path (`clip.url`), so each box
      // takes the message that names it; anything else stays on the field as a
      // whole.
      const urlErrors = partErrors(errors, field.name, "url");
      const titleErrors = partErrors(errors, field.name, "title");
      const idErrors = uploads ? partErrors(errors, field.name, "id") : [];
      const groupErrors = (errors ?? []).filter(
        (error) =>
          !urlErrors.includes(error) &&
          !titleErrors.includes(error) &&
          !idErrors.includes(error),
      );
      const urlErrorId = idFor("url-error");
      const titleErrorId = idFor("title-error");

      return (
        <fieldset
          className={`cms-field cms-field-video${
            required ? "" : " cms-field-video-optional"
          }`}
          data-field
          data-field-kind="video"
          data-field-name={field.name}
          id={controlId}
          aria-label={labelOverride}
          aria-invalid={groupErrors.length > 0 ? "true" : undefined}
          aria-describedby={describedBy(
            field.help ? helpId : undefined,
            groupErrors.length > 0 ? errorId : undefined,
          )}
        >
          {labelOverride ? (
            <span className="cms-field-label">{labelOverride}</span>
          ) : (
            <legend className="cms-field-label">
              <GroupLabelText field={field} inGroup={inGroup} />
            </legend>
          )}
          {/* A fieldset's legend is outside its grid, so help directly under
              the heading carries the field's 6px itself; a list row's span
              label is a grid item and must not get it twice. */}
          <FieldHelp
            help={field.help}
            id={helpId}
            className={labelOverride ? undefined : "cms-video-help"}
          />
          <div
            className={`cms-video-parts${
              labelOverride ? " cms-video-parts-after-label" : ""
            }${field.help ? " cms-video-parts-after-help" : ""}`}
          >
            {embedHtml !== "" && (
              <div
                className="cms-video-embed"
                data-video-embed
                dangerouslySetInnerHTML={{ __html: embedHtml }}
              />
            )}
            <div
              className="cms-video-part"
              data-video-link-part={uploads ? "" : undefined}
              hidden={uploads && uploadedId !== "" ? true : undefined}
            >
              <SubControlLabel htmlFor={idFor("url")}>
                Video link
              </SubControlLabel>
              <input
                type="text"
                inputMode="url"
                id={idFor("url")}
                data-video-url
                placeholder="youtube.com/watch?v=..."
                aria-label={controlId ? undefined : "Video link"}
                value={linkValue}
                aria-invalid={urlErrors.length > 0 ? "true" : undefined}
                aria-describedby={describedBy(
                  idFor("url-help"),
                  urlErrors.length > 0 ? urlErrorId : undefined,
                )}
              />
              <FieldErrors errors={urlErrors} id={urlErrorId} />
              <span className="cms-field-help" id={idFor("url-help")}>
                A YouTube or Vimeo link.
              </span>
            </div>
            {keptId !== "" && (
              <p className="cms-field-help">
                <input type="hidden" data-video-kept-id value={keptId} />
                This uses an uploaded video, which stays unless you add a link.
              </p>
            )}
            {uploads && (
              <VideoUpload
                library={uploads}
                value={uploadedId}
                errors={idErrors.map(({ message }) => message)}
                idFor={idFor}
              />
            )}
            <div className="cms-video-part">
              <SubControlLabel htmlFor={idFor("title")}>Title</SubControlLabel>
              {/* Two rows so a long title wraps and stays readable; the saved
                  value is one line, the same as the stored schema's. */}
              <textarea
                id={idFor("title")}
                data-video-title
                rows={2}
                maxLength={MAX_ALT_LENGTH}
                aria-label={controlId ? undefined : "Title"}
                aria-required={required ? "true" : undefined}
                aria-invalid={titleErrors.length > 0 ? "true" : undefined}
                aria-describedby={describedBy(
                  idFor("title-help"),
                  titleErrors.length > 0 ? titleErrorId : undefined,
                )}
              >
                {title}
              </textarea>
              <FieldErrors errors={titleErrors} id={titleErrorId} />
              <span className="cms-field-help" id={idFor("title-help")}>
                Describes the video, as alt text does. Read out by screen
                readers. Up to {MAX_ALT_LENGTH} characters.
              </span>
            </div>
          </div>
          <FieldErrors errors={groupErrors} id={errorId} />
        </fieldset>
      );
    }

    case "link": {
      const link = asRecord(value);
      // Email and Phone have no stored type of their own: both are url-mode
      // links whose scheme is what the editor recognises them by.
      const storedUrl = asString(link.url);
      const lowerUrl = storedUrl.toLowerCase();
      const type: LinkType =
        link.type === "page"
          ? "page"
          : link.type === "file"
            ? "file"
            : lowerUrl.startsWith("mailto:")
              ? "email"
              : lowerUrl.startsWith("tel:")
                ? "phone"
                : "url";

      // Errors arrive with the whole dotted path (`cta.url`), so each control
      // takes the message that names it. Anything else — a whole-link issue, or
      // a field-level one the schema produced — stays on the container.
      const labelErrors = partErrors(errors, field.name, "label");
      const titleErrors = partErrors(errors, field.name, "title");
      // Only the selected type's destination is rendered with an error list, so
      // only its key counts as "known". An error on the other one — a `pageId`
      // failure on a url-rendered link, say — has no visible control of its own
      // and falls through to the container rather than disappearing.
      const activeDestination =
        type === "page" ? "pageId" : type === "file" ? "fileId" : "url";
      const destinationErrors = partErrors(
        errors,
        field.name,
        activeDestination,
      );
      const groupErrors = (errors ?? []).filter(
        (error) =>
          !labelErrors.includes(error) &&
          !titleErrors.includes(error) &&
          !destinationErrors.includes(error),
      );

      const labelErrorId = idFor("label-error");
      const titleErrorId = idFor("title-error");
      const destinationErrorId = idFor("destination-error");
      const titleHelpId = idFor("title-help");
      // Radio `name` groups the five options into one control. A row has no
      // stable id, so the list hands it a `nameScope` that differs per row —
      // share the name and picking a type in one row unchecks it in the next.
      // If neither is there (a control rendered outside `ContentFields`, as a
      // test or a future caller might), a counter still keeps two same-named
      // links from becoming one browser-side group; the page is rendered once,
      // so a process-local counter is enough.
      const radioName = `${
        nameScope ?? controlId ?? `cms-link-${++unscopedLink}`
      }-type`;
      const destinationAria = (kind: LinkType) =>
        type === kind && destinationErrors.length > 0
          ? {
              "aria-invalid": "true" as const,
              "aria-describedby": destinationErrorId,
            }
          : {};
      const chosenPage = (pages ?? []).find(
        (option) => option.id === link.pageId,
      );
      const pageInvalid = type === "page" && destinationErrors.length > 0;
      const chosenFile = (files ?? []).find(
        (option) => option.id === link.fileId,
      );
      const fileMissing =
        type === "file" && asString(link.fileId) !== "" && !chosenFile;
      const fileInvalid = type === "file" && destinationErrors.length > 0;

      return (
        <fieldset
          className={`cms-field cms-field-link${
            required ? "" : " cms-field-link-optional"
          }`}
          data-field
          data-field-kind="link"
          data-field-name={field.name}
          id={controlId}
          aria-label={labelOverride}
        >
          {labelOverride ? (
            <span className="cms-field-label">
              <HeadingText
                text={labelOverride}
                field={field}
                inGroup={inGroup}
              />
            </span>
          ) : (
            <legend className="cms-field-label">
              <GroupLabelText field={field} inGroup={inGroup} />
            </legend>
          )}
          <FieldHelp help={field.help} id={helpId} />

          <div className="cms-link-text">
            <SubControlLabel htmlFor={idFor("label")}>
              Button text
            </SubControlLabel>
            {/* A blank placeholder is what lets the optional-link rule swap
                "Optional" for the heading's asterisk once the box is in use:
                CSS reads `:placeholder-shown` on the group's inputs, and an
                input with no placeholder attribute never matches it. */}
            <input
              type="text"
              id={idFor("label")}
              data-link-label
              placeholder=" "
              aria-label={controlId ? undefined : "Button text"}
              value={asString(link.label)}
              aria-invalid={labelErrors.length > 0 ? "true" : undefined}
              aria-describedby={
                labelErrors.length > 0 ? labelErrorId : undefined
              }
            />
            <FieldErrors errors={labelErrors} id={labelErrorId} />
          </div>

          <div className="cms-link-destination-group">
            <span className="cms-field-sublabel">Goes to</span>
            <div
              className="cms-link-types"
              role="radiogroup"
              aria-label="Link type"
            >
              {LINK_TYPES.map((kind) => (
                <label key={kind} className="cms-link-type">
                  <input
                    type="radio"
                    className="sr-only"
                    name={radioName}
                    value={kind}
                    data-link-type
                    checked={type === kind}
                  />
                  <LinkTypeIcon kind={kind} />
                  <span>{LINK_TYPE_LABELS[kind]}</span>
                </label>
              ))}
            </div>

            <LinkDestination
              kind="url"
              label="URL"
              htmlFor={idFor("url")}
              active={type === "url"}
              errors={destinationErrors}
              errorId={destinationErrorId}
            >
              {/* `type="text"`: the stored value may be a root-relative path
                  or a fragment (`/pricing`, `#faq`), which the browser's
                  `type="url"` validation would refuse before the server saw
                  it. `inputMode` still asks for a URL keyboard. */}
              <input
                type="text"
                inputMode="url"
                id={idFor("url")}
                data-link-url
                placeholder="https://…"
                aria-label={controlId ? undefined : "URL"}
                value={type === "url" ? storedUrl : ""}
                {...destinationAria("url")}
              />
            </LinkDestination>

            <LinkDestination
              kind="page"
              label="Page"
              htmlFor={idFor("page")}
              active={type === "page"}
              errors={destinationErrors}
              errorId={destinationErrorId}
            >
              <div className="cms-pick" data-pick>
                <select
                  id={idFor("page")}
                  data-link-page
                  aria-label={controlId ? undefined : "Page"}
                  {...destinationAria("page")}
                >
                  <option value="" selected={!link.pageId}>
                    Choose a page…
                  </option>
                  {/* The link stores the page id, so a rename changes what this
                    resolves to without touching the saved content. */}
                  {(pages ?? []).map((option) => (
                    <option
                      key={option.id}
                      value={option.id}
                      selected={option.id === link.pageId}
                    >
                      {pageText(option)}
                    </option>
                  ))}
                </select>
                {/* Every page, searchable by title or URL: the same box a ref
                  field has, for a site with more pages than a dropdown can
                  show. The select stays the value. */}
                <SearchPick
                  label="Page"
                  query={chosenPage ? pageText(chosenPage) : ""}
                  options={(pages ?? []).map((option) => ({
                    value: option.id,
                    text: pageText(option),
                    selected: option.id === link.pageId,
                  }))}
                  invalid={pageInvalid}
                  describedBy={pageInvalid ? destinationErrorId : undefined}
                />
              </div>
            </LinkDestination>

            <LinkDestination
              kind="file"
              label="File"
              htmlFor={idFor("file")}
              active={type === "file"}
              errors={destinationErrors}
              errorId={destinationErrorId}
            >
              <div className="cms-pick" data-pick>
                <select
                  id={idFor("file")}
                  data-link-file
                  aria-label={controlId ? undefined : "File"}
                  {...destinationAria("file")}
                >
                  <option value="" selected={!link.fileId}>
                    Choose a file…
                  </option>
                  {/* The link stores the file's id, so a replace changes the
                    URL it resolves to without touching the saved content. A
                    deleted file stays chosen and named, and the site drops
                    the link. */}
                  {fileMissing && (
                    <option value={asString(link.fileId)} selected>
                      A deleted file
                    </option>
                  )}
                  {(files ?? []).map((option) => (
                    <option
                      key={option.id}
                      value={option.id}
                      selected={option.id === link.fileId}
                    >
                      {fileText(option)}
                    </option>
                  ))}
                </select>
                <SearchPick
                  label="File"
                  query={
                    fileMissing
                      ? "A deleted file"
                      : chosenFile
                        ? fileText(chosenFile)
                        : ""
                  }
                  options={(files ?? []).map((option) => ({
                    value: option.id,
                    text: fileText(option),
                    selected: option.id === link.fileId,
                  }))}
                  invalid={fileInvalid}
                  describedBy={fileInvalid ? destinationErrorId : undefined}
                />
              </div>
            </LinkDestination>

            <LinkDestination
              kind="email"
              label="Email"
              htmlFor={idFor("email")}
              active={type === "email"}
              errors={destinationErrors}
              errorId={destinationErrorId}
            >
              <input
                type="email"
                id={idFor("email")}
                data-link-email
                placeholder="name@example.com"
                aria-label={controlId ? undefined : "Email"}
                value={
                  type === "email" ? storedUrl.slice("mailto:".length) : ""
                }
                {...destinationAria("email")}
              />
            </LinkDestination>

            <LinkDestination
              kind="phone"
              label="Phone"
              htmlFor={idFor("phone")}
              active={type === "phone"}
              errors={destinationErrors}
              errorId={destinationErrorId}
            >
              <input
                type="tel"
                id={idFor("phone")}
                data-link-phone
                placeholder="+44 20 7946 0000"
                aria-label={controlId ? undefined : "Phone"}
                value={type === "phone" ? storedUrl.slice("tel:".length) : ""}
                {...destinationAria("phone")}
              />
            </LinkDestination>

            <label className="cms-link-newtab" data-link-newtab-row>
              <input
                type="checkbox"
                id={idFor("newtab")}
                data-link-newtab
                checked={link.newTab === true}
              />
              Open in a new tab
            </label>
          </div>

          <hr className="cms-link-divider" />

          <div className="cms-link-title">
            <SubControlLabel htmlFor={idFor("title")}>
              Hover text
              <span className="cms-field-optional"> Optional</span>
            </SubControlLabel>
            <input
              type="text"
              id={idFor("title")}
              data-link-title
              placeholder=" "
              aria-label={controlId ? undefined : "Hover text"}
              value={asString(link.title)}
              aria-invalid={titleErrors.length > 0 ? "true" : undefined}
              aria-describedby={titleHelpId}
            />
            <span className="cms-field-help" id={titleHelpId}>
              Shown as a tooltip when someone hovers over the link.
            </span>
            <FieldErrors errors={titleErrors} id={titleErrorId} />
          </div>

          <FieldErrors errors={groupErrors} id={errorId} />
        </fieldset>
      );
    }

    case "date": {
      // `date` and `datetime-local` both submit exactly the stored shapes —
      // `YYYY-MM-DD` and `YYYY-MM-DDTHH:mm` — so the value goes in and comes
      // out untouched, with no time zone anywhere (see the plugin's `date.ts`).
      const time = field.time === true;
      return (
        <div
          className="cms-field"
          data-field
          data-field-kind="date"
          data-field-name={field.name}
        >
          <ControlLabel
            field={field}
            controlId={controlId}
            labelOverride={labelOverride}
            inGroup={inGroup}
          />
          <input
            type={time ? "datetime-local" : "date"}
            step={time ? 60 : undefined}
            className="cms-date-input"
            id={controlId}
            data-date-input
            value={asString(value)}
            aria-label={labelOverride}
            aria-required={required ? "true" : undefined}
            aria-invalid={invalid ? "true" : undefined}
            aria-describedby={described}
          />
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={field.help} id={helpId} />
        </div>
      );
    }

    case "number": {
      const range = [
        field.min === undefined ? null : `From ${field.min}`,
        field.max === undefined
          ? null
          : `${field.min === undefined ? "Up to" : "to"} ${field.max}`,
      ]
        .filter(Boolean)
        .join(" ");
      const help = [field.help, range ? `${range}.` : null]
        .filter(Boolean)
        .join(" ");
      return (
        <div
          className="cms-field"
          data-field
          data-field-kind="number"
          data-field-name={field.name}
        >
          <ControlLabel
            field={field}
            controlId={controlId}
            labelOverride={labelOverride}
            inGroup={inGroup}
          />
          <input
            type="number"
            className="cms-number-input"
            inputMode={field.integer ? "numeric" : "decimal"}
            step={field.integer ? 1 : "any"}
            min={field.min}
            max={field.max}
            id={controlId}
            data-number-input
            value={typeof value === "number" ? String(value) : asString(value)}
            aria-label={labelOverride}
            aria-required={required ? "true" : undefined}
            aria-invalid={invalid ? "true" : undefined}
            aria-describedby={describedBy(
              help ? helpId : undefined,
              invalid ? errorId : undefined,
            )}
          />
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={help || undefined} id={helpId} />
        </div>
      );
    }

    case "boolean": {
      // A checkbox is the label: the box and the words are one control, and an
      // unticked box saves `false` rather than leaving the field out.
      return (
        <div
          className="cms-field cms-field-boolean"
          data-field
          data-field-kind="boolean"
          data-field-name={field.name}
        >
          <label className="cms-boolean">
            <input
              type="checkbox"
              id={controlId}
              data-boolean-input
              checked={value === true}
              aria-invalid={invalid ? "true" : undefined}
              aria-describedby={described}
            />
            <span>{labelOverride ?? fieldName(field)}</span>
          </label>
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={field.help} id={helpId} />
        </div>
      );
    }

    case "select": {
      const options = field.options ?? [];
      if (field.many) {
        const chosen = new Set(
          Array.isArray(value)
            ? value.filter((v) => typeof v === "string")
            : [],
        );
        return (
          <fieldset
            className="cms-field cms-field-choices"
            data-field
            data-field-kind="select"
            data-field-name={field.name}
            data-select-many
            id={controlId}
            aria-label={labelOverride}
            aria-invalid={invalid ? "true" : undefined}
            aria-describedby={described}
          >
            {labelOverride ? (
              <span className="cms-field-label">{labelOverride}</span>
            ) : (
              <legend className="cms-field-label">
                <FieldLabelText field={field} inGroup={inGroup} />
              </legend>
            )}
            <div className="cms-choices">
              {options.map((option) => (
                <label key={option.value} className="cms-choice">
                  <input
                    type="checkbox"
                    value={option.value}
                    data-select-option
                    checked={chosen.has(option.value)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
            <FieldErrors errors={errors} id={errorId} />
            <FieldHelp help={field.help} id={helpId} />
          </fieldset>
        );
      }

      const current = asString(value);
      // A stored value the deploy no longer offers stays selected, named as
      // such, so a save doesn't silently swap it for the first choice.
      const unknown =
        current !== "" && !options.some((option) => option.value === current);
      return (
        <div
          className="cms-field"
          data-field
          data-field-kind="select"
          data-field-name={field.name}
        >
          <ControlLabel
            field={field}
            controlId={controlId}
            labelOverride={labelOverride}
            inGroup={inGroup}
          />
          <select
            id={controlId}
            data-select-input
            aria-label={labelOverride}
            aria-required={required ? "true" : undefined}
            aria-invalid={invalid ? "true" : undefined}
            aria-describedby={described}
          >
            <option value="" selected={current === ""}>
              Choose…
            </option>
            {unknown && (
              <option value={current} selected>
                {current} (no longer offered)
              </option>
            )}
            {options.map((option) => (
              <option
                key={option.value}
                value={option.value}
                selected={option.value === current}
              >
                {option.label}
              </option>
            ))}
          </select>
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={field.help} id={helpId} />
        </div>
      );
    }

    case "tag": {
      // Tags are the editors' own, kept on the Tags screen: offered here as
      // checkboxes (many) or a dropdown (one), the select controls' markup so
      // the client reads them the same way. A stored id that is no longer a
      // tag has no box, so the next save drops it; the site already skips it.
      const tags = refOptions?.get(TAG_OPTIONS_KEY) ?? [];
      const none = tags.length === 0 && (
        <p className="cms-field-help">
          No tags yet. <a href="/cms/tags">Add tags</a> first.
        </p>
      );
      if (field.many) {
        const chosen = new Set(
          Array.isArray(value)
            ? value.filter((v) => typeof v === "string")
            : [],
        );
        return (
          <fieldset
            className="cms-field cms-field-choices"
            data-field
            data-field-kind="tag"
            data-field-name={field.name}
            data-select-many
            id={controlId}
            aria-label={labelOverride}
            aria-invalid={invalid ? "true" : undefined}
            aria-describedby={described}
          >
            {labelOverride ? (
              <span className="cms-field-label">{labelOverride}</span>
            ) : (
              <legend className="cms-field-label">
                <FieldLabelText field={field} inGroup={inGroup} />
              </legend>
            )}
            {none || (
              <div className="cms-choices">
                {tags.map((tag) => (
                  <label key={tag.id} className="cms-choice">
                    <input
                      type="checkbox"
                      value={tag.id}
                      data-select-option
                      checked={chosen.has(tag.id)}
                    />
                    <span>{tag.title}</span>
                  </label>
                ))}
              </div>
            )}
            <FieldErrors errors={errors} id={errorId} />
            <FieldHelp help={field.help} id={helpId} />
          </fieldset>
        );
      }

      const current = asString(value);
      return (
        <div
          className="cms-field"
          data-field
          data-field-kind="tag"
          data-field-name={field.name}
        >
          <ControlLabel
            field={field}
            controlId={controlId}
            labelOverride={labelOverride}
            inGroup={inGroup}
          />
          <select
            id={controlId}
            data-select-input
            aria-label={labelOverride}
            aria-required={required ? "true" : undefined}
            aria-invalid={invalid ? "true" : undefined}
            aria-describedby={described}
          >
            <option value="" selected={!tags.some((tag) => tag.id === current)}>
              Choose…
            </option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id} selected={tag.id === current}>
                {tag.title}
              </option>
            ))}
          </select>
          {none}
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={field.help} id={helpId} />
        </div>
      );
    }

    case "ref": {
      if (field.many) {
        // An ordered list of single picks: the list control already adds,
        // removes and reorders rows without a round trip, and its value is the
        // array of ids in row order — exactly what a many ref stores.
        return (
          <FieldControl
            field={{
              ...field,
              kind: "list",
              many: undefined,
              of: {
                name: "item",
                kind: "ref",
                required: true,
                collection: field.collection,
              },
            }}
            value={value}
            idBase={idBase}
            errors={errors}
            labelOverride={labelOverride}
            nameScope={nameScope}
            inGroup={inGroup}
            pages={pages}
            files={files}
            refOptions={refOptions}
            pickerImages={pickerImages}
            videoLibrary={videoLibrary}
            uploadCsrfToken={uploadCsrfToken}
          />
        );
      }

      const records = refOptions?.get(field.collection ?? "") ?? [];
      const current = asString(value);
      const missing =
        current !== "" && !records.some((record) => record.id === current);
      const optionText = (record: (typeof records)[number]) =>
        `${record.title || "Untitled"}${record.published ? "" : " (not published)"}`;
      const chosen = records.find((record) => record.id === current);
      return (
        <div
          className="cms-field"
          data-field
          data-field-kind="ref"
          data-field-name={field.name}
          data-pick
        >
          <ControlLabel
            field={field}
            controlId={controlId}
            labelOverride={labelOverride}
            inGroup={inGroup}
          />
          <select
            id={controlId}
            data-ref-input
            aria-label={labelOverride}
            aria-required={required ? "true" : undefined}
            aria-invalid={invalid ? "true" : undefined}
            aria-describedby={described}
          >
            <option value="" selected={current === ""}>
              Choose…
            </option>
            {/* A record deleted since this was saved: kept selected and named,
                so the editor sees the gap. The site already skips it. */}
            {missing && (
              <option value={current} selected>
                A deleted record
              </option>
            )}
            {records.map((record) => (
              <option
                key={record.id}
                value={record.id}
                selected={record.id === current}
              >
                {optionText(record)}
              </option>
            ))}
          </select>
          <SearchPick
            label={labelOverride ?? fieldName(field)}
            query={
              missing ? "A deleted record" : chosen ? optionText(chosen) : ""
            }
            options={records.map((record) => ({
              value: record.id,
              text: optionText(record),
              selected: record.id === current,
              tags: record.tags,
            }))}
            required={required}
            invalid={invalid}
            describedBy={described}
          />
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={field.help} id={helpId} />
        </div>
      );
    }

    case "group": {
      const children = field.fields ?? [];
      if (children.length === 0) {
        return (
          <div
            className="cms-field"
            data-field
            data-field-kind="group"
            data-field-name={field.name}
          >
            <span className="cms-field-label">{fieldName(field)}</span>
            <span className="cms-field-help">
              This group has no field metadata published; it can't be edited.
            </span>
          </div>
        );
      }

      const record = asRecord(value);

      return (
        <fieldset
          className={`cms-field cms-field-group${
            field.required ? "" : " cms-field-group-optional"
          }`}
          data-field
          data-field-kind="group"
          data-field-name={field.name}
          id={controlId}
          aria-label={labelOverride}
        >
          {labelOverride ? (
            <span className="cms-field-label">
              <HeadingText
                text={labelOverride}
                field={field}
                inGroup={inGroup}
              />
            </span>
          ) : (
            <legend className="cms-field-label">
              <GroupLabelText field={field} inGroup={inGroup} />
            </legend>
          )}
          {/* Scoped, so the client reads these as the group's own fields and
              not a second time as the form's. */}
          <div data-group-fields>
            {children.map((child) => (
              <FieldControl
                key={child.name}
                field={child}
                value={record?.[child.name]}
                // A group in a list row has no id to hang a <label for> on, so
                // its children name themselves with their own label rather
                // than inheriting the row's — "Title", not "Steps".
                idBase={controlId ? `${controlId}-${child.name}` : undefined}
                labelOverride={controlId ? undefined : fieldName(child)}
                inGroup
                nameScope={
                  nameScope
                    ? `${nameScope}-${child.name}`
                    : controlId
                      ? `${controlId}-${child.name}`
                      : undefined
                }
                pages={pages}
                files={files}
                refOptions={refOptions}
                pickerImages={pickerImages}
                videoLibrary={videoLibrary}
                uploadCsrfToken={uploadCsrfToken}
              />
            ))}
          </div>
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={field.help} id={helpId} />
        </fieldset>
      );
    }

    case "list": {
      const items = Array.isArray(value) ? value : [];
      const itemField = field.of;
      if (!itemField) {
        return (
          <div
            className="cms-field"
            data-field
            data-field-kind="list"
            data-field-name={field.name}
          >
            <span className="cms-field-label">{fieldName(field)}</span>
            <span className="cms-field-help">
              This list has no item metadata published; it can't be edited.
            </span>
          </div>
        );
      }

      // "Up to N items" sits in the field's own help line, so there is one help
      // element per control (the id `aria-describedby` points at).
      const help = listHelp(field);
      // An empty list still renders one row, so a required list has somewhere
      // to type before the editor adds a second entry.
      const rows = items.length > 0 ? items : [undefined];
      // A row is cloned, so it has no stable number to name itself with; the
      // list's own label is what makes each row's Add and Remove say which
      // list they belong to.
      const listLabel = fieldName(field);
      // Each row gets a scope of its own. The template's is distinct from every
      // real row's, and the client re-names a clone the moment it is added.
      const scopeBase = nameScope ?? controlId ?? field.name;
      const atMax = field.max !== undefined && items.length >= field.max;

      return (
        <fieldset
          className="cms-field"
          data-field
          data-field-kind="list"
          data-field-name={field.name}
          data-list
          data-max={field.max}
          data-min={field.min}
          id={controlId}
          aria-label={labelOverride}
        >
          {labelOverride ? (
            <span className="cms-field-label">{labelOverride}</span>
          ) : (
            <legend className="cms-field-label">
              <FieldLabelText field={field} inGroup={inGroup} />
            </legend>
          )}
          <div data-list-items>
            {rows.map((item, index) => (
              <ListItemControl
                key={index}
                field={itemField}
                value={item}
                listLabel={listLabel}
                nameScope={`${scopeBase}-${itemField.name}-${index}`}
                placeholder={items.length === 0}
                pages={pages}
                files={files}
                refOptions={refOptions}
                pickerImages={pickerImages}
                videoLibrary={videoLibrary}
                uploadCsrfToken={uploadCsrfToken}
              />
            ))}
          </div>
          {/* Cloned by the editor when an item is added. Never in the form's
              query scope, so it is not serialised with the real rows. */}
          <template data-list-template>
            <ListItemControl
              field={itemField}
              value={undefined}
              listLabel={listLabel}
              nameScope={`${scopeBase}-${itemField.name}-template`}
              pages={pages}
              files={files}
              refOptions={refOptions}
              pickerImages={pickerImages}
              videoLibrary={videoLibrary}
              uploadCsrfToken={uploadCsrfToken}
            />
          </template>
          <button
            type="button"
            className="cms-list-add"
            data-list-add
            aria-disabled={atMax ? "true" : undefined}
            aria-describedby={help ? helpId : undefined}
            aria-label={`Add item to ${listLabel}`}
          >
            Add item
          </button>
          {/* A many ref is a list of single picks, so "every record" is one
              click: the client fills empty rows, then adds rows, skipping
              records already picked and stopping at the maximum. */}
          {itemField.kind === "ref" && (
            <button
              type="button"
              className="cms-list-add"
              data-list-add-all
              aria-disabled={atMax ? "true" : undefined}
              aria-label={`Add every record to ${listLabel}`}
            >
              Add all
            </button>
          )}
          <FieldErrors errors={errors} id={errorId} />
          <FieldHelp help={help} id={helpId} />
        </fieldset>
      );
    }
  }
};
