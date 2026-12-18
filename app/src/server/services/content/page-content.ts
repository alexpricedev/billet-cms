/**
 * Validating a page's content against its page type.
 *
 * A page's content is a list of blocks, each a block type's fields plus a
 * `type` discriminator — the same shape `pageTypeContentSchema` publishes, so
 * the schema the site checks is the one the CMS validates against. Two layers
 * are in play and both have to hold:
 *
 * 1. **Each block's fields** against the block type's stored JSON Schema, the
 *    way a slot's content is checked. Unknown top-level fields inside a block
 *    are tolerated (Q4): a deploy can drop a field and the value stays in the
 *    revision, so a strict parse would turn editing into data loss.
 * 2. **The page type's rules** — which blocks are allowed, which are required,
 *    and per-block limits such as `{ hero: { max: 1, position: "top" } }`. These
 *    are not in the JSON Schema (it describes one block at a time), which is why
 *    they live here.
 *
 * The two tolerances are separate because the two kinds of flag are not alike.
 * A block whose type a deploy *removed* (`allowUnavailableBlocks`) can't be
 * rendered by the site, so a save carries it and a publish refuses it. A block
 * the page type no longer *allows* (`allowNotAllowedBlocks`) is still a
 * published, renderable block — only the page type's own rule changed — so both
 * a save and a publish tolerate it, or a page that holds one could never be
 * saved or published again (review round 2). A save additionally tolerates a
 * removed *field*, the same way it tolerates a removed block.
 */
import { normaliseVideoContent } from "@alexpricedev/billet-cms/fields";
import type { BlockTypeRecord, PageTypeRecord } from "./definitions";
import { blockContentIssues, type FieldIssue } from "./drafts";
import { withoutEmptyOptionalGroups } from "./optional-groups";

/** One block in a page's stored content: its fields plus the `type`. */
export interface PageBlock {
  type: string;
  [key: string]: unknown;
}

/**
 * The content of one page revision: its blocks, and the page type's own typed
 * fields (`pageType(..., { fields })`) when it declares any. The fields draft,
 * preview and publish with the blocks because they are one revision.
 */
export interface PageContent {
  blocks: PageBlock[];
  fields?: Record<string, unknown>;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * Read a stored revision's content into blocks, tolerating a shape we don't
 * recognise.
 *
 * A revision is written by this CMS, so the shape should always be right; a
 * hand-edited row or an older format reads as an empty page rather than
 * throwing inside a render.
 */
export const asPageContent = (
  content: Record<string, unknown>,
): PageContent => {
  const blocks = content.blocks;
  const fields = asRecord(content.fields);
  const parsed: PageBlock[] = [];
  if (Array.isArray(blocks)) {
    for (const block of blocks) {
      const record = asRecord(block);
      if (!record || typeof record.type !== "string") continue;
      parsed.push({ ...record, type: record.type });
    }
  }
  return fields ? { blocks: parsed, fields } : { blocks: parsed };
};

/**
 * Put back the page fields a save couldn't carry.
 *
 * The form has no control for a field the page type no longer declares, so a
 * submitted `fields` object lacks it; its stored value is carried from the
 * revision the editor loaded, the way a slot keeps a removed field (Q4).
 */
export const carryRemovedPageFields = (
  pageType: PageTypeRecord,
  submitted: Record<string, unknown> | undefined,
  base: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined => {
  if (!base) return submitted;
  const declared = new Set(pageType.fields.map((field) => field.name));
  const carried: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(base)) {
    if (!declared.has(name)) carried[name] = value;
  }
  if (Object.keys(carried).length === 0) return submitted;
  return { ...carried, ...(submitted ?? {}) };
};

/**
 * The page type's fields as a block-shaped definition, so the same field
 * validation, video normalising and image guidance a block gets applies to
 * them. `null` when the page type declares no fields.
 */
export const pageFieldsType = (
  pageType: PageTypeRecord,
): BlockTypeRecord | null =>
  pageType.fields.length > 0 && pageType.fieldsJsonSchema
    ? {
        id: pageType.id,
        name: pageType.name,
        label: pageType.label ?? pageType.name,
        jsonSchema: pageType.fieldsJsonSchema,
        fields: pageType.fields,
        schemaHash: "",
        removedAt: null,
      }
    : null;

/** A block whose type isn't usable, with the reason the form flags it. */
export interface UnavailableBlock {
  index: number;
  type: string;
  reason: "missing" | "removed" | "not-allowed";
}

/**
 * The blocks a page carries that its page type can no longer edit.
 *
 * A removed or unknown block type has no published field metadata, so the form
 * cannot generate controls for it; a block the page type no longer allows is
 * outside the contract. Both are flagged and left untouched until the editor
 * removes them or a deploy restores them — never deleted by a save.
 */
export const findUnavailableBlocks = (
  pageType: PageTypeRecord,
  blocks: PageBlock[],
  blockTypes: Map<string, BlockTypeRecord>,
): UnavailableBlock[] => {
  const allowed = new Set(pageType.allowedBlocks);
  const unavailable: UnavailableBlock[] = [];

  blocks.forEach((block, index) => {
    const blockType = blockTypes.get(block.type);
    if (!blockType || blockType.removedAt) {
      unavailable.push({
        index,
        type: block.type,
        reason: blockType?.removedAt ? "removed" : "missing",
      });
      return;
    }
    if (!allowed.has(block.type)) {
      unavailable.push({ index, type: block.type, reason: "not-allowed" });
    }
  });

  return unavailable;
};

/**
 * Put the blocks a save couldn't carry back where they were.
 *
 * The editor's form has no controls for a block whose type isn't editable, so
 * with JavaScript on the client drops it from what it submits. Appending the
 * missing blocks at the end would move a removed hero below the blocks that
 * followed it, so each is re-inserted at its original index (clamped to the
 * submitted list) instead (review round 1). The submitted blocks keep their own
 * order; only the blocks the client couldn't send are restored.
 *
 * `removedIndexes` names the flagged blocks the editor explicitly removed with
 * the form's Remove control (review round 2). The client can't serialize those
 * blocks' fields, so their removal is a separate marker; the block at such an
 * index is *not* carried back. The data stays in the older revisions.
 */
export const mergeUnavailableBlocks = (
  submitted: PageBlock[],
  base: PageBlock[],
  unavailable: UnavailableBlock[],
  removedIndexes: number[] = [],
): PageBlock[] => {
  const removed = new Set(removedIndexes);
  const missing: { index: number; block: PageBlock }[] = [];
  for (const entry of unavailable) {
    if (removed.has(entry.index)) continue;
    const block = base[entry.index];
    if (!block) continue;
    if (submitted.some((candidate) => candidate.type === block.type)) continue;
    missing.push({ index: entry.index, block });
  }
  if (missing.length === 0) return submitted;

  missing.sort((a, b) => a.index - b.index);
  const merged = [...submitted];
  for (const { index, block } of missing) {
    merged.splice(Math.min(index, merged.length), 0, block);
  }
  return merged;
};

export interface ValidatePageOptions {
  /** Carry a block whose type isn't published instead of refusing it (Q4). */
  allowUnavailableBlocks?: boolean;
  /**
   * Tolerate a block the page type no longer allows. Only the page type's own
   * rule changed — the block type is still published and renderable — so a save
   * and a publish both allow it (review round 2).
   */
  allowNotAllowedBlocks?: boolean;
  /**
   * Leave the Button-text rule out. A publish re-validates a stored revision
   * that a save already gated, so re-running the authoring rule would refuse
   * content written before the rule existed. Saves keep it on.
   */
  skipLinkText?: boolean;
}

export type ValidatePageResult =
  | { ok: true; content: PageContent }
  | { ok: false; issues: FieldIssue[] };

/**
 * Validate a page's blocks against the page type and the block schemas.
 *
 * Field paths are dotted and prefixed with the block's index
 * (`blocks.2.heading`) so the form can point at the control that failed, the
 * same way a slot's issues name a field. The limits run last: a page whose
 * blocks are invalid is reported by the shapes first, not by "add a hero" when
 * the hero that is there has a bad field.
 */
export const validatePageContent = (
  pageType: PageTypeRecord,
  blockTypes: Map<string, BlockTypeRecord>,
  content: PageContent,
  options: ValidatePageOptions = {},
): ValidatePageResult => {
  const issues: FieldIssue[] = [];
  const allowed = new Set(pageType.allowedBlocks);
  // The blocks as they will be stored. A pasted video link is turned into its
  // stored `{provider, id, title}` here, so the caller writes this content
  // rather than the raw form values it was handed.
  const storedBlocks: PageBlock[] = [];

  content.blocks.forEach((block, index) => {
    const at = `blocks.${index}`;
    const blockType = blockTypes.get(block.type);

    if (!blockType || blockType.removedAt) {
      // Carried or refused exactly as it came in: there is no published field
      // metadata to normalise against.
      storedBlocks.push(block);
      if (options.allowUnavailableBlocks) return;
      issues.push({
        path: at,
        message: `The "${block.type}" block is no longer published. Remove it and save again.`,
      });
      return;
    }

    // A tolerated not-allowed block falls through to the field check below: the
    // page type's rule is waived, but the block type's own schema still holds.
    if (!allowed.has(block.type) && !options.allowNotAllowedBlocks) {
      storedBlocks.push(block);
      issues.push({
        path: at,
        message: `The "${block.type}" block isn't allowed on this page type.`,
      });
      return;
    }

    // `type` is the discriminator, not a field, so it is removed before the
    // block's own schema sees it.
    const { type: _type, ...fields } = block;

    // A video arrives from the form as `{url, title}` and is stored as
    // `{provider, id, title}`. Normalise before the schema runs, and report a
    // link that names neither service on the box the editor typed it in — the
    // schema would only call the value malformed.
    const videos = normaliseVideoContent(
      blockType.fields,
      withoutEmptyOptionalGroups(blockType.fields, fields),
    );
    if (videos.issues.length > 0) {
      storedBlocks.push(block);
      for (const issue of videos.issues) {
        issues.push({ path: `${at}.${issue.path}`, message: issue.message });
      }
      return;
    }
    const normalised = videos.content as Record<string, unknown>;
    storedBlocks.push({ ...normalised, type: block.type });

    // The schema is compiled by Zod, whose messages name the validator
    // ("Too big: expected string to have <=80 characters", "Invalid input")
    // rather than the problem. `blockContentIssues` rewrites them the way a
    // slot's editor sees them and adds the Button-text rule, so a page and a
    // slot speak the same language (review follow-up).
    const fieldIssues = blockContentIssues(blockType, normalised, {
      allowAdditionalFields: true,
      skipLinkText: options.skipLinkText,
    });
    for (const issue of fieldIssues) {
      // A whole-block issue (`validateContent`'s rich text nesting bound) has
      // no field path, so it points at the block itself rather than at a
      // field literally named "(content)" (review round 1).
      const path = issue.path === "(content)" ? at : `${at}.${issue.path}`;
      issues.push({ path, message: issue.message });
    }
  });

  // The page's own fields, checked like one more block whose paths start at
  // `fields.` A page type that declares none carries whatever a revision holds
  // (fields a deploy removed) without checking it.
  let storedFields = content.fields;
  const fieldsType = pageFieldsType(pageType);
  if (fieldsType) {
    const values = content.fields ?? {};
    const videos = normaliseVideoContent(
      fieldsType.fields,
      withoutEmptyOptionalGroups(fieldsType.fields, values),
    );
    if (videos.issues.length > 0) {
      for (const issue of videos.issues) {
        issues.push({ path: `fields.${issue.path}`, message: issue.message });
      }
    } else {
      storedFields = videos.content as Record<string, unknown>;
      for (const issue of blockContentIssues(fieldsType, storedFields, {
        allowAdditionalFields: true,
        skipLinkText: options.skipLinkText,
      })) {
        issues.push({
          path: issue.path === "(content)" ? "fields" : `fields.${issue.path}`,
          message: issue.message,
        });
      }
    }
  }

  if (issues.length > 0) return { ok: false, issues };

  const stored: PageContent = storedFields
    ? { blocks: storedBlocks, fields: storedFields }
    : { blocks: storedBlocks };
  const limitIssues = checkPageLimits(pageType, stored.blocks);
  if (limitIssues.length > 0) return { ok: false, issues: limitIssues };

  return { ok: true, content: stored };
};

/**
 * The page type's required blocks and per-block limits.
 *
 * `position` is `"top"` or `"bottom"`: a hero at the top means the hero is the
 * first block, a footer CTA at the bottom means it is the last. A type limited
 * to `max: 1, position: "top"` therefore reads as "exactly one, and it leads" —
 * the constraint the spec's "one hero, at the top" names.
 *
 * The messages name the block by its type name. A block label would read nicer,
 * but the metadata carries none today (labels are deferred to the UI refresh),
 * so the messages use the name the editor sees on the block.
 *
 * A position issue points at the block that is in the wrong place
 * (`blocks.N`), not at the list, and says which arrow fixes it: the editor's
 * banner links to the block, and the block itself shows the message, which at
 * 390 is several screens below the banner. A max/min issue belongs to the list
 * and stays at `blocks`.
 */
export const checkPageLimits = (
  pageType: PageTypeRecord,
  blocks: PageBlock[],
): FieldIssue[] => {
  const issues: FieldIssue[] = [];

  for (const required of pageType.requiredBlocks) {
    if (!blocks.some((block) => block.type === required)) {
      issues.push({
        path: "blocks",
        message: `Add a "${required}" block — the page type requires one.`,
      });
    }
  }

  for (const [name, rawLimit] of Object.entries(pageType.limits)) {
    const limit = asRecord(rawLimit);
    if (!limit) continue;
    const positions = blocks
      .map((block, index) => (block.type === name ? index : -1))
      .filter((index) => index >= 0);

    const max = typeof limit.max === "number" ? limit.max : undefined;
    const min = typeof limit.min === "number" ? limit.min : undefined;

    if (max !== undefined && positions.length > max) {
      issues.push({
        path: "blocks",
        message: `Use no more than ${max} ${name} ${max === 1 ? "block" : "blocks"}.`,
      });
    }
    if (min !== undefined && positions.length < min) {
      issues.push({
        path: "blocks",
        message: `Add at least ${min} ${name} ${min === 1 ? "block" : "blocks"}.`,
      });
    }

    if (
      limit.position === "top" &&
      positions.length > 0 &&
      positions[0] !== 0
    ) {
      // `blocks.N` points at the offending block rather than at the list: the
      // editor's banner links to it, and the block itself shows the message,
      // which at 390 is several screens below the banner.
      issues.push({
        path: `blocks.${positions[0]}`,
        message: `The ${name} block has to be first. Use the ↑ arrow to move it up.`,
      });
    }
    if (
      limit.position === "bottom" &&
      positions.length > 0 &&
      positions[positions.length - 1] !== blocks.length - 1
    ) {
      issues.push({
        path: `blocks.${positions[positions.length - 1]}`,
        message: `The ${name} block has to be last. Use the ↓ arrow to move it down.`,
      });
    }
  }

  return issues;
};
