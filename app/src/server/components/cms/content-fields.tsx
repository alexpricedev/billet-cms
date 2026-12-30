import type { FieldMetadata } from "@alexpricedev/billet-cms/contract";
import {
  FieldControl,
  type FieldError,
} from "../../components/cms/field-control";
import type { PickerImage } from "../../components/cms/image-picker";
import type { VideoLibrary } from "../../components/cms/video-upload";
import type { PageOption } from "../../services/content/pages";
import type { RecordOptions } from "../../services/content/record-options";
import type { FileOption } from "../../services/files";

export interface ContentFieldsProps {
  fields: FieldMetadata[];
  content: Record<string, unknown>;
  /** Validation messages for a top-level field, keyed by its name. */
  errorsByField?: Map<string, FieldError[]>;
  /** The CMS pages a `link` field's picker offers. */
  pages?: PageOption[];
  /** The files a `link` field and a rich text link may point at. */
  files?: FileOption[];
  /** The records a `ref` field's picker offers, keyed by collection. */
  refOptions?: RecordOptions;
  /**
   * The uploads an `image` field currently references, keyed by media id. One
   * map serves every field (and every list row) on the form.
   */
  pickerImages?: Map<string, PickerImage>;
  /** Set only when a field here takes uploaded videos. */
  videoLibrary?: VideoLibrary;
  /** The CSRF token bound to `POST /cms/media`, for the pickers' drop zones. */
  uploadCsrfToken: string;
  /**
   * Id prefix for the controls. A page renders one block per `ContentFields`,
   * and two blocks can declare the same field name, so the block's own prefix
   * keeps the ids unique (and the labels pointing at the right control).
   */
  idPrefix?: string;
}

/**
 * The generated controls for one block's fields, keyed by the stored content.
 *
 * A block with no fields is one the site draws by itself (a calculator, a
 * directory search): it still moves and comes out like any other, so it gets
 * a line saying there's nothing to fill in rather than an empty box.
 */
export const ContentFields = ({
  fields,
  content,
  errorsByField,
  pages,
  files,
  refOptions,
  pickerImages,
  videoLibrary,
  uploadCsrfToken,
  idPrefix = "cms-field",
}: ContentFieldsProps) => (
  <div className="cms-fields" data-cms-fields>
    {fields.length === 0 && (
      <p className="cms-fields-empty">
        The site draws this section. There's nothing to fill in here.
      </p>
    )}
    {fields.map((field) => (
      <FieldControl
        key={field.name}
        field={field}
        value={content[field.name]}
        idBase={`${idPrefix}-${field.name}`}
        errors={errorsByField?.get(field.name)}
        pages={pages}
        files={files}
        refOptions={refOptions}
        pickerImages={pickerImages}
        videoLibrary={videoLibrary}
        uploadCsrfToken={uploadCsrfToken}
      />
    ))}
  </div>
);
