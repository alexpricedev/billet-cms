/**
 * The CMS form editor.
 *
 * This is the one place Billet CMS ships client JavaScript beyond nav chrome,
 * and the AGENTS.md exception says why: a rich text field is an editor, and an
 * editor is interactive by nature. Everything else about a CMS form is a plain
 * server-rendered form — the controls are generated from the block metadata and
 * the whole document rides in one hidden `content` field.
 *
 * The script is deliberately small and one-directional. It never fetches, never
 * parses JSON and never builds markup from data: the server renders the stored
 * content into the page (including the rich text as HTML), and this only walks
 * that DOM back into the hidden field on submit. With JavaScript off, the
 * hidden field submits the stored document unchanged, so a save still works.
 *
 * `boundaries.test.ts` enforces that: no `innerHTML`, no `JSON.parse`, no
 * `fetch`, no navigation. Keep it that way.
 */

import { FILE_LINK_PREFIX } from "@shared/protocol";

interface RichTextMark {
  type: "bold" | "italic" | "link";
  attrs?: { href?: string; fileId?: string; target?: string };
}

interface RichTextInline {
  type: "text" | "hardBreak";
  text?: string;
  marks?: RichTextMark[];
}

type RichTextNode = {
  type: "paragraph" | "heading" | "bulletList" | "orderedList" | "listItem";
  attrs?: { level?: number; start?: number };
  content?: (RichTextNode | RichTextInline)[];
};

const elementChildren = (node: Node): Element[] =>
  Array.from(node.childNodes).filter(
    (child): child is Element => child.nodeType === Node.ELEMENT_NODE,
  );

/**
 * Walk a run of inline nodes, carrying the marks already open above them.
 *
 * Marks are read off each element as it is entered, so a `<strong>` nested in a
 * paragraph *or* sitting directly in a list item keeps its own mark. Flattening
 * each node through a fresh walk instead — the old bug — silently dropped the
 * mark of any inline element that was the first thing in the run.
 */
const inlineFromNodes = (
  nodes: Node[],
  marks: RichTextMark[],
): RichTextInline[] => {
  const result: RichTextInline[] = [];

  for (const child of nodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.textContent ?? "";
      if (text === "") continue;
      result.push(
        marks.length > 0
          ? { type: "text", text, marks }
          : { type: "text", text },
      );
      continue;
    }

    if (!(child instanceof Element)) continue;
    const tag = child.tagName;

    if (tag === "BR") {
      result.push({ type: "hardBreak" });
      continue;
    }

    let nextMarks = marks;
    if (tag === "STRONG" || tag === "B") {
      nextMarks = [...marks, { type: "bold" }];
    } else if (tag === "EM" || tag === "I") {
      nextMarks = [...marks, { type: "italic" }];
    } else if (tag === "A") {
      const href = child.getAttribute("href") ?? "";
      const target = child.getAttribute("target");
      // A file link is drawn with a stand-in address and stored as the id.
      const destination = href.startsWith(FILE_LINK_PREFIX)
        ? { fileId: href.slice(FILE_LINK_PREFIX.length) }
        : { href };
      nextMarks = [
        ...marks,
        {
          type: "link",
          attrs: { ...destination, ...(target ? { target } : {}) },
        },
      ];
    }

    result.push(...inlineFromNodes(Array.from(child.childNodes), nextMarks));
  }

  return result;
};

const inlineNodes = (node: Node, marks: RichTextMark[]): RichTextInline[] =>
  inlineFromNodes(Array.from(node.childNodes), marks);

const paragraph = (node: Node): RichTextNode => {
  const content = inlineNodes(node, []);
  return content.length > 0
    ? { type: "paragraph", content }
    : { type: "paragraph" };
};

const BLOCK_TAGS = new Set(["P", "H2", "H3", "H4", "UL", "OL", "DIV"]);

const isListItem = (el: Element): boolean => el.tagName === "LI";

/**
 * A line the browser wrapped around block content rather than text. Pressing
 * the bullet button inside a line gives `<div><ul>…</ul></div>` on a fresh
 * line and `<p><ul>…</ul></p>` on a saved one, in Chrome and WebKit alike, so
 * any non-list block holding a block is walked into. Read as a paragraph or
 * heading, the list inside it was saved as plain text.
 */
const isBlockWrapper = (el: Element): boolean =>
  el.tagName !== "UL" &&
  el.tagName !== "OL" &&
  elementChildren(el).some((child) => BLOCK_TAGS.has(child.tagName));

/** Serialize exactly one block element — the unit a list item's children are. */
const blockNode = (el: Element): RichTextNode => {
  switch (el.tagName) {
    case "H2":
    case "H3":
    case "H4":
      return {
        type: "heading",
        attrs: { level: Number(el.tagName[1]) },
        content: inlineNodes(el, []),
      };
    case "UL":
      return {
        type: "bulletList",
        content: elementChildren(el).filter(isListItem).map(listItemNode),
      };
    case "OL": {
      const start = Number.parseInt(el.getAttribute("start") ?? "", 10);
      return {
        type: "orderedList",
        ...(Number.isSafeInteger(start) && start > 1
          ? { attrs: { start } }
          : {}),
        content: elementChildren(el).filter(isListItem).map(listItemNode),
      };
    }
    default:
      return paragraph(el);
  }
};

/**
 * Collect the block nodes of a container, wrapping any bare inline run in a
 * paragraph of its own.
 *
 * The run is wrapped from its own nodes, never by re-walking the container:
 * re-walking a bare text node at the root is what duplicated the whole field.
 */
const blockNodes = (
  root: Element,
  into: RichTextNode[] = [],
): RichTextNode[] => {
  let pending: Node[] = [];

  const flush = () => {
    if (pending.length === 0) return;
    const inline = inlineFromNodes(pending, []);
    if (inline.length > 0) into.push({ type: "paragraph", content: inline });
    pending = [];
  };

  for (const child of Array.from(root.childNodes)) {
    if (child instanceof Element && BLOCK_TAGS.has(child.tagName)) {
      flush();
      if (isBlockWrapper(child)) blockNodes(child, into);
      else into.push(blockNode(child));
    } else if (
      child.nodeType === Node.TEXT_NODE &&
      (child.textContent ?? "").trim() === ""
    ) {
      // Formatting whitespace between blocks is not content. Inside a paragraph
      // it would be — `inlineFromNodes` keeps it — but at block level it would
      // become a phantom empty paragraph.
    } else {
      pending.push(child);
    }
  }
  flush();

  return into;
};

/** A list item's children: block nodes, with any bare inline run wrapped in a paragraph. */
const listItemNode = (item: Element): RichTextNode => {
  const content = blockNodes(item);

  return content.length > 0
    ? { type: "listItem", content }
    : { type: "listItem" };
};

export const serializeRichText = (root: Element): Record<string, unknown> => ({
  type: "doc",
  content: blockNodes(root),
});

// A long field's textarea accepts a pasted line break, but the stored value is
// one plain line: each run of breaks becomes a single space. Saving and the
// live counter read the same string, so they never disagree at the limit.
const singleLine = (value: string): string => value.replace(/[\r\n]+/g, " ");

const textValue = (control: Element): string | undefined => {
  const input = control.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    "[data-text-input]",
  );
  const raw = input?.value ?? "";
  const value = input instanceof HTMLTextAreaElement ? singleLine(raw) : raw;
  return value === "" ? undefined : value;
};

const richTextValue = (control: Element): unknown => {
  const editor = control.querySelector<HTMLElement>("[data-rich-text]");
  return editor ? serializeRichText(editor) : undefined;
};

const imageValue = (control: Element): unknown => {
  const id =
    control.querySelector<HTMLInputElement>("[data-image-id]")?.value ?? "";
  if (id === "") return undefined;
  const alt =
    control.querySelector<HTMLInputElement>("[data-image-alt]")?.value ?? "";
  return alt === "" ? { mediaId: id } : { mediaId: id, alt };
};

/**
 * The stored value of a link control.
 *
 * Email and Phone are not types of their own in the stored shape: both are
 * `type: "url"` links whose scheme is what the editor recognises them by, so
 * the destination input holds the bare address and the prefix is added here
 * (and stripped again when the field is rendered).
 */
const linkValue = (control: Element): unknown => {
  const type =
    control.querySelector<HTMLInputElement>("[data-link-type]:checked")
      ?.value || "url";
  const inputValue = (selector: string): string =>
    control.querySelector<HTMLInputElement | HTMLSelectElement>(selector)
      ?.value ?? "";
  const label = inputValue("[data-link-label]");
  const title = inputValue("[data-link-title]");
  // Email and Phone hide the New tab row, so a box ticked before switching type
  // must not be written onto a link that can't show it.
  const newTab =
    type === "email" || type === "phone"
      ? false
      : (control.querySelector<HTMLInputElement>("[data-link-newtab]")
          ?.checked ?? false);

  // A required link that carries nothing is still kept, so the server can name
  // the part that is missing and put it under that input instead of reporting
  // the whole group as required. Three exceptions, all of them a container the
  // editor never touched: an optional link (the server marks one with
  // `cms-field-link-optional`), the one empty row an empty list renders, and an
  // optional group with nothing else in it. Keeping the link in one of those
  // would make an untouched container present and refuse the save for a field
  // the editor never opened.
  const optionalGroup = control.closest(".cms-field-group-optional");
  const keepEmpty =
    !control.classList.contains("cms-field-link-optional") &&
    !control.closest("[data-list-item-placeholder]") &&
    !(optionalGroup && !groupHasContent(optionalGroup, control));

  if (type === "page" || type === "file") {
    const key = type === "page" ? "pageId" : "fileId";
    const id = inputValue(`[data-link-${type}]`);
    // Keep the page (or file) mode, label and hover text even with nothing
    // chosen yet, so a failed save re-renders what the editor typed instead of
    // resetting the field to a URL link.
    if (id === "" && label === "" && title === "" && !newTab && !keepEmpty) {
      return undefined;
    }
    return {
      type,
      ...(id ? { [key]: id } : {}),
      ...(label ? { label } : {}),
      ...(title ? { title } : {}),
      ...(newTab ? { newTab } : {}),
    };
  }

  const scheme = type === "email" ? "mailto:" : type === "phone" ? "tel:" : "";
  const destination = inputValue(
    type === "email"
      ? "[data-link-email]"
      : type === "phone"
        ? "[data-link-phone]"
        : "[data-link-url]",
  );
  // The phone placeholder is written with spaces (`+44 20 7946 0000`); save the
  // canonical compact form so a number typed in the editor and one sent by MCP
  // or an import end up the same. The server accepts either.
  const stored =
    type === "phone" ? destination.replace(/\s+/g, "") : destination;
  // An empty address used to throw the whole link away, taking the Button text,
  // hover text and New tab tick with it; a failed save then came back blank. It
  // is kept now whenever the editor has done anything to the link, and always
  // for a required one. The scheme stays on an empty Email or Phone so the
  // server names that destination's own message ("Enter an email address…").
  if (stored === "" && label === "" && title === "" && !newTab && !keepEmpty) {
    return undefined;
  }
  return {
    type: "url",
    url: `${scheme}${stored}`,
    ...(label ? { label } : {}),
    ...(title ? { title } : {}),
    ...(newTab ? { newTab } : {}),
  };
};

/**
 * Give every link control in a cloned subtree its own radio-group name.
 *
 * A row or block is copied from a `<template>`, so the copy would share the
 * name of the row it came from — and every copy after it. The browser groups
 * inputs by name, so choosing a type in one row would uncheck it in another.
 * Names only have to differ, so a counter is enough; nothing reads them back
 * except the browser's own grouping.
 */
let clonedLinkGroup = 0;
const rescopeLinkRadios = (root: Element | null): void => {
  if (!root) return;
  const links = [
    ...(root.matches('[data-field-kind="link"]') ? [root] : []),
    ...Array.from(root.querySelectorAll('[data-field-kind="link"]')),
  ];
  for (const link of links) {
    const name = `cms-link-type-${++clonedLinkGroup}`;
    for (const radio of Array.from(
      link.querySelectorAll<HTMLInputElement>("[data-link-type]"),
    )) {
      radio.name = name;
    }
  }
};

/**
 * True for a value that carries nothing, so an untouched list row is dropped.
 *
 * The server renders one empty row for a list so a required list has somewhere
 * to type. A text row read back as `undefined` falls away by itself, but an
 * untouched rich-text or nested-list row reads back as an empty document or an
 * empty array — truthy shapes that would otherwise become a phantom entry.
 */
const isEmptyDocument = (content: unknown): boolean => {
  if (!Array.isArray(content) || content.length === 0) return true;
  // The server gives an empty editor a trailing `<p>` to hold the caret, so an
  // untouched rich-text row reads back as a document of empty paragraphs.
  return content.every((node) => {
    const block = node as { type?: unknown; content?: unknown };
    return (
      block.type === "paragraph" &&
      (!Array.isArray(block.content) || block.content.length === 0)
    );
  });
};

const isEmptyValue = (value: unknown): boolean => {
  if (value === undefined || value === null) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (
    typeof value === "object" &&
    (value as { type?: unknown }).type === "doc"
  ) {
    return isEmptyDocument((value as { content?: unknown }).content);
  }
  // An untouched group: every control inside it read back as absent, so it has
  // no keys. Without this, adding a row to a list of groups and typing nothing
  // stores `{}` — an entry that counts towards the list's `min`/`max` and then
  // fails the block's schema on a field the editor never saw themselves leave
  // blank. Nothing else reads back as an empty object: an image with no id and
  // a text input with no value both return undefined.
  if (typeof value === "object") {
    return Object.keys(value as Record<string, unknown>).length === 0;
  }
  return false;
};

/**
 * True for a link value with nothing the editor typed.
 *
 * A required link posts while empty so the server can name the missing part,
 * and that must not keep a block alive that was added and never filled: the
 * block is dropped, as any other empty one is. A link with a label, hover text,
 * a new-tab tick or a chosen page is never empty, whatever its destination.
 */
const isEmptyLinkValue = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  const link = value as Record<string, unknown>;
  if (
    link.label !== undefined ||
    link.title !== undefined ||
    link.newTab !== undefined ||
    link.pageId !== undefined ||
    link.fileId !== undefined
  ) {
    return false;
  }
  if (link.type === "page" || link.type === "file") return true;
  if (link.type !== "url" || typeof link.url !== "string") return false;
  return link.url === "" || link.url === "mailto:" || link.url === "tel:";
};

/**
 * True for a video value with nothing the editor typed.
 *
 * A required video posts while blank so the server can name the missing link,
 * and that must not keep a page block alive that was added and never filled:
 * the block is dropped, as any other empty one is. Either box holding something
 * is enough to keep it.
 */
const isEmptyVideoValue = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  const video = value as Record<string, unknown>;
  // Both boxes are strings on a video control. A link's `title` is its hover
  // text and may be absent, so requiring the two strings keeps this from
  // matching a link with an empty destination.
  return video.url === "" && video.title === "";
};

/**
 * True when an optional group holds anything the editor could have typed.
 *
 * A required link posts while empty so its missing part can be named, but that
 * must not make an optional group the editor never opened present in the
 * document: the group would then be validated and the save refused for a field
 * they never saw. A group holding anything else is one they started, so the
 * link is kept and the message lands on the part.
 *
 * It reads the group's controls, never its fields: reading a field back would
 * meet the same link controls and recurse. A radio is not content — one is
 * checked by default in every link — nor is the captions language, which always
 * has one chosen, and the link's own controls are skipped.
 */
const groupHasContent = (group: Element, link: Element): boolean =>
  Array.from(
    group.querySelectorAll("input, textarea, select, [contenteditable]"),
  ).some((el) => {
    if (link.contains(el) || el.matches("[data-video-captions-language]"))
      return false;
    if (el instanceof HTMLInputElement) {
      if (el.type === "radio") return false;
      if (el.type === "checkbox") return el.checked;
      return el.value !== "";
    }
    if (el instanceof HTMLSelectElement) return el.value !== "";
    if (el instanceof HTMLTextAreaElement) return el.value !== "";
    return (el.textContent ?? "").trim() !== "";
  });

/**
 * The stored value of a video control, as the form posts it.
 *
 * The boxes hold the pasted link and the iframe's title; the server parses the
 * link into `{ provider, id, title }` and refuses anything that is not one of
 * the two services (see `normaliseVideoContent`). Parsing here would be a
 * second allowlist and would not work with JavaScript off, so this only reads
 * the two boxes. A saved value renders its canonical link, which parses back to
 * the same video.
 *
 * A required video posts while blank so the server can name the missing link
 * instead of reporting the whole field as absent. An optional one is dropped,
 * as are an untouched list row and an optional group the editor never opened —
 * keeping either would refuse the save for a field they never saw.
 */
const videoValue = (control: Element): unknown => {
  const url =
    control.querySelector<HTMLInputElement>("[data-video-url]")?.value ?? "";
  // The title is a textarea so a long one wraps; the stored value is one line.
  const title = singleLine(
    control.querySelector<HTMLTextAreaElement>("[data-video-title]")?.value ??
      "",
  ).trim();
  // An uploaded video is its id; while one is chosen the link box is hidden.
  // With uploads off, one already saved stays until a link replaces it.
  const id =
    inputIn(control, "[data-video-upload-id]") ||
    (!url.trim() && inputIn(control, "[data-video-kept-id]"));
  if (id) return { provider: "upload", id, title };
  if (url !== "" || title !== "") return { url, title };

  const optionalGroup = control.closest(".cms-field-group-optional");
  const keepEmpty =
    !control.classList.contains("cms-field-video-optional") &&
    !control.closest("[data-list-item-placeholder]") &&
    !(optionalGroup && !groupHasContent(optionalGroup, control));
  return keepEmpty ? { url: "", title: "" } : undefined;
};

const inputIn = (control: Element, selector: string): string =>
  control.querySelector<HTMLInputElement | HTMLSelectElement>(selector)
    ?.value ?? "";

/** A date or a pick from a fixed set: the control's string, or nothing. */
const stringValue = (control: Element, selector: string): string | undefined =>
  inputIn(control, selector) || undefined;

/**
 * A number input's value. Something the browser could not read as a number
 * is posted as the text, so the save is refused with the field named rather
 * than the field quietly saving as empty.
 */
const numberValue = (control: Element): number | string | undefined => {
  const raw = inputIn(control, "[data-number-input]").trim();
  if (raw === "") return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : raw;
};

const booleanValue = (control: Element): boolean =>
  control.querySelector<HTMLInputElement>("[data-boolean-input]")?.checked ===
  true;

/** A select: one value, or with `many` the ticked values in declared order. */
const selectValue = (control: Element): unknown =>
  control.hasAttribute("data-select-many")
    ? Array.from(
        control.querySelectorAll<HTMLInputElement>(
          "[data-select-option]:checked",
        ),
        (box) => box.value,
      )
    : stringValue(control, "[data-select-input]");

const listValue = (control: Element): unknown[] => {
  // `:scope >` so a nested list's items are not read as this list's own; a
  // plain descendant selector matches them too, and one list would swallow the
  // other's rows.
  const container = control.querySelector(":scope > [data-list-items]");
  if (!container) return [];

  const values: unknown[] = [];
  for (const item of Array.from(
    container.querySelectorAll(":scope > [data-list-item]"),
  )) {
    const inner = item.querySelector(":scope > [data-field]");
    if (!inner) continue;
    const value = readControl(inner);
    if (!isEmptyValue(value)) values.push(value);
  }
  return values;
};

const groupValue = (control: Element): Record<string, unknown> => {
  // `:scope >` for the same reason the list uses it: a group nested in this one
  // has its own `[data-group-fields]`, and a descendant selector would read its
  // children as this group's as well.
  const container = control.querySelector(":scope > [data-group-fields]");
  if (!container) return {};

  const content: Record<string, unknown> = {};
  for (const child of Array.from(
    container.querySelectorAll(":scope > [data-field]"),
  )) {
    const name = child.getAttribute("data-field-name");
    if (!name) continue;
    const value = readControl(child);
    // Empty children are left out rather than written as blanks, so a group
    // whose controls were all untouched collapses to `{}` at every depth and
    // `isEmptyValue` can recognise it as the empty row it is.
    if (!isEmptyValue(value)) content[name] = value;
  }
  return content;
};

const readControl = (control: Element): unknown => {
  switch (control.getAttribute("data-field-kind")) {
    case "text":
      return textValue(control);
    case "richText":
      return richTextValue(control);
    case "image":
      return imageValue(control);
    case "video":
      return videoValue(control);
    case "link":
      return linkValue(control);
    case "list":
      return listValue(control);
    case "group":
      return groupValue(control);
    case "date":
      return stringValue(control, "[data-date-input]");
    case "number":
      return numberValue(control);
    case "boolean":
      return booleanValue(control);
    case "select":
    case "tag":
      return selectValue(control);
    case "ref":
      return stringValue(control, "[data-ref-input]");
    default:
      return undefined;
  }
};

/**
 * Read the field controls in a scope into a block's content object.
 *
 * `excludeBlocks` is for the slot form, whose fields sit at the top level: a
 * page form's block fields would otherwise be read twice — once here and once
 * per block below.
 */
const readFieldsIn = (
  scope: Element,
  excludeBlocks: boolean,
): Record<string, unknown> => {
  const content: Record<string, unknown> = {};
  for (const control of Array.from(scope.querySelectorAll("[data-field]"))) {
    if (control.closest("[data-list-item]")) continue;
    // A group's children are `[data-field]` too, and `groupValue` has already
    // read them into the group's own object. Without this they would also land
    // at the top level under their own names — content the block's schema
    // rejects, from a form that looked right.
    if (control.closest("[data-group-fields]")) continue;
    if (excludeBlocks && control.closest("[data-cms-block]")) continue;
    const name = control.getAttribute("data-field-name");
    if (!name) continue;
    const value = readControl(control);
    if (value === undefined) continue;
    // An optional group the editor never filled in is absent, not `{}`: sent
    // empty it is present, and the save is refused for the required fields
    // inside a group they never opened. A required group stays, so the server
    // can name what is missing in it.
    if (
      control.classList.contains("cms-field-group-optional") &&
      isEmptyValue(value)
    ) {
      continue;
    }
    content[name] = value;
  }
  return content;
};

export const buildContent = (form: HTMLFormElement): Record<string, unknown> =>
  readFieldsIn(form, true);

/**
 * Read a page form into `{ blocks: [...] }`.
 *
 * One entry per `[data-cms-block]` the editor kept, in the order they appear.
 * A block with nothing in it — one added and left alone — is dropped rather
 * than saved as an empty block. A block the server flagged as unavailable has
 * no controls and no `data-field`s; it is skipped here and carried through by
 * the write layer, so a deploy's removed block is never lost by a save.
 */
export const buildPageContent = (
  form: HTMLFormElement,
): Record<string, unknown> =>
  withPageFields(form, { blocks: readPageBlocks(form).blocks });

/**
 * Add the page type's own fields, read from their Details section, when the
 * form has one. A page type without fields posts `{ blocks }` as it always did.
 */
const withPageFields = (
  form: HTMLFormElement,
  content: Record<string, unknown>,
): Record<string, unknown> => {
  const scope = form.querySelector("[data-cms-page-fields]");
  return scope ? { ...content, fields: readFieldsIn(scope, false) } : content;
};

const readPageBlocks = (
  form: HTMLFormElement,
): { blocks: Record<string, unknown>[]; dropped: string[] } => {
  const container = form.querySelector("[data-cms-page-content]");
  const list = container?.querySelector(":scope > [data-cms-blocks]");
  const blocks: Record<string, unknown>[] = [];
  const dropped: string[] = [];
  if (!list) return { blocks, dropped };

  for (const block of Array.from(
    list.querySelectorAll(":scope > [data-cms-block]"),
  )) {
    if (block.hasAttribute("data-block-unavailable")) continue;
    const type = block.getAttribute("data-block-type");
    if (!type) continue;
    const fields = readFieldsIn(block, false);
    const empty = Object.values(fields).every(
      (value) =>
        isEmptyValue(value) ||
        isEmptyLinkValue(value) ||
        isEmptyVideoValue(value),
    );
    // `page-editor.ts` counts the blocks a save keeps.
    block.toggleAttribute("data-block-empty", empty);
    if (empty) {
      dropped.push(type);
      continue;
    }
    blocks.push({ type, ...fields });
  }

  return { blocks, dropped };
};

// A heading button toggles: pressed on a line that is already that heading,
// it turns the line back into a paragraph. That is the only way back to body
// text, so the toolbar needs no separate paragraph button.
const toggleHeading = (tag: "h2" | "h3" | "h4"): void => {
  const current = document.queryCommandValue("formatBlock").toLowerCase();
  document.execCommand("formatBlock", false, current === tag ? "p" : tag);
};

const runRichTextCommand = (command: string, editor: HTMLElement): void => {
  editor.focus();
  if (command === "bold") document.execCommand("bold");
  else if (command === "italic") document.execCommand("italic");
  else if (command === "h2" || command === "h3" || command === "h4")
    toggleHeading(command);
  else if (command === "bulletList")
    document.execCommand("insertUnorderedList");
  else if (command === "orderedList") document.execCommand("insertOrderedList");
  else if (command === "link") {
    const href = window.prompt("Link URL");
    if (href) document.execCommand("createLink", false, href);
  }
};

/**
 * Link the editor's selected words to the file a toolbar's File menu names.
 * The anchor gets the stand-in address the serializer reads back as the id;
 * the menu goes back to its prompt so the same file can be picked again.
 */
const linkFile = (select: HTMLSelectElement): void => {
  const editor = select
    .closest("[data-rich-text-field]")
    ?.querySelector<HTMLElement>("[data-rich-text]");
  if (editor && select.value) {
    editor.focus();
    document.execCommand(
      "createLink",
      false,
      `${FILE_LINK_PREFIX}${select.value}`,
    );
  }
  select.value = "";
};

/** The first control a keyboard user lands on when focusing a list row. */
const FOCUSABLE = "input, select, textarea, button, [contenteditable], a[href]";

const firstControl = (row: Element | null): HTMLElement | null =>
  row ? row.querySelector<HTMLElement>(FOCUSABLE) : null;

/**
 * Run `change`, then slide each of `els` from where it was to where it now is
 * (measure, change, animate the difference back to zero): a swapped pair on
 * Up/Down, and what follows a removed row or block. Motion only: the DOM is
 * already final, so a save mid-slide reads the new content. Skipped when the
 * reader asked for less motion, and where `animate` is missing (the tests'
 * DOM).
 */
const slideFrom = (els: Element[], change: () => void): void => {
  const was = els.map((el) => el.getBoundingClientRect().top);
  change();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  els.forEach((el, i) => {
    const by = was[i] - el.getBoundingClientRect().top;
    if (by) {
      el.animate?.(
        [{ transform: `translateY(${by}px)` }, { transform: "none" }],
        { duration: 180, easing: "ease-out" },
      );
    }
  });
};

/**
 * Adding, moving or removing a row changes what a save would send but fires no
 * event of its own, so say so as a control would. The save bar, the preview
 * guard and a block's "Changed" badge listen for it.
 */
const announce = (el: Element | null | undefined): void => {
  el?.dispatchEvent(new Event("change", { bubbles: true }));
};

/**
 * Remove `el` at once, leaving a copy in its place that fades and then closes
 * its gap, so what was below moves up only as the space shrinks and nothing
 * overlaps. The real element is gone before the copy appears, so a save
 * mid-animation does not include it; the copy is inert, hidden from assistive
 * tech, and carries no id, `name` or `data-*` hook, so nothing reads, counts
 * or submits it. Skipped under reduced motion and where `animate` is missing
 * (the tests' DOM).
 */
const removeWithFade = (el: Element, remove: () => void): void => {
  const ghost = el.cloneNode(true) as HTMLElement;
  const height = el.getBoundingClientRect().height;
  const animate =
    "animate" in ghost &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (animate) el.before(ghost);
  remove();
  if (!animate) return;
  // A clone keeps inputs' values but not a select's current choice.
  const picks = el.querySelectorAll("select");
  ghost.querySelectorAll("select").forEach((select, i) => {
    select.value = picks[i]?.value ?? "";
  });
  for (const node of [ghost, ...Array.from(ghost.querySelectorAll("*"))]) {
    for (const { name } of Array.from(node.attributes)) {
      if (/^(id|name|data-.*)$/.test(name)) node.removeAttribute(name);
    }
  }
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    boxSizing: "border-box",
    overflow: "hidden",
    pointerEvents: "none",
  });
  const shut = {
    borderBottomWidth: "0px",
    borderTopWidth: "0px",
    height: "0px",
    marginBottom: "0px",
    marginTop: "0px",
    opacity: 0,
    paddingBottom: "0px",
    paddingTop: "0px",
  };
  ghost.animate(
    [
      { height: `${height}px`, opacity: 1 },
      { height: `${height}px`, offset: 0.4, opacity: 0 },
      shut,
    ],
    { duration: 300, easing: "ease-in-out" },
  ).onfinish = () => ghost.remove();
};

/** Real rows only: a removed row's fading copy is not one. */
const rowCount = (items: Element): number =>
  items.querySelectorAll(":scope > [data-list-item]").length;

/** The rows container and parsed maximum of a list element. */
const listRows = (list: Element): Element | null =>
  list.querySelector(":scope > [data-list-items]");

const listMax = (list: Element): number | null => {
  const max = Number.parseInt(list.getAttribute("data-max") ?? "", 10);
  return Number.isSafeInteger(max) ? max : null;
};

/** A list at its maximum can't take another row. */
const canAddRow = (list: Element, items: Element): boolean => {
  const max = listMax(list);
  return max === null || rowCount(items) < max;
};

/**
 * Keep the Add button's disabled state in step with the row count.
 *
 * The server renders it `aria-disabled` when the stored content is already at
 * the maximum; this covers every Add and Remove after that. It is a state, not
 * a `disabled` attribute, so the button stays focusable and clickable and the
 * guard in the click handler is what actually refuses the extra row — a
 * programmatic click ignores `aria-disabled` just as it ignores `disabled`.
 */
const syncListAdd = (list: Element, items?: Element | null): void => {
  const max = listMax(list);
  const container = items ?? listRows(list);
  const count = container ? rowCount(container) : 0;
  // A ref list's Add all is at its limit exactly when Add is.
  for (const add of Array.from(
    list.querySelectorAll(
      ":scope > [data-list-add], :scope > [data-list-add-all]",
    ),
  )) {
    if (max !== null && count >= max) add.setAttribute("aria-disabled", "true");
    else add.removeAttribute("aria-disabled");
  }
};

/**
 * Bring every list in a subtree — the element itself included — in step.
 *
 * A row or block is cloned from a `<template>`, and a list inside it was
 * rendered against the template's empty value. A nested list whose maximum is
 * one therefore arrives with a row and an enabled Add, so the clone has to be
 * re-synced rather than trusted.
 */
const syncListsIn = (root: Element | null): void => {
  if (!root) return;
  const lists = root.matches("[data-list]")
    ? [root, ...Array.from(root.querySelectorAll("[data-list]"))]
    : Array.from(root.querySelectorAll("[data-list]"));
  for (const list of lists) syncListAdd(list);
};

const blockAddToggle = (area: Element): HTMLButtonElement | null =>
  area.querySelector<HTMLButtonElement>("[data-block-add-toggle]");

const blockAddMenu = (area: Element): HTMLElement | null =>
  area.querySelector<HTMLElement>("[data-block-add-menu]");

/** The menu's items the editor can currently pick. */
const blockAddItems = (menu: Element): HTMLButtonElement[] =>
  Array.from(
    menu.querySelectorAll<HTMLButtonElement>("[data-block-add]"),
  ).filter((item) => !item.hidden);

const closeBlockAddMenu = (area: Element, returnFocus = false): void => {
  const menu = blockAddMenu(area);
  if (menu) menu.hidden = true;
  const toggle = blockAddToggle(area);
  toggle?.setAttribute("aria-expanded", "false");
  if (returnFocus) toggle?.focus();
};

/**
 * The bottom of a sticky bar across the top of the viewport, or 0 when none.
 *
 * At narrow widths the app nav is a sticky top bar. At wide widths it is a
 * full-height side rail: sticky, and starting at the top, but spanning a
 * column rather than the viewport — it is not over the content, so it must not
 * count as a floor, or the menu would open below at every width.
 */
const stickyTopBarBottom = (): number => {
  // `body.clientWidth` rather than `innerWidth`: with a classic scrollbar the
  // latter counts the gutter the bar does not cover.
  const viewport = document.body.clientWidth || window.innerWidth;
  for (const nav of Array.from(
    document.querySelectorAll('[data-component="nav"]'),
  )) {
    const rect = nav.getBoundingClientRect();
    const { position } = getComputedStyle(nav);
    if (
      (position === "sticky" || position === "fixed") &&
      rect.width >= viewport - 1
    ) {
      return rect.bottom;
    }
  }
  return 0;
};

/**
 * Open the menu on its first item.
 *
 * A type at its page-type maximum has been hidden by `syncBlockAdds`, so an
 * empty menu means nothing can be added: the toggle does nothing rather than
 * opening an empty panel.
 *
 * The menu opens upward unless the room between the sticky top bar and the
 * button is shorter than the menu itself, in which case `data-placement="below"`
 * drops it under the button instead. It is measured while un-hidden, but
 * before focus(): focusing the first item scrolls it into view, and it is the
 * room at the position the editor pressed from that matters.
 */
const openBlockAddMenu = (area: Element): void => {
  const menu = blockAddMenu(area);
  const toggle = blockAddToggle(area);
  if (!menu || !toggle) return;
  const items = blockAddItems(menu);
  if (items.length === 0) return;
  menu.hidden = false;
  const room = toggle.getBoundingClientRect().top - stickyTopBarBottom();
  if (room < menu.getBoundingClientRect().height) {
    menu.setAttribute("data-placement", "below");
  } else {
    menu.removeAttribute("data-placement");
  }
  toggle.setAttribute("aria-expanded", "true");
  items[0]?.focus();
};

const toggleBlockAddMenu = (area: Element): void => {
  if (blockAddToggle(area)?.getAttribute("aria-expanded") === "true") {
    closeBlockAddMenu(area);
  } else {
    openBlockAddMenu(area);
  }
};

/**
 * Keep the Add block menu in step with the blocks on the page.
 *
 * The server counts every stored block, so the count here is every
 * `[data-cms-block]` of the type except one marked removed. A type at its
 * page-type maximum is hidden rather than removed, because removing the last
 * block of that type has to bring it back. When no item is left the whole
 * control is hidden, so nothing explains a limit. The "no blocks yet" line
 * follows the list the same way, so a block added in this tab hides it before
 * anything is saved.
 */
const syncBlockAdds = (container: Element | null): void => {
  const list = container?.querySelector(":scope > [data-cms-blocks]");
  if (!container || !list) return;
  const blocks = Array.from(
    list.querySelectorAll(":scope > [data-cms-block]"),
  ).filter((block) => !block.hasAttribute("data-block-removed"));
  const empty = container.querySelector<HTMLElement>("[data-cms-blocks-empty]");
  if (empty) empty.hidden = blocks.length > 0;

  const area = container.querySelector<HTMLElement>("[data-block-add-area]");
  const menu = area ? blockAddMenu(area) : null;
  if (!area || !menu) return;

  let addable = 0;
  for (const item of Array.from(
    menu.querySelectorAll<HTMLElement>("[data-block-add]"),
  )) {
    const type = item.getAttribute("data-block-add");
    const maxText = item.getAttribute("data-block-max");
    const max = maxText === null ? null : Number.parseInt(maxText, 10);
    const count = blocks.filter(
      (block) => block.getAttribute("data-block-type") === type,
    ).length;
    const full = max !== null && Number.isSafeInteger(max) && count >= max;
    item.hidden = full;
    if (!full) addable += 1;
  }

  // An open menu must not outlive the item that had focus, and a control with
  // nothing left to offer is hidden entirely.
  if (addable === 0) closeBlockAddMenu(area);
  area.hidden = addable === 0;
};

/**
 * Record a flagged block's removal in the form's `removed_blocks` field.
 *
 * A flagged block has no field controls, so the client can't rebuild it into
 * the hidden `content` field; removing it has to be an explicit marker instead.
 * The index is the block's position in the revision the editor loaded — the
 * same index the server's carry-back uses to put an uneditable block back. The
 * block is hidden rather than detached so the marker stays with it until submit.
 */
const markBlockRemoved = (form: HTMLFormElement, block: Element): void => {
  const index = Number.parseInt(
    block.getAttribute("data-block-index") ?? "",
    10,
  );
  const hidden = form.querySelector<HTMLInputElement>("[data-cms-removed]");
  if (hidden && Number.isSafeInteger(index) && index >= 0) {
    const indexes = hidden.value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    if (!indexes.includes(String(index))) indexes.push(String(index));
    hidden.value = indexes.join(",");
  }
  block.setAttribute("data-block-removed", "");
  block.setAttribute("hidden", "");
};

/**
 * Wire the rich text toolbars and the repeatable lists through one delegated
 * listener on the form.
 *
 * A per-button or per-list listener only reaches the controls present when the
 * page loaded — the toolbar or nested list inside a row the editor just added
 * would have none, so its own buttons would do nothing. Delegation from the
 * form covers a control however deep it is cloned. Each button is resolved
 * against its nearest `[data-rich-text-field]`/`[data-list]`, and `:scope >`
 * keeps a nested list from answering for its parent's items, template or Add
 * button.
 */
const wireControls = (form: HTMLFormElement): void => {
  // A list whose stored content already sits at its maximum ships with Add
  // disabled; this brings every list in step before any interaction.
  for (const list of Array.from(form.querySelectorAll("[data-list]"))) {
    syncListAdd(list);
  }

  form.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const command = target.closest("[data-rich-command]");
    if (command) {
      event.preventDefault();
      const field = command.closest("[data-rich-text-field]");
      const editor = field?.querySelector<HTMLElement>("[data-rich-text]");
      if (editor) {
        runRichTextCommand(
          command.getAttribute("data-rich-command") ?? "",
          editor,
        );
      }
      return;
    }

    // A ref list's Add all: every record the picker offers that no row holds
    // yet, filling an empty row before adding one, up to the list's maximum.
    const addAll = target.closest("[data-list-add-all]");
    if (addAll) {
      event.preventDefault();
      const list = addAll.closest("[data-list]");
      const items = list && listRows(list);
      const template = list?.querySelector<HTMLTemplateElement>(
        ":scope > [data-list-template]",
      );
      if (!list || !items || !template) return;
      const pickers = () =>
        Array.from(
          items.querySelectorAll<HTMLSelectElement>(
            ":scope > [data-list-item] > [data-field] > [data-ref-input]",
          ),
        );
      const held = new Set(pickers().map((picker) => picker.value));
      for (const option of Array.from(
        template.content.querySelectorAll("option"),
      )) {
        if (!option.value || held.has(option.value)) continue;
        let picker = pickers().find((candidate) => !candidate.value);
        if (!picker) {
          if (!canAddRow(list, items)) break;
          items.append(template.content.cloneNode(true));
          picker = pickers().pop();
        }
        if (!picker) break;
        picker.value = option.value;
        // So the preview guard sees the form change, as a pick would.
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      }
      syncListAdd(list, items);
      return;
    }

    const add = target.closest("[data-list-add]");
    if (add) {
      event.preventDefault();
      const list = add.closest("[data-list]");
      if (!list) return;

      const items = listRows(list);
      const template = list.querySelector<HTMLTemplateElement>(
        ":scope > [data-list-template]",
      );
      if (!items || !template) return;

      // The button is aria-disabled at the maximum, but a programmatic click
      // ignores that, so the guard stays.
      if (!canAddRow(list, items)) return;
      items.append(template.content.cloneNode(true));
      syncListAdd(list, items);
      announce(list);
      const addedRow = items.lastElementChild;
      rescopeLinkRadios(addedRow);
      // A list nested inside the new row was cloned from an empty template, so
      // its own Add state has to be recomputed against the rows it now holds.
      syncListsIn(addedRow);
      // A long text field arrives at its rendered three rows; size it now so
      // the first character typed does not jump the box.
      growTextAreasIn(addedRow);
      firstControl(addedRow)?.focus();
      return;
    }

    const toggle = target.closest("[data-block-add-toggle]");
    if (toggle) {
      event.preventDefault();
      const area = toggle.closest("[data-block-add-area]");
      if (area) toggleBlockAddMenu(area);
      return;
    }

    const addBlock = target.closest("[data-block-add]");
    if (addBlock) {
      event.preventDefault();
      const container = addBlock.closest("[data-cms-page-content]");
      const list = container?.querySelector(":scope > [data-cms-blocks]");
      const type = addBlock.getAttribute("data-block-add");
      if (!container || !list || !type) return;
      // A type at its maximum is hidden from the menu, but a programmatic
      // click ignores `hidden` as it did `aria-disabled`, so the guard stays.
      if (addBlock.hasAttribute("hidden")) return;

      // Matched by attribute rather than a selector: the block name could
      // contain a character a CSS selector would read as syntax, and iterating
      // a handful of templates costs nothing.
      const template = Array.from(
        container.querySelectorAll<HTMLTemplateElement>(
          "template[data-cms-block-template]",
        ),
      ).find((candidate) => candidate.getAttribute("data-block-type") === type);
      if (!template) return;

      list.append(template.content.cloneNode(true));
      const added = list.lastElementChild;
      announce(list);
      rescopeLinkRadios(added);
      // Lists inside the cloned block were rendered against an empty value; a
      // nested list already holding the template's one row, at max one, arrives
      // with an enabled Add.
      syncListsIn(added);
      growTextAreasIn(added);
      // The picked type may now be at its maximum: close the menu and drop it
      // from the list before focus moves into the new block.
      const area = addBlock.closest("[data-block-add-area]");
      if (area) closeBlockAddMenu(area);
      syncBlockAdds(container);
      firstControl(added)?.focus();
      return;
    }

    const removeBlock = target.closest("[data-block-remove]");
    if (removeBlock) {
      event.preventDefault();
      const block = removeBlock.closest("[data-cms-block]");
      if (!block) return;
      const pageContent = block.closest("[data-cms-page-content]");
      // A flagged block is uneditable, so its removal is recorded as a marker
      // rather than by serializing it; everything else is simply detached.
      removeWithFade(block, () => {
        if (block.hasAttribute("data-block-unavailable")) {
          markBlockRemoved(form, block);
        } else {
          block.remove();
        }
      });
      syncBlockAdds(pageContent);
      announce(pageContent);
      return;
    }

    // A block or a list row moves by moving its neighbour around it, so it —
    // and the button the editor pressed — never leaves the document and keeps
    // focus for the next press.
    const move = target.closest(
      "[data-block-up], [data-block-down], [data-list-up], [data-list-down]",
    );
    if (move) {
      event.preventDefault();
      const up = move.matches("[data-block-up], [data-list-up]");
      const isRow = move.matches("[data-list-up], [data-list-down]");
      const item = move.closest(
        isRow ? "[data-list-item]" : "[data-cms-block]",
      );
      const other = up
        ? item?.previousElementSibling
        : item?.nextElementSibling;
      if (!item || !other) return;
      slideFrom([item, other], () =>
        up ? item.after(other) : item.before(other),
      );
      // A block isn't marked changed for having moved, so its list says it.
      announce(item.parentElement);
      if (!isRow) move.scrollIntoView({ block: "nearest" });
      return;
    }

    const remove = target.closest("[data-list-remove]");
    if (!remove) return;
    event.preventDefault();

    const item = remove.closest("[data-list-item]");
    if (!item) return;
    const list = item.closest("[data-list]");

    // Where focus goes once the row is gone: the first control of the next row,
    // else the previous row, else the list's Add button. Reading the siblings
    // before the removal is what makes "next" and "previous" mean the rows
    // around it rather than nothing (the row is detached afterwards).
    const next = item.nextElementSibling;
    const previous = item.previousElementSibling;
    removeWithFade(item, () => item.remove());
    if (list) syncListAdd(list);
    announce(list);

    const nextFocus: HTMLElement | null | undefined =
      firstControl(next) ??
      firstControl(previous) ??
      // `:scope >` avoids a nested list's Add button.
      list?.querySelector<HTMLElement>(":scope > [data-list-add]");
    nextFocus?.focus();
  });

  // The menu's own keys. Enter and Space are handled here rather than left to
  // the browser's button activation, because canceling the keydown is what
  // keeps a real Enter from also firing the native click and adding twice.
  form.addEventListener("keydown", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const area = target.closest("[data-block-add-area]");
    if (!area) return;
    const button = target.closest<HTMLElement>(
      "[data-block-add-toggle], [data-block-add]",
    );
    if (button && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      button.click();
      return;
    }

    const menu = blockAddMenu(area);
    if (!menu || menu.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeBlockAddMenu(area, true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const item = target.closest("[data-block-add]");
    if (!item) return;
    const items = blockAddItems(menu);
    const index = items.indexOf(item as HTMLButtonElement);
    if (index === -1) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    items[(index + step + items.length) % items.length]?.focus();
  });
};

/**
 * Close an open Add block menu when the click lands outside its control.
 *
 * One listener for the document rather than one per form: `init` runs again
 * after any markup replacement, and a per-form listener would pile up. A click
 * on the toggle or an item is inside the control, so the form's own handler
 * has already done its work by the time this runs.
 */
let outsideClickWired = false;
const wireOutsideClick = (): void => {
  if (outsideClickWired) return;
  outsideClickWired = true;
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    for (const menu of Array.from(
      document.querySelectorAll<HTMLElement>(
        "[data-block-add-menu]:not([hidden])",
      ),
    )) {
      const area = menu.closest("[data-block-add-area]");
      if (area && !area.contains(target)) closeBlockAddMenu(area);
    }
  });
};

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** A hidden focal input's value as a fraction, defaulting to the centre. */
const readFraction = (input: HTMLInputElement): number => {
  const value = Number(input.value);
  return Number.isFinite(value) ? clamp01(value) : 0.5;
};

/**
 * Wire the focal-point picker on a media detail form.
 *
 * The picture is a click target and a keyboard one (arrows nudge by one percent,
 * Shift by ten): both only move the marker and the three previews, and write the
 * fraction into the form's hidden `focal_x`/`focal_y` inputs. No markup is built
 * and nothing is fetched — the server already rendered every element, and with
 * JavaScript off the inputs keep whatever was last saved.
 */
const wireFocalPoint = (form: HTMLFormElement): void => {
  const picker = form.querySelector<HTMLElement>("[data-focal-picker]");
  const xInput = form.querySelector<HTMLInputElement>("[data-focal-x]");
  const yInput = form.querySelector<HTMLInputElement>("[data-focal-y]");
  if (!picker || !xInput || !yInput) return;

  const marker = form.querySelector<HTMLElement>("[data-focal-marker]");
  const previews = Array.from(
    form.querySelectorAll<HTMLElement>("[data-focal-preview]"),
  );

  const apply = (x: number, y: number): void => {
    const roundedX = Math.round(x * 1000) / 1000;
    const roundedY = Math.round(y * 1000) / 1000;
    xInput.value = String(roundedX);
    yInput.value = String(roundedY);
    if (marker) {
      marker.style.left = `${roundedX * 100}%`;
      marker.style.top = `${roundedY * 100}%`;
    }
    const position = `${roundedX * 100}% ${roundedY * 100}%`;
    for (const preview of previews) preview.style.objectPosition = position;
  };

  picker.addEventListener("click", (event) => {
    // A keyboard "click" on the button — Enter or Space — arrives with no
    // pointer coordinates (`detail === 0`, clientX/Y both 0), which would set
    // the focal point to the top-left. Only a real pointer press moves it.
    if (event.detail === 0) return;
    const rect = picker.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    apply(
      clamp01((event.clientX - rect.left) / rect.width),
      clamp01((event.clientY - rect.top) / rect.height),
    );
  });

  picker.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 0.1 : 0.01;
    let x = readFraction(xInput);
    let y = readFraction(yInput);

    if (event.key === "ArrowLeft") x = clamp01(x - step);
    else if (event.key === "ArrowRight") x = clamp01(x + step);
    else if (event.key === "ArrowUp") y = clamp01(y - step);
    else if (event.key === "ArrowDown") y = clamp01(y + step);
    else return;

    event.preventDefault();
    apply(x, y);
  });
};

/**
 * Shows the "Publishing moves this page" line while the URL input differs from
 * the live one, and names the typed URL in it as the editor types.
 */
const wireUrlMove = (form: HTMLFormElement): void => {
  const input = form.querySelector<HTMLInputElement>("[data-url-live]");
  const line = form.querySelector<HTMLElement>("[data-url-move]");
  if (!input || !line) return;
  const to = form.querySelector<HTMLElement>("[data-url-move-to]");
  // The server's own spelling of a path (leading slash, no doubled or trailing
  // slashes), so `/about/` doesn't claim a move the save won't make.
  const update = (): void => {
    const value = input.value.trim();
    const typed = `/${value}`.replace(/\/{2,}/g, "/");
    const url = typed.replace(/\/$/, "") || "/";
    // An emptied field is not a move to the root: the server refuses "" before
    // it ever gets that far, so the line stays hidden.
    line.hidden = value === "" || url === input.dataset.urlLive;
    if (to) to.textContent = url;
  };
  input.addEventListener("input", update);
  update();
};

/** The width each grown box was measured at, so a height change alone is ignored. */
const grownWidths = new WeakMap<HTMLTextAreaElement, number>();

/** One resize observer per form, so a box cloned into it is watched too. */
const areaObservers = new WeakMap<Element, ResizeObserver>();

/**
 * Size a long text field's box to the text in it.
 *
 * The `cms-textarea-grown` class is added only here, after the box has been
 * measured, because the stylesheet hangs `overflow: hidden` and the dropped
 * resize handle on it: with JavaScript off the class never arrives and the
 * textarea keeps its scrollbar, so stored long text is never clipped.
 */
const growTextArea = (area: HTMLTextAreaElement): void => {
  // A box in a hidden section (a collapsed <details>, a hidden panel) has no
  // layout box, so every measurement is zero: growing it there would pin it to
  // no height with no scrollbar. Leave it alone; the resize observer below
  // grows it once it is shown and gets a width.
  if (area.getClientRects().length === 0) return;
  grownWidths.set(area, area.clientWidth);
  area.classList.add("cms-textarea-grown");
  area.style.height = "auto";
  // The controls are `box-sizing: border-box`, and `scrollHeight` excludes the
  // border: without it the last couple of pixels of a descender are clipped.
  area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`;
};

/** Grow every long text field in a subtree, e.g. a row or block just cloned. */
const growTextAreasIn = (root: ParentNode | null): void => {
  if (!root) return;
  const form = root instanceof Element ? root.closest("form") : null;
  const observer = form === null ? undefined : areaObservers.get(form);
  for (const area of Array.from(
    root.querySelectorAll<HTMLTextAreaElement>("textarea[data-text-input]"),
  )) {
    growTextArea(area);
    observer?.observe(area);
  }
};

/**
 * Wire the long text fields: grow on first paint and while typing, and keep
 * Enter from adding a break — the field stores one plain line.
 *
 * The box is sized in pixels, and text re-wraps to more lines when its column
 * narrows (the window resized, a phone rotated, a web font loaded), so the
 * observer re-grows it whenever its width changes. A width change is also what
 * a `<details>` opening produces, which is how a box that arrived with no
 * layout box gets grown.
 */
const wireTextAreas = (form: HTMLFormElement): void => {
  if (typeof ResizeObserver !== "undefined") {
    areaObservers.set(
      form,
      new ResizeObserver((entries) => {
        for (const { target } of entries) {
          const area = target as HTMLTextAreaElement;
          if (area.clientWidth !== grownWidths.get(area)) growTextArea(area);
        }
      }),
    );
  }
  growTextAreasIn(form);

  form.addEventListener("input", (event) => {
    const target = event.target;
    if (
      target instanceof HTMLTextAreaElement &&
      target.hasAttribute("data-text-input")
    ) {
      growTextArea(target);
    }
  });

  form.addEventListener("keydown", (event) => {
    const target = event.target;
    // `isComposing` lets Enter commit an IME composition rather than swallow it.
    if (
      event.key === "Enter" &&
      !event.isComposing &&
      target instanceof HTMLTextAreaElement &&
      target.hasAttribute("data-text-input")
    ) {
      event.preventDefault();
    }
  });
};

/**
 * A live "n / max" count under a length-limited text input or textarea.
 *
 * The control has no `maxlength`, so a long paste is kept rather than silently
 * cut; past the limit the server's own "Use N characters or fewer." line is
 * shown (the server renders it hidden) and the control is marked invalid.
 */
const wireCharCount = (form: HTMLFormElement): void => {
  // Delegated, so a text field in a list row or block added later is counted too.
  form.addEventListener("input", (event) => {
    const input = event.target;
    if (
      !(input instanceof HTMLInputElement) &&
      !(input instanceof HTMLTextAreaElement)
    )
      return;
    if (!input.hasAttribute("data-text-input")) return;
    const field = input.closest<HTMLElement>("[data-field]");
    const count = field?.querySelector<HTMLElement>("[data-char-count]");
    if (!field || !count) return;
    const max = Number(count.dataset.charMax);
    // Count what the save will store, not the raw box: a pasted run of breaks
    // is one space there, so the live over-limit state agrees with the server.
    const length = (
      input instanceof HTMLTextAreaElement
        ? singleLine(input.value)
        : input.value
    ).length;
    count.textContent = `${length} / ${max}`;
    count.classList.toggle("cms-char-count-over", length > max);
    const over = field.querySelector<HTMLElement>("[data-char-over]");
    if (over) over.hidden = length <= max;
    if (length > max) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  });
};

/**
 * Clear a field's server-rendered error as soon as the editor fixes its value.
 *
 * A refused save re-renders the offending control with `aria-invalid` and the
 * server's message under it. Nothing reloads as the editor types, so without
 * this the red stayed on a field that was now right. The error list belongs to
 * the control group the change landed in — a link's button text, its hover text
 * and its destination each carry their own — so fixing one leaves the other
 * fields' errors alone.
 *
 * A length error waits until the count is back within the limit: typing from
 * one character over to two over has not fixed it, and the counter's own
 * over-limit state is the honest warning until it is. Once it is within, the
 * server's message goes and the counter takes over again if the editor passes
 * the limit once more.
 */
const wireFieldErrors = (form: HTMLFormElement): void => {
  form.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    // A link or a video is one field with more than one error list; the
    // nearest wrapping part is the one the editor changed. A link's type
    // switch group has no list of its own, so flipping it clears nothing.
    const part = target.closest(
      ".cms-link-text, .cms-link-title, .cms-link-destination, .cms-link-destination-group, .cms-video-part",
    );
    // A block image field's picker is a `.cms-field` inside the field it
    // belongs to, so the field wins; a page setting's picker is its own field.
    const scope =
      part ?? target.closest("[data-field]") ?? target.closest(".cms-field");
    if (!scope) return;

    // A group or a list is a `[data-field]` whose children are fields of their
    // own. Only the elements this scope owns — the ones whose nearest field is
    // the scope itself — belong to the change; a nested child's error is the
    // child's, and editing a sibling must leave it alone. A link part is not a
    // field of its own, so it keeps looking at everything inside it.
    const owns = (element: Element): boolean =>
      !scope.matches("[data-field]") ||
      (element.closest("[data-field]") ?? element.closest(".cms-field")) ===
        scope;
    const within = <E extends Element>(selector: string): E[] =>
      Array.from(scope.querySelectorAll<E>(selector)).filter(owns);

    const input = within<HTMLInputElement | HTMLTextAreaElement>(
      "[data-text-input]",
    )[0];
    const count = within<HTMLElement>("[data-char-count]")[0];
    const max = Number(count?.dataset.charMax);
    if (input && Number.isSafeInteger(max)) {
      // The same string the save stores and the live counter shows.
      const length = (
        input instanceof HTMLTextAreaElement
          ? singleLine(input.value)
          : input.value
      ).length;
      if (length > max) return;
    }

    // The counter's own over-limit line is a `.cms-field-errors` too, and the
    // server does not render it beside a server error — so this clears the
    // server's list even after the count has already dropped `aria-invalid`.
    const errors = within(".cms-field-errors:not([data-char-over])");
    const invalid = scope.hasAttribute("aria-invalid") ? [scope] : [];
    invalid.push(...within("[aria-invalid]"));
    if (errors.length === 0 && invalid.length === 0) return;
    for (const error of errors) error.remove();
    for (const control of invalid) control.removeAttribute("aria-invalid");
  });
};

/**
 * A search box over a long select (a ref's records, a link's pages): the
 * server renders the options twice, as the select the form saves and as a
 * hidden list beside a search box, both inside a `data-pick` wrapper. Marking
 * the form swaps them (the CSS reads `data-pick-search-on`), which covers rows
 * cloned from a template as well. Typing filters the list; a pick writes the
 * select and fires its `change`, so the error clearing and the preview guard
 * see it as they see a pick in the dropdown, and `change` on the select (Add
 * all, a pick) puts its label back in the box. Without JavaScript the select
 * stays.
 */
let pickIdCount = 0;

const foldText = (text: string | null): string =>
  (text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

interface PickParts {
  select: HTMLSelectElement;
  input: HTMLInputElement;
  list: HTMLElement;
  options: HTMLElement[];
}

/** The search box `target` is in or beside, with its select and records. */
const pickParts = (target: EventTarget | null): PickParts | null => {
  const field =
    target instanceof Element ? target.closest("[data-pick]") : null;
  const select = field?.querySelector<HTMLSelectElement>(":scope > select");
  const input = field?.querySelector<HTMLInputElement>("[data-pick-query]");
  const list = field?.querySelector<HTMLElement>("[data-pick-options]");
  if (!select || !input || !list) return null;
  return {
    select,
    input,
    list,
    options: Array.from(list.querySelectorAll<HTMLElement>("[data-value]")),
  };
};

const setPickActive = (parts: PickParts, option?: HTMLElement): void => {
  for (const each of parts.options)
    each.toggleAttribute("data-active", each === option);
  if (option) {
    option.id ||= `cms-pick-${++pickIdCount}`;
    option.scrollIntoView({ block: "nearest" });
    parts.input.setAttribute("aria-activedescendant", option.id);
  } else parts.input.removeAttribute("aria-activedescendant");
};

/** Open the list on the records matching `query`, the first one active. */
const showPicks = (parts: PickParts, query: string): void => {
  const wanted = foldText(query);
  for (const option of parts.options)
    option.hidden = !foldText(option.textContent).includes(wanted);
  const first = parts.options.find((option) => !option.hidden);
  const none = parts.list.querySelector<HTMLElement>("[data-pick-none]");
  if (none) none.hidden = !!first;
  parts.list.id ||= `cms-pick-${++pickIdCount}`;
  parts.input.setAttribute("aria-controls", parts.list.id);
  parts.list.hidden = false;
  parts.input.setAttribute("aria-expanded", "true");
  setPickActive(parts, first);
};

/** Close the list, the box showing the select's pick (or nothing). */
const closePicks = (parts: PickParts): void => {
  const { select, input } = parts;
  parts.list.hidden = true;
  input.setAttribute("aria-expanded", "false");
  setPickActive(parts);
  for (const option of parts.options)
    option.setAttribute(
      "aria-selected",
      String(option.dataset.value === select.value),
    );
  input.value = select.value ? (select.selectedOptions[0]?.text ?? "") : "";
};

const choosePick = (parts: PickParts, value = ""): void => {
  if (parts.select.value !== value) {
    parts.select.value = value;
    // Bubbles to the listener below, which closes the list.
    parts.select.dispatchEvent(new Event("change", { bubbles: true }));
  } else closePicks(parts);
};

const wirePickSearch = (form: HTMLFormElement): void => {
  if (!form.querySelector("[data-pick-search]")) return;
  form.toggleAttribute("data-pick-search-on", true);
  const fromBox = (event: Event): PickParts | null =>
    event.target instanceof HTMLElement &&
    event.target.matches("[data-pick-query]")
      ? pickParts(event.target)
      : null;

  form.addEventListener("change", (event) => {
    const parts =
      event.target instanceof HTMLSelectElement && pickParts(event.target);
    if (parts) closePicks(parts);
  });
  form.addEventListener("focusin", (event) => {
    fromBox(event)?.input.select();
  });
  form.addEventListener("focusout", (event) => {
    const parts = fromBox(event);
    // Emptying the box and leaving it clears the pick, as "Choose…" would.
    if (parts)
      choosePick(parts, parts.input.value.trim() ? parts.select.value : "");
  });
  form.addEventListener("input", (event) => {
    const parts = fromBox(event);
    if (parts) showPicks(parts, parts.input.value);
  });
  // The pointer picks on click; mousedown is held so the box keeps focus.
  form.addEventListener("mousedown", (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-pick-options]")
    )
      event.preventDefault();
  });
  form.addEventListener("click", (event) => {
    const option =
      event.target instanceof Element &&
      event.target.closest<HTMLElement>("[data-value]");
    const parts = pickParts(event.target);
    if (option && parts) choosePick(parts, option.dataset.value);
    else if (parts && fromBox(event) && parts.list.hidden) showPicks(parts, "");
  });
  form.addEventListener("keydown", (event) => {
    const parts = fromBox(event);
    if (!parts) return;
    const { key } = event;
    const shown = parts.options.filter((option) => !option.hidden);
    const active = shown.find((option) => option.hasAttribute("data-active"));
    const open = !parts.list.hidden;
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      // Opening shows every record: the box still holds the current pick.
      if (!open) return showPicks(parts, "");
      const at = active ? shown.indexOf(active) : -1;
      const next = at + (key === "ArrowDown" ? 1 : -1);
      setPickActive(
        parts,
        shown[Math.min(shown.length - 1, Math.max(0, next))],
      );
    } else if (key === "Enter") {
      // Enter in a text box would submit the form; here it picks.
      event.preventDefault();
      if (open && active) choosePick(parts, active.dataset.value);
      else if (!parts.input.value.trim()) choosePick(parts);
    } else if (key === "Escape" && open) {
      event.preventDefault();
      closePicks(parts);
    }
  });
};

const wireForm = (form: HTMLFormElement): void => {
  wireControls(form);
  form.addEventListener("change", (event) => {
    if (
      event.target instanceof HTMLSelectElement &&
      event.target.matches("[data-rich-file]")
    )
      linkFile(event.target);
  });
  wireFocalPoint(form);
  wireUrlMove(form);
  wireCharCount(form);
  wireFieldErrors(form);
  wireTextAreas(form);
  wirePickSearch(form);

  form.addEventListener("submit", () => {
    const hidden = form.querySelector<HTMLInputElement>("[data-cms-content]");
    if (!hidden) return;
    // A page form's content is `{ blocks: [...] }`; a slot form's is its fields.
    if (form.querySelector("[data-cms-page-content]")) {
      const { blocks, dropped } = readPageBlocks(form);
      hidden.value = JSON.stringify(withPageFields(form, { blocks }));
      // Tell the server which empty blocks were left out, so it can say so.
      const droppedField =
        form.querySelector<HTMLInputElement>("[data-cms-dropped]");
      if (droppedField) droppedField.value = dropped.join(",");
    } else {
      hidden.value = JSON.stringify(buildContent(form));
    }
  });
};

export const init = (): void => {
  wireOutsideClick();
  for (const form of Array.from(
    document.querySelectorAll<HTMLFormElement>("[data-cms-form]"),
  )) {
    wireForm(form);
    syncBlockAdds(form.querySelector("[data-cms-page-content]"));
  }
};

init();
