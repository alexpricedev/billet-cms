/**
 * Rich text, stored as structured JSON.
 *
 * Q1 settled the format as ProseMirror/Tiptap JSON, restricted to a small
 * allowed set: paragraphs, `h2`-`h4` headings, bullet and ordered lists, links,
 * bold and italic. The editor that produces it ships in the CMS (Phase 3); this
 * schema is what both sides validate against and what the plugin renders.
 *
 * Rejecting an unknown node is the point: the document may come from an editor
 * whose toolbar is one config change away from allowing more, so the stored
 * shape is checked rather than trusted. The nesting is checked too — a `doc`
 * and a `listItem` hold block nodes, a paragraph or heading holds inline nodes
 * only, and a list holds list items only — so a document that parses is one the
 * renderer can walk without a fallback branch for every impossible child.
 */
import { z } from "zod";
import { URL_PATTERN, URL_PATTERN_MESSAGE } from "./url";

export type RichTextMarkType = "bold" | "italic" | "link";

/**
 * A mark's attributes. A link carries `href`, or `fileId` for a file in the
 * CMS's files library: a file link stores no address, because a replace gives
 * the file a new one, and the site's readers fill `href` in when they read the
 * content (`resolveFileLinks` in `../server/files`).
 */
export interface RichTextMark {
  type: RichTextMarkType;
  attrs?: { href?: string; fileId?: string; target?: string };
}

export interface RichTextText {
  type: "text";
  text: string;
  marks?: RichTextMark[];
}

export interface RichTextHardBreak {
  type: "hardBreak";
}

export type RichTextInline = RichTextText | RichTextHardBreak;

export type RichTextNodeType =
  | "paragraph"
  | "heading"
  | "bulletList"
  | "orderedList"
  | "listItem";

export interface RichTextNode {
  type: RichTextNodeType;
  attrs?: { level?: 2 | 3 | 4; start?: number };
  content?: RichTextContent[];
}

export type RichTextContent = RichTextNode | RichTextInline;

export interface RichTextDocument {
  type: "doc";
  content?: RichTextContent[];
}

// One shape rather than a union of an `href` link and a `fileId` link: the
// site's readers write the resolved `href` beside a stored `fileId`, and the
// content they return is parsed again with a block's own schema. The rule that
// a link names one or the other is the refinement's; a published JSON Schema
// drops it, and a link with neither renders as plain text.
const linkMark = z.strictObject({
  type: z.literal("link"),
  attrs: z
    .strictObject({
      href: z.string().regex(URL_PATTERN, URL_PATTERN_MESSAGE).optional(),
      fileId: z.uuid().optional(),
      target: z.enum(["_self", "_blank"]).optional(),
    })
    .refine((attrs) => attrs.href !== undefined || attrs.fileId !== undefined, {
      message: "A link needs an address or a file",
    }),
});

const mark: z.ZodType<RichTextMark> = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("bold") }),
  z.strictObject({ type: z.literal("italic") }),
  linkMark,
]);

const inline: z.ZodType<RichTextInline> = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("text"),
    text: z.string(),
    marks: z.array(mark).optional(),
  }),
  z.strictObject({ type: z.literal("hardBreak") }),
]);

// `listItem` and `block` are mutually recursive — a list item holds block
// nodes, and a list is a block node — so one of the two has to defer its
// reference. The `z.lazy` wrapper is what lets the cycle resolve, and
// `toJSONSchema` emits it as `$ref`/`$defs` rather than looping.
const listItem: z.ZodType<RichTextNode> = z.lazy(() =>
  z.strictObject({
    type: z.literal("listItem"),
    content: z.array(block),
  }),
);

const block: z.ZodType<RichTextNode> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("paragraph"),
      content: z.array(inline).optional(),
    }),
    z.strictObject({
      type: z.literal("heading"),
      attrs: z.strictObject({
        level: z.union([z.literal(2), z.literal(3), z.literal(4)]),
      }),
      content: z.array(inline).optional(),
    }),
    z.strictObject({
      type: z.literal("bulletList"),
      content: z.array(listItem),
    }),
    z.strictObject({
      type: z.literal("orderedList"),
      attrs: z
        .strictObject({ start: z.number().int().positive().optional() })
        .optional(),
      content: z.array(listItem),
    }),
  ]),
);

/** The Zod schema for a rich text field's stored value. */
const documentSchema: z.ZodType<RichTextDocument> = z.strictObject({
  type: z.literal("doc"),
  content: z.array(block).optional(),
});

/**
 * How deeply rich text lists may nest.
 *
 * The nodes are mutually recursive, so an unread document nests without bound;
 * a posted document nested deeply enough overflows the stack in the recursive
 * parse (a `RangeError`, not a validation failure). Real content is a list of
 * lists at most, so eight is far past anything an editor produces and the bound
 * only ever fires on a crafted or corrupt post.
 */
export const MAX_RICH_TEXT_LIST_DEPTH = 8;

/**
 * The deepest list nesting in a document-shaped value.
 *
 * Walked iteratively — a stack of our own rather than recursion — precisely
 * because the input may be deeper than the call stack can take. Only list nodes
 * count, matching the depth the recursive schema would descend: a deep run of
 * paragraphs is finite and shallow, a `bulletList` inside a `listItem` inside a
 * `bulletList` is the cycle that has no fixed end.
 */
export const richTextListDepth = (value: unknown): number => {
  let deepest = 0;
  const stack: { node: unknown; depth: number }[] = [{ node: value, depth: 0 }];

  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) continue;
    const { node, depth } = entry;

    if (Array.isArray(node)) {
      for (const child of node) stack.push({ node: child, depth });
      continue;
    }
    if (typeof node !== "object" || node === null) continue;

    const record = node as Record<string, unknown>;
    const isList =
      record.type === "bulletList" || record.type === "orderedList";
    const next = isList ? depth + 1 : depth;
    if (next > deepest) deepest = next;

    // Walk every value, not just `content`: the caller hands in a whole block's
    // content (`{ body: { type: "doc", … } }`), so the document is reached
    // through a property whose name this function does not know.
    for (const child of Object.values(record)) {
      if (typeof child === "object" && child !== null) {
        stack.push({ node: child, depth: next });
      }
    }
  }

  return deepest;
};

/**
 * The rich text schema, with the nesting bound checked first.
 *
 * `z.unknown().refine(...).pipe(documentSchema)` is what makes the check run
 * *before* the recursive parse: `pipe` skips its second schema when the first
 * fails, so a document past the bound is rejected with an issue instead of
 * driving `z.lazy` into a stack overflow. The `toJSONSchema` view of this
 * schema is the inner document schema, so published definitions are unchanged.
 */
export const richTextSchema: z.ZodType<RichTextDocument> = z
  .unknown()
  .refine((value) => richTextListDepth(value) <= MAX_RICH_TEXT_LIST_DEPTH, {
    message: `Rich text lists may nest at most ${MAX_RICH_TEXT_LIST_DEPTH} deep.`,
  })
  .pipe(documentSchema) as unknown as z.ZodType<RichTextDocument>;
