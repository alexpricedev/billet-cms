// A menu's items fold to one line each: keep the line
// saying what the row holds as the editor types, so a row closed again doesn't
// show the words it had when the page loaded. Opening and closing is the
// browser's own <details>, and works without this. A page's blocks fold the
// same way; `page-editor.ts` looks after those.
import { menuItemGoes, menuItemTitle } from "@shared/menu-summary";

const setText = (row: Element, selector: string, text: string) => {
  const element = row.querySelector(selector);
  if (element) element.textContent = text;
};

const updateMenuItem = (row: Element) => {
  const field = (name: string) =>
    row.querySelector<HTMLInputElement>(`[name$=".${name}"]`);
  const kind =
    row.querySelector<HTMLInputElement>('[name$=".kind"]:checked')?.value ?? "";
  const option = row.querySelector<HTMLSelectElement>(
    `select[name$=".${kind}"]`,
  )?.selectedOptions[0];
  // A link to something deleted has an option with no name of its own.
  const chosen = option?.value ? (option.textContent ?? "") : "";
  const parts = {
    kind,
    label: field("label")?.value ?? "",
    targetName: option?.dataset.name ?? chosen,
    target:
      kind === "url"
        ? (field("url")?.value ?? "")
        : (option?.dataset.target ?? chosen),
    newTab: field("new_tab")?.checked ?? false,
  };
  setText(row, "[data-fold-title]", menuItemTitle(parts));
  setText(row, "[data-fold-meta]", menuItemGoes(parts));
  // The empty Text box shows the words the site would use.
  const label = field("label");
  if (label) label.placeholder = kind === "url" ? "" : parts.targetName;
};

export const init = (): (() => void) => {
  const update = ({ target }: Event) => {
    if (!(target instanceof Element)) return;
    const item = target.closest("[data-menu-item]");
    if (item) updateMenuItem(item);
  };
  document.addEventListener("input", update);
  document.addEventListener("change", update);
  return () => {
    document.removeEventListener("input", update);
    document.removeEventListener("change", update);
  };
};
