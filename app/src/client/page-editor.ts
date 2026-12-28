// The page editor's own presentation: its blocks fold to one line, and beside
// them sits a preview of the page as a search result. Loaded on that page only.
//
// Opening and closing a block is the browser's own <details>, and the phone's
// Content / Settings switch is a pair of radios, so both work without this.
// What is here keeps a folded block's line and the search preview saying what
// has been typed, and opens whatever hides something the editor is sent to.
// `cms-form.ts` adds, moves, removes and saves the blocks.
import { descriptionNote, descriptionPreview } from "@shared/search-preview";

const BLOCK = "[data-cms-block]";
/** Rows of a list repeat, so their words don't stand for the block. */
const BLOCK_TEXT =
  '[data-field-kind="text"] [data-text-input], [data-rich-text]';

/** Long enough to fill the line; the stylesheet cuts it to fit. */
const WORDS_LENGTH = 80;

const updateBlock = (block: Element) => {
  let words = "";
  for (const field of Array.from(
    block.querySelectorAll<HTMLElement>(BLOCK_TEXT),
  )) {
    if (field.closest("[data-list]")) continue;
    const text =
      field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
        ? field.value
        : // biome-ignore lint/performance/useDomNodeTextContent: textContent runs two paragraphs together
          field.innerText;
    words = text.replace(/\s+/g, " ").trim();
    if (words) break;
  }
  const line = block.querySelector("[data-fold-meta]");
  if (line) line.textContent = words.slice(0, WORDS_LENGTH);
  const badge = block.querySelector<HTMLElement>("[data-fold-badge]");
  if (badge) badge.hidden = false;
};

/** The blocks as they would be saved, in order. */
const blocks = () =>
  Array.from(
    document.querySelectorAll(`${BLOCK}:not([data-block-removed])`),
  ).map((block) => block.querySelector("details"));

/** Open whatever hides `target`: its block, or the phone's other panel. */
const reveal = (target: Element) => {
  let row = target.closest("details");
  // A link to a block names its card, which the <details> is inside.
  if (!row && target.matches(BLOCK)) row = target.querySelector("details");
  while (row) {
    row.open = true;
    row = row.parentElement?.closest("details") ?? null;
  }
  const panel = target.closest<HTMLElement>("[data-panel]")?.dataset.panel;
  const choice = document.querySelector<HTMLInputElement>(
    `[data-panel-switch] [value="${panel}"]`,
  );
  if (choice) choice.checked = true;
};

/** Write one of the settings into the search preview beside it. */
const updateSearchPreview = (
  form: HTMLFormElement,
  { name, value }: HTMLInputElement | HTMLTextAreaElement,
) => {
  const write = (selector: string, text: string) => {
    const element = form.querySelector(selector);
    if (element) element.textContent = text;
  };
  if (name === "title") write("[data-search-title]", value);
  if (name === "url") write("[data-search-url]", value.trim());
  if (name === "seoDescription") {
    write("[data-search-description]", descriptionPreview(value));
    write("#seoDescription-help", descriptionNote(value));
  }
};

export const init = (): (() => void) => {
  const form = document.querySelector<HTMLFormElement>("#cms-page-form");
  if (!form) return () => {};
  const all = form.querySelector<HTMLButtonElement>("[data-fold-all]");
  const openField = form.querySelector<HTMLInputElement>("[data-open-blocks]");
  const allOpen = () => blocks().every((row) => row?.open);

  const syncAll = () => {
    if (!all) return;
    all.hidden = blocks().length < 2;
    all.textContent = allOpen() ? "Fold all" : "Open all";
  };

  const onInput = ({ target }: Event) => {
    if (!(target instanceof Element)) return;
    const block = target.closest(BLOCK);
    // A search box over a select changes nothing until a record is picked.
    if (block && !target.matches("[data-pick-query]")) updateBlock(block);
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement
    ) {
      updateSearchPreview(form, target);
    }
  };

  const onClick = ({ target }: Event) => {
    if (!(target instanceof Element)) return;
    // The error banner's links go to a control that may be folded away.
    const id = target.closest('a[href^="#"]')?.getAttribute("href")?.slice(1);
    const linked = id ? document.getElementById(id) : null;
    if (linked) reveal(linked);
    if (all?.contains(target)) {
      const open = !allOpen();
      for (const row of blocks()) if (row) row.open = open;
    }
    syncAll();
  };

  // The browser refuses to save a half-typed number or date, and can't show
  // its message on a control that is folded away.
  const onInvalid = ({ target }: Event) => {
    if (target instanceof Element) reveal(target);
  };

  // The save comes back to the same open blocks. `cms-form.ts` is loaded first,
  // so by now it has marked the empty blocks it leaves out of the save.
  const onSubmit = () => {
    const open = blocks()
      .filter((row) => !row?.closest(`${BLOCK}[data-block-empty]`))
      .flatMap((row, index) => (row?.open ? [index] : []));
    if (openField) openField.value = open.join(",") || "none";
  };

  syncAll();
  form.addEventListener("input", onInput);
  form.addEventListener("change", onInput);
  form.addEventListener("submit", onSubmit);
  document.addEventListener("click", onClick);
  // Neither bubbles.
  form.addEventListener("toggle", syncAll, true);
  form.addEventListener("invalid", onInvalid, true);
  return () => {
    form.removeEventListener("input", onInput);
    form.removeEventListener("change", onInput);
    form.removeEventListener("submit", onSubmit);
    document.removeEventListener("click", onClick);
    form.removeEventListener("toggle", syncAll, true);
    form.removeEventListener("invalid", onInvalid, true);
  };
};

init();
