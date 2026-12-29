import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as ui from "@client/reactive";
import { isHidden, isShown } from "@client/test-utils/visibility";
import type { PendingDraft } from "@server/services/content";
import { DraftsList } from "@server/templates/cms/drafts";
import { renderToString } from "preact-render-to-string";
import { draftPicker } from "./draft-picker";

const draft = (n: number, group: string): PendingDraft => ({
  kind: "page",
  id: `page-${n}`,
  revisionId: `revision-${n}`,
  title: `Page ${n}`,
  address: `/page-${n}`,
  movesFrom: null,
  state: { kind: "never" },
  group: { key: group, label: group },
  changes: [],
  saved: { at: new Date(0), email: null, connector: null },
});

const all = <T extends HTMLElement>(selector: string) =>
  Array.from(document.querySelectorAll<T>(selector));
const boxes = () => all<HTMLInputElement>('input[type="checkbox"]');
const groupButtons = () => all<HTMLButtonElement>(".drafts-group-head button");
const bar = () => all(".drafts-bar")[0];

describe("draft picker", () => {
  let unmount: () => void;

  beforeEach(() => {
    const template = document.createElement("template");
    template.innerHTML = renderToString(
      <DraftsList
        user={{ id: "u", email: "leo@example.com", role: "admin" }}
        drafts={[draft(1, "Banks"), draft(2, "Banks"), draft(3, "Guides")]}
        view={{ show: null, search: "" }}
        tokens={{ confirm: "a", publish: "b", discard: "c", preview: "d" }}
      />,
    );
    document.body.innerHTML =
      template.content.querySelector("main")?.innerHTML ?? "";
    // Without the script the bar is there and Select all is not.
    expect(isShown(bar())).toBe(true);
    expect(groupButtons()[0].hidden).toBe(true);
    ui.registerComponent(draftPicker);
    unmount = ui.mount();
  });

  afterEach(() => {
    unmount();
    document.body.innerHTML = "";
  });

  test("shows the bar, with a count, once something is ticked", () => {
    expect(isHidden(bar())).toBe(true);
    boxes()[0].click();
    expect(isShown(bar())).toBe(true);
    expect(bar().textContent).toContain("1 selected");
  });

  test("Select all ticks its own group and turns into Clear", () => {
    const [banks, guides] = groupButtons();
    banks.click();
    expect(boxes().map((box) => box.checked)).toEqual([true, true, false]);
    expect(banks.textContent).toBe("Clear");
    expect(guides.textContent).toBe("Select all");

    boxes()[0].click();
    expect(banks.textContent).toBe("Select all");
    banks.click();
    banks.click();
    expect(boxes().some((box) => box.checked)).toBe(false);
  });

  test("Clear in the bar unticks everything and hides it", () => {
    for (const button of groupButtons()) button.click();
    expect(bar().textContent).toContain("3 selected");
    all<HTMLButtonElement>('.drafts-bar button[type="button"]')[0].click();
    expect(boxes().some((box) => box.checked)).toBe(false);
    expect(isHidden(bar())).toBe(true);
  });

  test("counts ticks the browser puts back when someone returns", () => {
    boxes()[2].checked = true;
    window.dispatchEvent(new Event("pageshow"));
    expect(bar().textContent).toContain("1 selected");
  });
});
