/**
 * The Billet field vocabulary.
 *
 * A site defines its blocks with these constructors on top of Zod 4; publishing
 * flattens the result to JSON Schema plus the metadata tree in `../contract`.
 * The constructors own two things at once, which is why they are the only way
 * to declare a field: the Zod schema that validates stored content, and the
 * metadata the CMS turns into a form control.
 */
import { z } from "zod";
import {
  type FieldKind,
  type FieldMetadata,
  type ImageGuidance,
  MAX_ALT_LENGTH,
  type SelectOption,
} from "../contract";
import {
  DATE_MESSAGE,
  DATE_PATTERN,
  DATE_TIME_MESSAGE,
  DATE_TIME_PATTERN,
} from "./date";
import { assertName } from "./name";
import { assertMinMax, assertNonNegativeInteger } from "./options";
import { type RichTextDocument, richTextSchema } from "./rich-text";
import { URL_PATTERN, URL_PATTERN_MESSAGE } from "./url";
import {
  type AnyVideoValue,
  VIMEO_ID_PATTERN,
  type VideoValue,
  YOUTUBE_ID_PATTERN,
} from "./video";

export interface FieldOptions {
  label?: string;
  /**
   * A line for the editor under the field: what it changes on the live site,
   * or what leaving it empty does. Leave it out when the label says enough.
   * Never describe code or layout; one sentence, two at most. The rules and
   * examples: runbooks/INSTALLING-IN-A-SITE.md, "Writing help text".
   */
  help?: string;
  /** Required by default; `false` makes the field optional in stored content. */
  required?: boolean;
}

/**
 * The options of a call that passes none.
 *
 * Deliberately not `FieldOptions`: that carries `required?: boolean`, which
 * `FieldValue` has to read as "might be false" and so widens to
 * `T | undefined`. An empty object type carries no `required` key, so an
 * optionless `text()` stays required while a variable typed `FieldOptions`
 * widens. `Record<never, never>` is the empty object type without the banned
 * `{}`.
 */
type DefaultOptions = Record<never, never>;

/**
 * The value a field produces, given its options.
 *
 * A field is required unless `required: false` says otherwise, so the common
 * declaration is `Field<T>` and only an explicit `required: false` widens it to
 * `T | undefined`. This is what a block's render function sees: a required
 * field is present, and the site is no longer asked to handle `undefined` for
 * one it declared as required.
 *
 * The check is sound for a non-literal flag, which is why it does not simply
 * test `O extends { required: false }`. When `required` is a `boolean` in
 * option type — a variable of type `FieldOptions`, not an inline literal — the
 * compiler cannot know which way it went, so the value could be absent and the
 * only honest answer is `T | undefined`. Only an options type that does not
 * carry a `required` key at all (the default an optionless call uses, or one
 * that sets other options) is treated as present.
 */
export type FieldValue<T, O extends FieldOptions> = O extends {
  required: true;
}
  ? T
  : "required" extends keyof O
    ? T | undefined
    : T;

/**
 * One declared field.
 *
 * `T` is only for inference at the call site — `block()` reads it to type the
 * render function's content. Nothing at runtime depends on it.
 */
export interface Field<T = unknown> {
  readonly kind: FieldKind;
  /** Whether the field must be present in stored content. */
  readonly required: boolean;
  readonly schema: z.ZodType<T>;
  /**
   * The schema to validate a *read* against, when it differs from `schema`.
   *
   * Only composite fields set it, and only to be less strict. `schema` is what
   * publishing turns into the stored JSON Schema, so a `group` makes it strict
   * — `additionalProperties: false` is the contract the CMS saves against. A
   * read has to go the other way: Q4 says a field a deploy has dropped stays in
   * the stored content, and inside a group that stale key would otherwise fail
   * the whole block and fall the site back to its defaults with nothing to show
   * for it. `blockContentReadSchema` picks this up where it exists.
   */
  readonly readSchema?: z.ZodType<T>;
  /** Build the metadata the CMS renders, given the field's name. */
  metadata(name: string): FieldMetadata;
}

/** The schema a read should use: a composite field's loose variant, or its own. */
export const readSchemaOf = (field: Field): z.ZodType =>
  field.readSchema ?? field.schema;

export interface TextOptions extends FieldOptions {
  /** The most characters the editor may type. */
  max?: number;
}

export interface ImageOptions extends FieldOptions {
  /** The smallest source width the CMS accepts, in pixels. */
  minWidth?: number;
  /** The preferred aspect ratio, e.g. `"16:9"`. */
  aspect?: string;
}

export interface VideoOptions extends FieldOptions {
  /**
   * Let editors upload a video as well as paste a link. Off by default.
   *
   * Turn it on only once the site can play one: the field's value may then be
   * `{ provider: "upload", id, title }`, which has no player address of its own.
   * Resolve the id with `resolveCmsVideos`, and add the media origin to the
   * site's `media-src`.
   */
  upload?: boolean;
}

/**
 * What a `video()` field holds, given its options: the two services alone
 * unless `upload` might be on.
 */
export type VideoFieldValue<O> = "upload" extends keyof O
  ? O["upload"] extends false | undefined
    ? VideoValue
    : AnyVideoValue
  : VideoValue;

export interface ListOptions extends FieldOptions {
  /** The fewest entries allowed. */
  min?: number;
  /** The most entries allowed. */
  max?: number;
}

/**
 * The options a link accepts: the shared field options and nothing more.
 *
 * A link always carries its own visible text in the value's `label`; a site
 * that models the button's words as a separate field drops that field instead.
 * Kept as a named alias because it is part of the published vocabulary.
 */
export type LinkOptions = FieldOptions;

/** A reference to a `cms_media` row, with an optional per-use alt override. */
export interface ImageValue {
  mediaId: string;
  alt?: string;
}

/**
 * A link to a CMS page (by id, so it survives URL changes), a file in the CMS's
 * files library (by id, so it survives a replace), or a free URL.
 *
 * `label` is the link's visible text; `title` is the hover text a browser shows
 * as a tooltip. Both are optional, and a link written before `title` existed
 * still validates.
 */
export type LinkValue =
  | {
      type: "page";
      pageId: string;
      label?: string;
      title?: string;
      newTab?: boolean;
    }
  | {
      type: "file";
      fileId: string;
      label?: string;
      title?: string;
      newTab?: boolean;
    }
  | {
      type: "url";
      url: string;
      label?: string;
      title?: string;
      newTab?: boolean;
    };

/** The shape an image field's `aspect` guidance must take, e.g. `"16:9"`. */
export const ASPECT_PATTERN = /^\d+:\d+$/;

const baseMetadata = (
  name: string,
  kind: FieldKind,
  options: FieldOptions,
): FieldMetadata => {
  const metadata: FieldMetadata = {
    name,
    kind,
    required: options.required !== false,
  };
  if (options.label !== undefined) metadata.label = options.label;
  if (options.help !== undefined) metadata.help = options.help;
  return metadata;
};

/**
 * Apply `required: false` to a field's schema.
 *
 * The cast is one-directional and safe: a schema that accepts `T` accepts a
 * `T`, so widening the declared output to `T | undefined` only records what the
 * optional wrapper already does. A required field keeps the plain schema, so
 * `FieldValue` narrowing to `T` matches what is actually validated.
 */
const optional = <T, O extends FieldOptions>(
  schema: z.ZodType<T>,
  options: O,
): z.ZodType<FieldValue<T, O>> =>
  (options.required === false ? schema.optional() : schema) as z.ZodType<
    FieldValue<T, O>
  >;

/** A short, single-line string. */
export const text = <O extends TextOptions = DefaultOptions>(
  options: O = {} as O,
): Field<FieldValue<string, O>> => {
  if (options.max !== undefined)
    assertNonNegativeInteger(options.max, "text max");

  const schema =
    options.max === undefined ? z.string() : z.string().max(options.max);

  return {
    kind: "text",
    required: options.required !== false,
    schema: optional(schema, options),
    metadata: (name) => {
      const metadata = baseMetadata(name, "text", options);
      if (options.max !== undefined) metadata.max = options.max;
      return metadata;
    },
  };
};

/** A rich text document, in the restricted structured-JSON format (Q1). */
export const richText = <O extends FieldOptions = DefaultOptions>(
  options: O = {} as O,
): Field<FieldValue<RichTextDocument, O>> => ({
  kind: "richText",
  required: options.required !== false,
  schema: optional(richTextSchema, options),
  metadata: (name) => baseMetadata(name, "richText", options),
});

const imageValue = z.strictObject({
  mediaId: z.uuid(),
  // The per-use override is capped like the upload's own alt: it becomes the
  // rendered `alt` attribute everywhere the image is used, so an unbounded
  // value is unbounded output on every page that reuses the picture. The limit
  // is shared from the contract, so the site's schema and the CMS's stored
  // contract can't drift.
  alt: z.string().max(MAX_ALT_LENGTH).optional(),
});

/** A reference to an image in the media library. */
export const image = <O extends ImageOptions = DefaultOptions>(
  options: O = {} as O,
): Field<FieldValue<ImageValue, O>> => {
  if (options.minWidth !== undefined) {
    assertNonNegativeInteger(options.minWidth, "image minWidth");
  }
  if (options.aspect !== undefined && !ASPECT_PATTERN.test(options.aspect)) {
    throw new Error(
      `image aspect must look like "16:9", got "${options.aspect}"`,
    );
  }

  const guidance: ImageGuidance = {};
  if (options.minWidth !== undefined) guidance.minWidth = options.minWidth;
  if (options.aspect !== undefined) guidance.aspect = options.aspect;
  const hasGuidance =
    options.minWidth !== undefined || options.aspect !== undefined;

  return {
    kind: "image",
    required: options.required !== false,
    schema: optional(imageValue, options),
    metadata: (name) => {
      const metadata = baseMetadata(name, "image", options);
      if (hasGuidance) metadata.image = guidance;
      return metadata;
    },
  };
};

/**
 * One video's stored shape, per provider.
 *
 * The id pattern is the provider's own, not a plain string: the site builds the
 * iframe's `src` from `{ provider, id }`, so a hand-written value — an import,
 * an MCP caller, an old row — must not be able to smuggle a path or a second
 * host into that address. `title` becomes the iframe's `title`, required the
 * way an image's alt text is and capped by the same contract limit.
 */
const youTubeVideo = z.strictObject({
  provider: z.literal("youtube"),
  id: z.string().regex(YOUTUBE_ID_PATTERN),
  title: z.string().min(1).max(MAX_ALT_LENGTH),
});

const vimeoVideo = z.strictObject({
  provider: z.literal("vimeo"),
  id: z.string().regex(VIMEO_ID_PATTERN),
  title: z.string().min(1).max(MAX_ALT_LENGTH),
});

/** An uploaded video names its `cms_videos` row, so its id is a UUID. */
const uploadedVideo = z.strictObject({
  provider: z.literal("upload"),
  id: z.uuid(),
  title: z.string().min(1).max(MAX_ALT_LENGTH),
});

const videoValue = z.discriminatedUnion("provider", [youTubeVideo, vimeoVideo]);

const videoOrUploadValue = z.discriminatedUnion("provider", [
  youTubeVideo,
  vimeoVideo,
  uploadedVideo,
]);

/**
 * A video hosted on YouTube or Vimeo or, with `upload: true`, uploaded to the
 * CMS.
 *
 * The value keeps the service and the video id, never the address an editor
 * pasted: the site asks `videoEmbedUrl` for the player's address, so the
 * privacy-friendly host is decided once rather than by every site. `title` is
 * the iframe's accessible name and is required, like an image's alt text.
 *
 * Uploads are off unless a field asks for them, and a field that doesn't ask
 * publishes exactly what it did before they existed. See `VideoOptions.upload`.
 */
export const video = <O extends VideoOptions = DefaultOptions>(
  options: O = {} as O,
): Field<FieldValue<VideoFieldValue<O>, O>> => ({
  kind: "video",
  required: options.required !== false,
  schema: optional(
    (options.upload === true
      ? videoOrUploadValue
      : videoValue) as unknown as z.ZodType<VideoFieldValue<O>>,
    options,
  ),
  metadata: (name) => {
    const metadata = baseMetadata(name, "video", options);
    if (options.upload === true) metadata.upload = true;
    return metadata;
  },
});

const pageLink = z.strictObject({
  type: z.literal("page"),
  pageId: z.uuid(),
  label: z.string().optional(),
  title: z.string().optional(),
  newTab: z.boolean().optional(),
});

const fileLink = z.strictObject({
  type: z.literal("file"),
  fileId: z.uuid(),
  label: z.string().optional(),
  title: z.string().optional(),
  newTab: z.boolean().optional(),
});

const urlLink = z.strictObject({
  type: z.literal("url"),
  url: z.string().regex(URL_PATTERN, URL_PATTERN_MESSAGE),
  label: z.string().optional(),
  title: z.string().optional(),
  newTab: z.boolean().optional(),
});

const linkValue = z.discriminatedUnion("type", [pageLink, fileLink, urlLink]);

/** A link to a CMS page, a CMS file or a free URL. */
export const link = <O extends LinkOptions = DefaultOptions>(
  options: O = {} as O,
): Field<FieldValue<LinkValue, O>> => ({
  kind: "link",
  required: options.required !== false,
  schema: optional(linkValue, options),
  metadata: (name) => baseMetadata(name, "link", options),
});

export interface DateOptions extends FieldOptions {
  /**
   * Store a wall-clock time as well as the day: `"2026-03-12T18:30"` rather
   * than `"2026-03-12"`. No time zone is stored either way (see `./date`).
   */
  time?: boolean;
}

/** The value a date field stores: `YYYY-MM-DD`, or `YYYY-MM-DDTHH:mm` with `time`. */
export type DateValue = string;

/**
 * A calendar day, optionally with a time.
 *
 * Stored as fixed-width text so values sort and compare as dates — the
 * property `listRecords` relies on for "the next event" and "posts this year".
 */
export const date = <O extends DateOptions = DefaultOptions>(
  options: O = {} as O,
): Field<FieldValue<DateValue, O>> => {
  const time = options.time === true;
  const schema = time
    ? z.string().regex(DATE_TIME_PATTERN, DATE_TIME_MESSAGE)
    : z.string().regex(DATE_PATTERN, DATE_MESSAGE);
  return {
    kind: "date",
    required: options.required !== false,
    schema: optional(schema, options),
    metadata: (name) => {
      const metadata = baseMetadata(name, "date", options);
      if (time) metadata.time = true;
      return metadata;
    },
  };
};

export interface NumberOptions extends FieldOptions {
  /** The smallest value allowed. */
  min?: number;
  /** The largest value allowed. */
  max?: number;
  /** Only whole numbers. */
  integer?: boolean;
}

const assertFinite = (value: number, label: string): void => {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number, got ${value}`);
  }
};

/** A number, optionally whole and bounded. */
export const number = <O extends NumberOptions = DefaultOptions>(
  options: O = {} as O,
): Field<FieldValue<number, O>> => {
  if (options.min !== undefined) assertFinite(options.min, "number min");
  if (options.max !== undefined) assertFinite(options.max, "number max");
  assertMinMax(options.min, options.max, "number");

  let schema = options.integer === true ? z.int() : z.number();
  if (options.min !== undefined) schema = schema.min(options.min);
  if (options.max !== undefined) schema = schema.max(options.max);

  return {
    kind: "number",
    required: options.required !== false,
    schema: optional(schema, options),
    metadata: (name) => {
      const metadata = baseMetadata(name, "number", options);
      if (options.min !== undefined) metadata.min = options.min;
      if (options.max !== undefined) metadata.max = options.max;
      if (options.integer === true) metadata.integer = true;
      return metadata;
    },
  };
};

/**
 * A yes/no switch.
 *
 * Required by default like every field, which for a checkbox means the stored
 * value is always `true` or `false`: the editor's unticked box saves `false`.
 */
export const boolean = <O extends FieldOptions = DefaultOptions>(
  options: O = {} as O,
): Field<FieldValue<boolean, O>> => ({
  kind: "boolean",
  required: options.required !== false,
  schema: optional(z.boolean(), options),
  metadata: (name) => baseMetadata(name, "boolean", options),
});

/** A select choice as declared: a bare value, or a value with its own label. */
export type SelectChoice<V extends string = string> =
  V | { readonly value: V; readonly label: string };

export interface SelectOptions<V extends string = string> extends FieldOptions {
  /** The fixed set of choices, in the order the editor sees them. */
  options: readonly SelectChoice<V>[];
  /** Store an array of chosen values instead of one. */
  many?: boolean;
  /** With `many`: the fewest choices allowed. */
  min?: number;
  /** With `many`: the most choices allowed. */
  max?: number;
}

/** The stored value of one declared choice. */
export type ChoiceValue<C> = C extends string
  ? C
  : C extends { readonly value: infer V extends string }
    ? V
    : never;

/** A select's stored value: one choice, or an array of them with `many`. */
export type SelectValue<V extends string, O> = O extends { many: true }
  ? V[]
  : V;

/** The shape a select value must take: a short slug the site can branch on. */
export const SELECT_VALUE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;

/** Turn `value` into "Words like this", for a bare choice's label. */
const humanise = (value: string): string => {
  const words = value.replace(/[-_.]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * One of a fixed set of choices, or several with `many`.
 *
 * ```ts
 * directory: select({ options: ["ecologists", "planners"] }),
 * regions: select({ options: REGIONS, many: true, min: 1 }),
 * ```
 *
 * A choice is stored by its value, so renaming a label is free and renaming a
 * value is a content migration. Values are slugs (`SELECT_VALUE_PATTERN`).
 */
export const select = <const O extends SelectOptions>(
  options: O,
): Field<FieldValue<SelectValue<ChoiceValue<O["options"][number]>, O>, O>> => {
  type V = ChoiceValue<O["options"][number]>;
  const choices: SelectOption[] = (options?.options ?? []).map((choice) =>
    typeof choice === "string"
      ? { value: choice, label: humanise(choice) }
      : { value: choice.value, label: choice.label },
  );
  if (choices.length === 0) {
    throw new Error("select() needs at least one option");
  }
  const seen = new Set<string>();
  for (const { value, label } of choices) {
    if (typeof value !== "string" || !SELECT_VALUE_PATTERN.test(value)) {
      throw new Error(
        `select() option values must match ${SELECT_VALUE_PATTERN}, got ${JSON.stringify(value)}`,
      );
    }
    if (typeof label !== "string" || label.trim() === "") {
      throw new Error(`select() option "${value}" must have a non-empty label`);
    }
    if (seen.has(value)) {
      throw new Error(`select() option "${value}" is declared twice`);
    }
    seen.add(value);
  }
  const many = options.many === true;
  if (!many && (options.min !== undefined || options.max !== undefined)) {
    throw new Error("select() min and max only apply with many: true");
  }
  if (options.min !== undefined)
    assertNonNegativeInteger(options.min, "select min");
  if (options.max !== undefined)
    assertNonNegativeInteger(options.max, "select max");
  assertMinMax(options.min, options.max, "select");

  const values = choices.map(({ value }) => value) as [V, ...V[]];
  const one = z.enum(values);
  let schema: z.ZodType = one;
  if (many) {
    let array = z.array(one);
    if (options.min !== undefined) array = array.min(options.min);
    if (options.max !== undefined) array = array.max(options.max);
    schema = array;
  }

  return {
    kind: "select",
    required: options.required !== false,
    schema: optional<SelectValue<V, O>, O>(
      schema as z.ZodType<SelectValue<V, O>>,
      options,
    ),
    metadata: (name) => {
      const metadata = baseMetadata(name, "select", options);
      metadata.options = choices.map((choice) => ({ ...choice }));
      if (many) metadata.many = true;
      if (options.min !== undefined) metadata.min = options.min;
      if (options.max !== undefined) metadata.max = options.max;
      return metadata;
    },
  };
};

export interface RefOptions extends FieldOptions {
  /** Store an ordered array of record ids instead of one. */
  many?: boolean;
  /** With `many`: the fewest records allowed. */
  min?: number;
  /** With `many`: the most records allowed. */
  max?: number;
}

/** A ref's stored value: one record id, or an ordered array of them with `many`. */
export type RefValue<O> = O extends { many: true } ? string[] : string;

/**
 * A reference to records in a collection, by id.
 *
 * ```ts
 * questions: ref("faqs", { many: true, max: 8 }),
 * author: ref("people"),
 * ```
 *
 * The stored value is the record id (or ids, in the order the editor set), so
 * a record can be edited without touching anything that points at it. The
 * site resolves ids with `getRecords`, which returns only published records:
 * a record that was deleted or unpublished drops out of the list rather than
 * breaking the page. The publish step refuses a ref to a collection the site
 * does not declare.
 */
export const ref = <O extends RefOptions = DefaultOptions>(
  collection: string,
  options: O = {} as O,
): Field<FieldValue<RefValue<O>, O>> => {
  assertName(collection, "ref collection");
  const many = options.many === true;
  if (!many && (options.min !== undefined || options.max !== undefined)) {
    throw new Error("ref() min and max only apply with many: true");
  }
  if (options.min !== undefined)
    assertNonNegativeInteger(options.min, "ref min");
  if (options.max !== undefined)
    assertNonNegativeInteger(options.max, "ref max");
  assertMinMax(options.min, options.max, "ref");

  const id = z.uuid();
  let schema: z.ZodType = id;
  if (many) {
    let array = z.array(id);
    if (options.min !== undefined) array = array.min(options.min);
    if (options.max !== undefined) array = array.max(options.max);
    schema = array;
  }

  return {
    kind: "ref",
    required: options.required !== false,
    schema: optional(schema as z.ZodType<RefValue<O>>, options),
    metadata: (name) => {
      const metadata = baseMetadata(name, "ref", options);
      metadata.collection = collection;
      if (many) metadata.many = true;
      if (options.min !== undefined) metadata.min = options.min;
      if (options.max !== undefined) metadata.max = options.max;
      return metadata;
    },
  };
};

export interface TagOptions extends FieldOptions {
  /** Store an array of tag ids instead of one. */
  many?: boolean;
  /** With `many`: the fewest tags allowed. */
  min?: number;
  /** With `many`: the most tags allowed. */
  max?: number;
}

/** A tag field's stored value: one tag id, or an array of them with `many`. */
export type TagValue<O> = O extends { many: true } ? string[] : string;

/**
 * One of the CMS's tags, or several with `many`.
 *
 * ```ts
 * tags: tag({ many: true, required: false }),  // on a collection's records
 * topic: tag(),                                 // on a block: "show every FAQ tagged…"
 * ```
 *
 * Tags are one set the editors keep on the CMS's Tags screen, shared by every
 * collection, block and slot, so unlike `select()` a new one needs no deploy.
 * The stored value is the tag's id, so renaming a tag's label or slug touches
 * no content. The site filters by a tag's slug or its id:
 * `listRecords(sql, "faqs", { where: { tags: "planning" } })`. A tag deleted
 * since a record was saved simply stops matching.
 */
export const tag = <O extends TagOptions = DefaultOptions>(
  options: O = {} as O,
): Field<FieldValue<TagValue<O>, O>> => {
  const many = options.many === true;
  if (!many && (options.min !== undefined || options.max !== undefined)) {
    throw new Error("tag() min and max only apply with many: true");
  }
  if (options.min !== undefined)
    assertNonNegativeInteger(options.min, "tag min");
  if (options.max !== undefined)
    assertNonNegativeInteger(options.max, "tag max");
  assertMinMax(options.min, options.max, "tag");

  const id = z.uuid();
  let schema: z.ZodType = id;
  if (many) {
    let array = z.array(id);
    if (options.min !== undefined) array = array.min(options.min);
    if (options.max !== undefined) array = array.max(options.max);
    schema = array;
  }

  return {
    kind: "tag",
    required: options.required !== false,
    schema: optional(schema as z.ZodType<TagValue<O>>, options),
    metadata: (name) => {
      const metadata = baseMetadata(name, "tag", options);
      if (many) metadata.many = true;
      if (options.min !== undefined) metadata.min = options.min;
      if (options.max !== undefined) metadata.max = options.max;
      return metadata;
    },
  };
};

/**
 * How deeply `list()` fields may nest.
 *
 * The editor builds one control per nested list by recursing the metadata tree,
 * and the client walks the same tree back into the document, so an
 * arbitrarily deep tree is a stack-depth problem at both ends. Eight is far past
 * anything a real block declares (a list of lists of lists already is), so the
 * bound only ever fires on a mistake.
 */
export const MAX_LIST_DEPTH = 8;

/**
 * The nesting depth of each field, so `list()` and `group()` can bound the tree.
 *
 * A field object is the only handle a composite has on the fields it wraps, and
 * the depth is not part of the public shape, so it is tracked here by identity
 * rather than added to `Field`. One map for both: the editor recurses the
 * metadata tree without caring which kind nested it, so what has to be bounded
 * is the combined depth, not each kind's own.
 */
const fieldDepths = new WeakMap<Field, number>();

/** The deepest field inside `fields`, or 0 when none of them nest. */
const deepestOf = (fields: Field[]): number =>
  fields.reduce((deepest, field) => {
    const depth = fieldDepths.get(field) ?? 0;
    return Math.max(depth, deepest);
  }, 0);

/** A repeatable list of another field. */
export const list = <T, O extends ListOptions = DefaultOptions>(
  of: Field<T>,
  options: O = {} as O,
): Field<FieldValue<T[], O>> => {
  const depth = (fieldDepths.get(of) ?? 0) + 1;
  if (depth > MAX_LIST_DEPTH) {
    throw new Error(
      `list() fields may nest at most ${MAX_LIST_DEPTH} deep; this one is ${depth}. Flatten the field or split it into its own block.`,
    );
  }
  if (!of.required) {
    // A list item is never absent: `required: false` would make every entry
    // `T | undefined`, so an empty slot in a list has to be the site's problem
    // to represent, not a hole the CMS writes.
    throw new Error(
      "list() items must be required; declare the item field without `required: false`",
    );
  }
  if (options.min !== undefined)
    assertNonNegativeInteger(options.min, "list min");
  if (options.max !== undefined)
    assertNonNegativeInteger(options.max, "list max");
  assertMinMax(options.min, options.max, "list");

  /** `z.array(item)` with the declared bounds, keeping the element's type. */
  const bounded = (item: z.ZodType<T>) => {
    let schema = z.array(item);
    if (options.min !== undefined) schema = schema.min(options.min);
    if (options.max !== undefined) schema = schema.max(options.max);
    return schema;
  };

  // The item's *read* schema, where it has one, so a group inside a list keeps
  // tolerating a child field a deploy dropped. Only built when it differs, so a
  // list of leaves carries no second schema.
  const itemReadSchema = of.readSchema;

  const field: Field<FieldValue<T[], O>> = {
    kind: "list",
    required: options.required !== false,
    schema: optional(bounded(of.schema), options),
    ...(itemReadSchema
      ? { readSchema: optional(bounded(itemReadSchema), options) }
      : {}),
    metadata: (name) => {
      const metadata = baseMetadata(name, "list", options);
      if (options.min !== undefined) metadata.min = options.min;
      if (options.max !== undefined) metadata.max = options.max;
      metadata.of = of.metadata("item");
      return metadata;
    },
  };

  fieldDepths.set(field, depth);
  return field;
};

/** The fields a `group()` holds, keyed by name. */
export type GroupFields = Record<string, Field>;

/** The object a group produces: one key per declared field. */
export type GroupValue<F extends GroupFields> = {
  [K in keyof F]: z.infer<F[K]["schema"]>;
};

/**
 * A nested object of other fields.
 *
 * `list()` repeats a single field, so a repeated pair — a card with a heading
 * and a body, a step with a title and a description — could not be expressed:
 * two parallel lists leave nothing tying `titles[2]` to `bodies[2]`, and the
 * editor's form shows them as two unrelated controls. A `list(group({...}))` is
 * the shape those pages actually have.
 *
 * ```ts
 * steps: list(group({ title: text({ max: 60 }), body: text({ max: 200 }) }), {
 *   min: 1,
 *   max: 4,
 * });
 * ```
 *
 * A group is a field like any other, so it nests inside a group, and the
 * combined depth is bounded by `MAX_LIST_DEPTH`.
 */
export const group = <
  F extends GroupFields,
  O extends FieldOptions = DefaultOptions,
>(
  fields: F,
  options: O = {} as O,
): Field<FieldValue<GroupValue<F>, O>> => {
  const entries = Object.entries(fields);
  if (entries.length === 0) {
    // An empty group publishes a control with nothing in it and stores an empty
    // object forever. Caught here, where the declaration is, rather than as a
    // blank fieldset someone has to explain later.
    throw new Error(
      "group() needs at least one field; declare its fields or drop the group",
    );
  }

  for (const [name] of entries) {
    assertName(name, "field", { context: "in a group" });
  }

  const depth = deepestOf(entries.map(([, field]) => field)) + 1;
  if (depth > MAX_LIST_DEPTH) {
    throw new Error(
      `group() fields may nest at most ${MAX_LIST_DEPTH} deep; this one is ${depth}. Flatten the field or split it into its own block.`,
    );
  }

  const shape = Object.fromEntries(
    entries.map(([name, field]) => [name, field.schema]),
  );
  // Strict on the way in, like a block's own content: publishing turns this
  // into the stored JSON Schema, and `additionalProperties: false` is what
  // stops the CMS saving a key no control produced.
  const schema = z.strictObject(shape) as unknown as z.ZodType<GroupValue<F>>;

  // Loose on the way out, unlike it. A block gets its read variant from
  // `blockContentReadSchema`; a group is one field, so it has to carry its own
  // or Q4 stops holding below the top level — drop a field from a group and
  // every stored row keeps the stale key, fails this schema, and takes the
  // whole block down to the site's fallback with nothing logged about which
  // field did it.
  const readShape = Object.fromEntries(
    entries.map(([name, field]) => [name, readSchemaOf(field)]),
  );
  const readSchema = z.object(readShape) as unknown as z.ZodType<GroupValue<F>>;

  const field: Field<FieldValue<GroupValue<F>, O>> = {
    kind: "group",
    required: options.required !== false,
    schema: optional(schema, options),
    readSchema: optional(readSchema, options),
    metadata: (name) => {
      const metadata = baseMetadata(name, "group", options);
      metadata.fields = entries.map(([childName, child]) =>
        child.metadata(childName),
      );
      return metadata;
    },
  };

  fieldDepths.set(field, depth);
  return field;
};
