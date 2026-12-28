import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuRecord } from "@server/services/content";
import { blankRow } from "@server/services/content/menu-rows";
import type { User } from "@server/services/users";
import { MenuForm } from "@server/templates/cms/menu-form";
import { renderToString } from "preact-render-to-string";
import { init } from "./fold-rows";

// Rendered by the real template, so the names and hooks can't drift apart.
const PAGE = "30000000-0000-4000-8000-000000000001";
const menu: MenuRecord = {
  id: "m1",
  name: "header",
  label: "Header",
  help: null,
  depth: 2,
  maxItems: null,
  descriptions: false,
  removedAt: null,
  publishedRevisionId: null,
};

let stop: () => void;
beforeEach(() => {
  document.body.innerHTML = renderToString(
    <MenuForm
      user={{ id: "u1", email: "priya@example.com" } as unknown as User}
      formCsrfToken=""
      publishCsrfToken=""
      menu={menu}
      rows={[blankRow(1)]}
      pages={[{ id: PAGE, title: "About us", url: "/about" }]}
      files={[]}
      baseRevisionId={null}
      latestRevisionId={null}
      latestRevisionAt={null}
      publishedRevisionId={null}
      publishedRevisionAt={null}
    />,
  );
  stop = init();
});
afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

const control = <E extends HTMLElement>(selector: string) =>
  document.querySelector(selector) as E;
const change = (element: HTMLElement) =>
  element.dispatchEvent(new Event("change", { bubbles: true }));
const line = () =>
  `${control("[data-fold-title]").textContent} | ${control("[data-fold-meta]").textContent}`;

describe("a menu item's closed line", () => {
  test("follows the page, the words, the type and the new tab as they change", () => {
    expect(line()).toBe("New item | Choose where this goes");

    const page = control<HTMLSelectElement>('[name="rows.0.page"]');
    page.value = PAGE;
    change(page);
    const words = control<HTMLInputElement>('[name="rows.0.label"]');
    expect(line()).toBe("About us | /about");
    expect(words.placeholder).toBe("About us");

    words.value = "Our story";
    words.dispatchEvent(new Event("input", { bubbles: true }));
    expect(line()).toBe("Our story | /about");

    const url = control<HTMLInputElement>('[name="rows.0.kind"][value="url"]');
    url.checked = true;
    control<HTMLInputElement>('[name="rows.0.url"]').value = "/story";
    control<HTMLInputElement>('[name="rows.0.new_tab"]').checked = true;
    change(url);
    expect(line()).toBe("Our story | /story, new tab");

    const label = control<HTMLInputElement>(
      '[name="rows.0.kind"][value="label"]',
    );
    label.checked = true;
    change(label);
    expect(line()).toBe("Our story | Heading, no link");
  });
});
