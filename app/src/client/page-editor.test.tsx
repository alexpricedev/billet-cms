import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type {
  BlockTypeRecord,
  PageRecord,
  PageTypeRecord,
} from "@server/services/content";
import type { User } from "@server/services/users";
import { PageForm } from "@server/templates/cms/page-form";
import { renderToString } from "preact-render-to-string";
import { init } from "./page-editor";

// Rendered by the real template, so the names and hooks can't drift apart.
const textBlock = {
  id: "b1",
  name: "text",
  label: "Text",
  removedAt: null,
  fields: [
    { name: "heading", kind: "text", label: "Heading", required: false },
    { name: "body", kind: "richText", label: "Body", required: false },
  ],
} as unknown as BlockTypeRecord;
const landing = {
  id: "t1",
  name: "landing",
  label: "Landing",
  allowedBlocks: ["text"],
  limits: {},
  fields: [],
  removedAt: null,
} as unknown as PageTypeRecord;

let stop: () => void;
beforeEach(() => {
  document.body.innerHTML = renderToString(
    <PageForm
      user={{ id: "u1", email: "priya@example.com" } as unknown as User}
      formCsrfToken=""
      publishCsrfToken=""
      previewCsrfToken=""
      uploadCsrfToken=""
      page={
        {
          id: "p1",
          pageType: "landing",
          url: "/kent",
          draftUrl: null,
          title: "Kent",
          seoDescription: null,
          socialImageId: null,
        } as unknown as PageRecord
      }
      pageTypes={[landing]}
      pageType={landing}
      blockTypes={[textBlock]}
      content={[
        { type: "text", heading: "One" },
        { type: "text", heading: "Two" },
      ]}
      blockStates={[null, null]}
      unavailable={[]}
      baseRevisionId={null}
      latestRevisionId="r1"
      latestRevisionAt={new Date(0)}
      publishedRevisionId="r1"
      publishedRevisionAt={new Date(0)}
      pages={[]}
      files={[]}
      pickerImages={new Map()}
    />,
  );
  stop = init();
});
afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

const find = <E extends HTMLElement>(selector: string) =>
  document.querySelector(selector) as E;
const type = (selector: string, value: string) => {
  const control = find<HTMLInputElement>(selector);
  control.value = value;
  control.dispatchEvent(new Event("input", { bubbles: true }));
};
const open = () =>
  Array.from(
    document.querySelectorAll("[data-cms-blocks] > * > details"),
    (row) => (row as HTMLDetailsElement).open,
  );

describe("a page's folded blocks", () => {
  test("a block's line follows its first words and says it changed", () => {
    const line = "#block-1 [data-fold-meta]";
    expect(find("#block-1 [data-fold-badge]").hidden).toBe(true);

    type("#cms-block-0-text-heading", "Banks  in Kent");
    expect(find(line).textContent).toBe("Banks in Kent");
    expect(find("#block-1 [data-fold-badge]").hidden).toBe(false);
    expect(find("#block-2 [data-fold-badge]").hidden).toBe(true);
  });

  test("Open all opens every block, then folds them", () => {
    const all = find("[data-fold-all]");
    expect([all.hidden, all.textContent, open()]).toEqual([
      false,
      "Open all",
      [true, false],
    ]);
    all.click();
    expect([all.textContent, open()]).toEqual(["Fold all", [true, true]]);
    all.click();
    expect([all.textContent, open()]).toEqual(["Open all", [false, false]]);
  });

  test("a save says which blocks are open", () => {
    const submit = () => {
      find("#cms-page-form").dispatchEvent(new Event("submit"));
      return find<HTMLInputElement>("[data-open-blocks]").value;
    };
    expect(submit()).toBe("0");
    find<HTMLDetailsElement>("#block-1 details").open = false;
    expect(submit()).toBe("none");

    // An empty block is left out of the save, so the ones after it move up.
    find<HTMLDetailsElement>("#block-2 details").open = true;
    expect(submit()).toBe("1");
    find("#block-1").setAttribute("data-block-empty", "");
    expect(submit()).toBe("0");
  });

  // A refused number or date in a folded block has nowhere to show its
  // message, so Save would look as if it did nothing.
  test("a control the browser refuses is brought into view", () => {
    find<HTMLInputElement>('[name="panel"][value="settings"]').checked = true;
    find("#cms-block-1-text-heading").dispatchEvent(new Event("invalid"));
    expect(open()).toEqual([true, true]);
    expect(find<HTMLInputElement>('[name="panel"]:checked').value).toBe(
      "content",
    );
  });

  test("a link in the error banner opens what it points at", () => {
    const link = document.createElement("a");
    link.href = "#block-2";
    document.body.append(link);
    link.click();
    expect(open()).toEqual([true, true]);

    link.href = "#seoDescription";
    link.click();
    expect(find<HTMLInputElement>('[name="panel"]:checked').value).toBe(
      "settings",
    );
  });
});

test("the search preview follows the title, the URL and the description", () => {
  const preview = () =>
    Array.from(
      find("[data-search-preview]").children,
      (line) => line.textContent,
    );
  expect(preview()).toEqual([
    "/kent",
    "Kent",
    "No description yet. The site uses its default.",
  ]);

  type("#title", "Banks in Kent");
  type("#url", "/banks/kent");
  type("#seoDescription", "Buy units.");
  expect(preview()).toEqual(["/banks/kent", "Banks in Kent", "Buy units."]);
  const note = () => find("#seoDescription-help").textContent;
  expect(note()).toBe("10 characters. Fits in most search results.");
  type("#seoDescription", "x".repeat(161));
  expect(note()).toBe("161 characters. Search engines may cut this short.");
});
