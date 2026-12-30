/**
 * The validated write layer.
 *
 * Every save the CMS makes goes through a function here — the forms call them
 * now, and the MCP server in a later phase will be a thin wrapper over the same
 * functions. Two rules hold for all of them:
 *
 * 1. **Validate before writing.** Content is checked against the JSON Schema
 *    the site published, rebuilt as a Zod schema, so a stored revision is one
 *    the site will accept when it reads it back. Unknown top-level keys are
 *    refused: removed fields (Q4) are carried through from the revision the
 *    editor loaded, never accepted from the client.
 * 2. **Never write over someone else's work silently.** A save names the
 *    revision it was based on; if a newer one exists the caller gets a conflict
 *    to show the editor, not a row. The check and the insert run in one
 *    transaction, under a row lock on the slot, so two saves can't both pass.
 */
import {
  DATE_MESSAGE,
  DATE_PATTERN,
  DATE_TIME_MESSAGE,
  DATE_TIME_PATTERN,
  linkTextIssues,
  normaliseVideoContent,
  URL_PATTERN,
  URL_PATTERN_MESSAGE,
} from "@alexpricedev/billet-cms/fields";
import type { ValidationIssue } from "@alexpricedev/billet-cms/schema";
import {
  type ValidateOptions,
  validateContent,
} from "@alexpricedev/billet-cms/schema";
import type { SQL } from "bun";
import { findUserById } from "../auth";
import { db } from "../database";
import { checkImageGuidance } from "../media/guidance";
import { missingVideoIssues } from "../videos/references";
import { type BlockTypeRecord, getBlockTypeByName } from "./definitions";
import { withoutEmptyOptionalGroups } from "./optional-groups";
import { refIssues } from "./refs";
import {
  createRevision,
  getLatestRevision,
  getRevisionById,
  type RevisionRecord,
} from "./revisions";
import { getSlotById, type SlotRecord } from "./slots";

export interface FieldIssue {
  /** Dotted path to the field, e.g. `gallery.0.mediaId`. */
  path: string;
  message: string;
}

/** Who wrote the revision that got there first, for the conflict warning. */
export interface RevisionConflict {
  revisionId: string;
  authorEmail: string | null;
  createdAt: Date;
}

export type SaveDraftResult =
  | {
      ok: true;
      revision: RevisionRecord;
      /**
       * Guidance the save went ahead over — currently a `minWidth` shortfall.
       * The caller shows them; they are not reasons the save failed.
       */
      warnings: FieldIssue[];
    }
  | { ok: false; reason: "invalid"; issues: FieldIssue[] }
  | { ok: false; reason: "conflict"; newer: RevisionConflict };

export interface SaveSlotDraftInput {
  slotId: string;
  /**
   * The slot, when the caller already has it. Passing it avoids reading the row
   * twice — the controllers load it to build the form and to check the block
   * type, then hand it straight back here.
   */
  slot?: SlotRecord;
  /** The block type, for the same reason. */
  blockType?: BlockTypeRecord;
  content: Record<string, unknown>;
  /** The revision the editor loaded; null when there was none. */
  baseRevisionId: string | null;
  /** The identity saving, for `created_by`. */
  actorId: string | null;
}

/**
 * Rewrite a Zod issue into copy an editor can act on.
 *
 * The stored schema is compiled by Zod, whose messages name the validator
 * rather than the problem ("Too big: expected string to have <=80 characters",
 * "Invalid input", "Unrecognized key: \"nope\""). The form shows this text
 * beside the field's label, so it has to read as a sentence a person can fix.
 * The patterns are the shapes Zod 4 produces for the vocabulary's constraints;
 * anything unrecognised falls back to a plain generic line rather than leaking
 * schema jargon.
 */
const plainMessage = (message: string): string => {
  // The rich text nesting bound is already a sentence about the document, not
  // validator jargon, so it passes through unchanged rather than falling
  // through to the generic line (review round 1).
  if (/^Rich text lists may nest at most \d+ deep\.$/.test(message)) {
    return message;
  }

  if (/received undefined$/.test(message)) return "This field is required.";

  const tooBig = message.match(/^Too big: expected (\w+) to have <=(\d+)/);
  if (tooBig) {
    const [, kind, rawLimit] = tooBig;
    const limit = Number(rawLimit);
    if (kind === "string") {
      return `Use ${limit} ${limit === 1 ? "character" : "characters"} or fewer.`;
    }
    if (kind === "array")
      return `Add no more than ${limit} ${limit === 1 ? "item" : "items"}.`;
    return "This value is too large.";
  }

  const tooSmall = message.match(/^Too small: expected (\w+) to have >=(\d+)/);
  if (tooSmall) {
    const [, kind, rawLimit] = tooSmall;
    const limit = Number(rawLimit);
    if (kind === "string") {
      return `Use at least ${limit} ${limit === 1 ? "character" : "characters"}.`;
    }
    if (kind === "array")
      return `Add at least ${limit} ${limit === 1 ? "item" : "items"}.`;
    return "This value is too small.";
  }

  if (/^Invalid input: expected string, received/.test(message)) {
    return "Enter text.";
  }
  const numberBound = message.match(
    /^Too (big|small): expected number to be [<>]=?(-?[\d.]+)/,
  );
  if (numberBound) {
    const [, which, limit] = numberBound;
    return which === "big" ? `Use ${limit} or less.` : `Use ${limit} or more.`;
  }
  if (/^Invalid input: expected int, received number/.test(message)) {
    return "Use a whole number.";
  }
  if (/^Invalid input: expected number, received/.test(message)) {
    return "Enter a number.";
  }
  if (/^Invalid (input|option): expected (one of )?"/.test(message)) {
    return "Choose one of the options.";
  }
  const unknown = message.match(/^Unrecognized keys?: (.+)$/);
  if (unknown) return `Unknown field: ${unknown[1]}.`;
  if (message === "Invalid UUID") return "Enter a valid id.";
  if (message.startsWith("Invalid string: must match pattern")) {
    // The link field stores the allowlist as a JSON Schema `pattern`, so a bad
    // link reaches the editor as "must match pattern <source>". Name the link
    // when it is that allowlist that failed, rather than a generic "expected
    // format" that hides what a usable link looks like.
    if (message.includes(URL_PATTERN.source)) return URL_PATTERN_MESSAGE;
    if (message.includes(DATE_TIME_PATTERN.source)) return DATE_TIME_MESSAGE;
    if (message.includes(DATE_PATTERN.source)) return DATE_MESSAGE;
    return "This value isn't in the expected format.";
  }
  return "This value isn't valid.";
};

/**
 * Walk a dotted issue path into the content it came from.
 *
 * Numeric segments address list entries; string segments address object keys.
 * Returns `undefined` as soon as the path leaves the value, so a path that
 * doesn't line up with the content is treated as "no parent object" rather than
 * throwing.
 */
const valueAtPath = (content: unknown, path: (string | number)[]): unknown => {
  let current: unknown = content;
  for (const segment of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[String(segment)];
  }
  return current;
};

/**
 * True when a value is a page-mode (or file-mode) link that hasn't chosen its
 * page (or file) yet.
 */
const isUnchosenLink = (value: unknown, type: "page" | "file"): boolean => {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.type !== type) return false;
  const id = record[type === "page" ? "pageId" : "fileId"];
  // A missing id, or one left as an empty string, is "nothing chosen yet". A
  // *malformed* non-empty id is a different problem and keeps its own message.
  return id === undefined || id === null || id === "";
};

/**
 * The destination a url-mode link failed on, or `null` when it is valid.
 *
 * The value is returned rather than a bare boolean because the editor shows a
 * different message for each destination it offers: a `mailto:` link is an
 * Email field and a `tel:` link is a Phone field to the person typing, even
 * though both are stored as `type: "url"`.
 */
const badLinkUrl = (value: unknown): string | null => {
  if (typeof value !== "object" || value === null) return null;
  const record = value as { type?: unknown; url?: unknown };
  if (record.type !== "url" || typeof record.url !== "string") return null;
  return URL_PATTERN.test(record.url) ? null : record.url;
};

/** Copy for the link field's destination inputs, one per kind the editor shows. */
const LINK_URL_MESSAGE = "Enter a full URL, starting with https://";
const LINK_EMAIL_MESSAGE = "Enter an email address like name@example.com";
const LINK_PHONE_MESSAGE = "Enter a phone number like +44 20 7946 0000";

/**
 * The destination message for a bad url-mode link.
 *
 * Email and Phone are stored as full URLs with the same `type: "url"` shape, so
 * the scheme is what tells the editor which box the person was filling in.
 */
const linkDestinationMessage = (url: string): string => {
  const lower = url.toLowerCase();
  if (lower.startsWith("mailto:")) return LINK_EMAIL_MESSAGE;
  if (lower.startsWith("tel:")) return LINK_PHONE_MESSAGE;
  return LINK_URL_MESSAGE;
};

/**
 * Button-text issues for a block's content.
 *
 * The rule lives in the plugin (`linkTextIssues`), next to the field vocabulary
 * it reads, so the CMS's write paths and the editor that renders the same
 * metadata cannot disagree about which links owe their own words. It is not in
 * the stored schema (`label` is optional there), so every authoring path still
 * has to run it itself.
 */
export const linkLabelIssues = linkTextIssues;

/**
 * Rewrite the validator's issues into copy an editor can act on.
 *
 * Shared with the publish path, which validates a stored revision the same way
 * a save does and shows the same field-level messages. The content the issues
 * came from is what makes the link check precise: a bad `url` is a link whose
 * allowlist pattern failed, and "Choose a page." is only for a page-mode link
 * whose `pageId` is missing or blank, so a malformed id — or an unrelated field
 * that happens to be called `pageId` — gets its own plain message instead
 * (review round 1 follow-up).
 */
export const formatIssues = (
  issues: ValidationIssue[],
  content: unknown,
): FieldIssue[] =>
  issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(content)";
    const last = issue.path[issue.path.length - 1];
    const parent = valueAtPath(content, issue.path.slice(0, -1));
    // The issue names the failing key (`cta.url`), so the link itself is the
    // parent, not the value at the path — which is the url string.
    const url = last === "url" ? badLinkUrl(parent) : null;
    const message =
      url !== null
        ? linkDestinationMessage(url)
        : last === "pageId" && isUnchosenLink(parent, "page")
          ? "Choose a page."
          : last === "fileId" && isUnchosenLink(parent, "file")
            ? "Choose a file."
            : plainMessage(issue.message);
    return { path, message };
  });

/** What a block can be checked against: its published schema and metadata. */
export interface BlockIssueSource {
  jsonSchema: Record<string, unknown>;
  fields: Parameters<typeof linkTextIssues>[0];
}

export interface BlockIssueOptions extends ValidateOptions {
  /**
   * Leave the Button-text rule out.
   *
   * Publishing reads a revision that was already gated when it was saved. The
   * rule is an authoring rule, so running it again at publish would refuse
   * content written before the rule existed — a stored link with a destination
   * and no label was valid then. A publish therefore re-checks the schema only;
   * anything authored from now on went through a save that enforced the rule.
   */
  skipLinkText?: boolean;
}

/**
 * Every issue a block's content has: the stored schema's, rewritten for an
 * editor, plus the Button-text rule the schema cannot express.
 *
 * One helper because four write paths used to merge the two by hand — a save,
 * a publish, an MCP validate and a page's per-block check — and a fifth would
 * have been free to forget the rule.
 */
export const blockContentIssues = (
  block: BlockIssueSource,
  content: unknown,
  options: BlockIssueOptions = {},
): FieldIssue[] => {
  const { skipLinkText = false, ...validateOptions } = options;
  const validation = validateContent(
    block.jsonSchema,
    content,
    validateOptions,
  );
  return [
    ...(validation.success ? [] : formatIssues(validation.issues, content)),
    ...(skipLinkText ? [] : linkLabelIssues(block.fields, content)),
  ];
};

/**
 * Turn a block's pasted video links into the values the schema stores.
 *
 * The form posts a video as `{ url, title }` — what the editor typed — because
 * parsing on the client would be a second copy of the allowlist and would not
 * work with JavaScript off. `normaliseVideoContent` parses here instead, before
 * the schema runs, so what the validator sees is the value that will be saved.
 * Its issues point at the box that is wrong (`clip.url`, `clips.0.title`), so a
 * refusal re-renders the typed text beside the message rather than reporting
 * the whole field as missing.
 *
 * Exported because the MCP tools need the same answer before their own checks:
 * `validate_slot` validates, and `save_slot` compares against the newest
 * revision, which holds the stored shape.
 */
export const normaliseBlockContent = (
  block: Pick<BlockIssueSource, "fields">,
  content: Record<string, unknown>,
): { content: Record<string, unknown>; issues: FieldIssue[] } => {
  const normalised = normaliseVideoContent(
    block.fields,
    withoutEmptyOptionalGroups(block.fields, content),
  );
  return {
    content: normalised.content as Record<string, unknown>,
    issues: normalised.issues,
  };
};

/** Who saved the revision that got there first; shared with the menu save. */
export const describeConflict = async (
  revision: RevisionRecord,
): Promise<RevisionConflict> => {
  const author = revision.createdBy
    ? await findUserById(revision.createdBy)
    : null;

  return {
    revisionId: revision.id,
    authorEmail: author?.email ?? null,
    createdAt: revision.createdAt,
  };
};

/**
 * Copy through any field the base revision carried that the current schema no
 * longer declares (Q4).
 *
 * A deploy can drop a field; the value stays in every revision written while it
 * existed. The editor's form has no control for it, so a plain save would drop
 * it, and accepting it from the client would let anyone write arbitrary keys.
 * The write layer is the one place that can add it back: it reads the revision
 * the editor loaded and re-attaches exactly the fields the schema no longer
 * knows, leaving everything the client did send to validation.
 */
const carryRemovedFields = async (
  content: Record<string, unknown>,
  slot: SlotRecord,
  blockType: BlockTypeRecord,
  baseRevisionId: string | null,
  sql: SQL,
): Promise<Record<string, unknown>> => {
  if (!baseRevisionId) return content;

  const base = await getRevisionById(baseRevisionId, sql);
  if (!base) return content;
  if (base.targetType !== "slot" || base.targetId !== slot.id) return content;

  const known = new Set(blockType.fields.map((field) => field.name));
  const carried: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base.content)) {
    if (!known.has(key) && !(key in content)) carried[key] = value;
  }

  return { ...carried, ...content };
};

/**
 * Save a slot draft, validating its content and guarding against a newer save.
 *
 * The editor posts the revision it loaded as `baseRevisionId`. If anything
 * newer exists the save is refused with `conflict`, and the caller re-renders
 * the form pointing `baseRevisionId` at that newer revision — so a second save
 * is a deliberate overwrite of what the editor has now seen, rather than a flag
 * that bypasses the check. Nothing is merged or locked beyond the write itself.
 */
export const saveSlotDraft = async (
  input: SaveSlotDraftInput,
): Promise<SaveDraftResult> => {
  const slot = input.slot ?? (await getSlotById(input.slotId));
  if (!slot) {
    throw new Error(`Slot ${input.slotId} not found`);
  }

  const blockType =
    input.blockType ?? (await getBlockTypeByName(slot.blockName));
  if (!blockType) {
    throw new Error(
      `Block type "${slot.blockName}" for slot "${slot.name}" is not published`,
    );
  }
  // A deploy removed the block type (Q4): the form is read-only, and the write
  // layer refuses the slot too rather than trusting every caller to check.
  if (blockType.removedAt) {
    throw new Error(
      `Block type "${slot.blockName}" for slot "${slot.name}" is no longer published`,
    );
  }

  // The pasted video links become the stored `{provider, id, title}` before the
  // schema sees them. A link that names neither service is refused here, on the
  // box the editor typed it in, rather than as a schema failure on a shape the
  // validator has no better words for.
  const videos = normaliseBlockContent(blockType, input.content);
  if (videos.issues.length > 0) {
    return { ok: false, reason: "invalid", issues: videos.issues };
  }
  const content = videos.content;

  // Strict: a key the block doesn't declare is refused. Removed fields are
  // re-attached below from the base revision, so they never need to pass here.
  // Strict: Button text is not in the schema, so the save runs both checks —
  // the rule has to fire even when the validator found nothing else wrong.
  const issues = blockContentIssues(blockType, content);
  if (issues.length > 0) {
    return { ok: false, reason: "invalid", issues };
  }

  // The schema can only say an image reference is a UUID; whether the picture
  // behind it is the right shape, or big enough for the field, is a `cms_media`
  // row. A wrong shape refuses the save; a short width does not — a narrow hero
  // still renders, so it is a warning the caller shows and the save goes ahead
  // (part 10).
  const guidance = await checkImageGuidance(blockType.fields, content);
  if (guidance.issues.length > 0) {
    return { ok: false, reason: "invalid", issues: guidance.issues };
  }

  const outcome = await db.begin(async (tx) => {
    // The lock serialises every save to this slot. Without it two editors can
    // both read the same "latest", both decide they are current, and both
    // insert — the second silently on top of the first. Held until the
    // transaction ends, so the conflict check and the insert are one step.
    const locked = await tx`
      SELECT id FROM cms_slots WHERE id = ${slot.id} FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new Error(`Slot ${slot.id} not found`);
    }

    const latest = await getLatestRevision("slot", slot.id, tx);
    if (latest && latest.id !== input.baseRevisionId) {
      return { kind: "conflict" as const, newer: latest };
    }

    // A ref has to name a record in its collection, unless the draft this
    // save replaces already held it (`./refs`).
    const refs = await refIssues(
      blockType.fields,
      content,
      latest?.content ?? null,
      tx,
    );
    // An uploaded video has to be in the library, with nothing carried over: a
    // deleted one shows nothing, so the editor is asked to choose again.
    const missing = await missingVideoIssues(
      [{ fields: blockType.fields, content }],
      tx,
    );
    const unknown = [...refs, ...missing];
    if (unknown.length > 0) {
      return { kind: "invalid" as const, issues: unknown };
    }

    const stored = await carryRemovedFields(
      content,
      slot,
      blockType,
      input.baseRevisionId,
      tx,
    );

    const revision = await createRevision(
      {
        targetType: "slot",
        targetId: slot.id,
        content: stored,
        createdBy: input.actorId,
      },
      tx,
    );

    return { kind: "saved" as const, revision };
  });

  if (outcome.kind === "invalid") {
    return { ok: false, reason: "invalid", issues: outcome.issues };
  }
  if (outcome.kind === "conflict") {
    return {
      ok: false,
      reason: "conflict",
      newer: await describeConflict(outcome.newer),
    };
  }

  return { ok: true, revision: outcome.revision, warnings: guidance.warnings };
};
