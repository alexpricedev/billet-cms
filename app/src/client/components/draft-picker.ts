// Selecting drafts on the Drafts page: the count in the bar, Select all on each
// group, and Clear. Tier 3 — presentation over rows already rendered. The
// checkboxes are the browser's to submit, so nothing here knows which drafts
// are ticked, only how many. Without JavaScript the bar always shows and Select
// all doesn't exist; ticking and publishing work the same.
import * as ui from "@client/reactive";

const GROUP = "[data-draft-group]";

export const draftPicker = ui.defineComponent("draft-picker", (root) => {
  const boxes = (scope: Element = root) =>
    Array.from(
      scope.querySelectorAll<HTMLInputElement>('input[name="draft"]'),
    ).filter((box) => box.type === "checkbox");
  const countTicked = () => boxes().filter((box) => box.checked).length;

  const ticked = ui.signal(countTicked());
  const recount = () => ticked.set(countTicked());
  const tick = (scope: Element, checked: boolean) => {
    for (const box of boxes(scope)) box.checked = checked;
    recount();
  };
  const allTicked = (group: Element | null) =>
    group !== null && boxes(group).every((box) => box.checked);

  // Going back to the page restores the ticks after this has run.
  ui.effect(() => {
    window.addEventListener("pageshow", recount);
    return () => window.removeEventListener("pageshow", recount);
  });

  return {
    ready: ui.signal(true),
    any: ui.computed(() => ticked.value > 0),
    summary: ui.computed(() => `${ticked.value} selected`),
    // `ticked` is read first so every group's button follows each change.
    groupAction: ui.perElement((el) =>
      ticked.value > 0 && allTicked(el.closest(GROUP)) ? "Clear" : "Select all",
    ),
    recount,
    toggleGroup: (event: Event) => {
      const group = (event.currentTarget as Element).closest(GROUP);
      if (group) tick(group, !allTicked(group));
    },
    clear: () => tick(root, false),
  };
});

export type DraftPicker = typeof draftPicker;
