// The save bar's state once an editor starts typing: it says "Unsaved
// changes", Save draft becomes the main button and Publish goes off, because
// Publish posts the last *saved* revision and would leave what is on screen
// behind. Saving is a navigation, so nothing here has to be undone.
//
// Presentation only. Without JavaScript the bar keeps what the server
// rendered, which describes the saved revisions.

/** Presses that change what would be saved without an `input` or `change`. */
const STRUCTURE = [
  "[data-block-add]",
  "[data-block-up]",
  "[data-block-down]",
  "[data-block-remove]",
  "[data-list-add]",
  "[data-list-up]",
  "[data-list-down]",
  "[data-list-remove]",
].join(",");

export const init = (): (() => void) => {
  const bar = document.querySelector<HTMLElement>("[data-save-bar]");
  const form = document.getElementById(bar?.dataset.saveBar ?? "");
  const status = bar?.querySelector<HTMLElement>("[data-save-status]");
  if (!form || !status) return () => {};

  const markUnsaved = () => {
    stop();
    status.textContent = status.dataset.saveStatus ?? "";
    bar
      ?.querySelector("[data-save-submit]")
      ?.classList.replace("btn-secondary", "btn-primary");
    const publish = bar?.querySelector<HTMLButtonElement>(
      "[data-publish-submit]",
    );
    if (!publish) return;
    publish.classList.replace("btn-primary", "btn-secondary");
    publish.disabled = true;
    publish.setAttribute("aria-describedby", status.id);
  };

  // Typing in a search box over a select changes nothing until a record is
  // picked, and the pick arrives as a `change` on its select.
  const onInput = ({ target }: Event) => {
    if (target instanceof Element && target.matches("[data-pick-query]")) {
      return;
    }
    markUnsaved();
  };
  const onClick = ({ target }: Event) => {
    if (target instanceof Element && target.closest(STRUCTURE)) markUnsaved();
  };
  const stop = () => {
    form.removeEventListener("input", onInput);
    form.removeEventListener("change", onInput);
    form.removeEventListener("click", onClick);
  };

  form.addEventListener("input", onInput);
  form.addEventListener("change", onInput);
  form.addEventListener("click", onClick);
  return stop;
};
