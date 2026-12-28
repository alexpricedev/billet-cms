import { afterEach, describe, expect, test } from "bun:test";
import { init } from "./unsaved-status";

const MARKUP = `
  <form id="editor">
    <input name="title">
    <input data-pick-query>
    <button type="button" data-block-remove>Remove</button>
    <button type="button" data-block-add-toggle>Add block</button>
  </form>
  <section data-save-bar="editor">
    <p id="publish-status" data-save-status="Unsaved changes">Draft saved, not live yet</p>
    <button class="btn btn-secondary" data-save-submit>Save draft</button>
    <button class="btn btn-primary" data-publish-submit>Publish</button>
  </section>
`;

const $ = (selector: string) =>
  document.querySelector(selector) as HTMLButtonElement;
const status = () => $("[data-save-status]").textContent;
const fire = (selector: string, type: string) =>
  $(selector).dispatchEvent(new Event(type, { bubbles: true }));

let stop: () => void = () => {};
const start = () => {
  document.body.innerHTML = MARKUP;
  stop = init();
};
afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

describe("unsaved status", () => {
  test("leaves the bar as rendered until something changes", () => {
    start();
    fire("[data-pick-query]", "input");
    $("[data-block-add-toggle]").click();

    expect(status()).toBe("Draft saved, not live yet");
    expect($("[data-publish-submit]").disabled).toBe(false);
  });

  test("the first edit says so, turns Publish off and makes Save the main button", () => {
    start();
    fire('[name="title"]', "input");

    expect(status()).toBe("Unsaved changes");
    expect($("[data-publish-submit]").disabled).toBe(true);
    expect($("[data-publish-submit]").getAttribute("aria-describedby")).toBe(
      "publish-status",
    );
    expect($("[data-publish-submit]").className).toBe("btn btn-secondary");
    expect($("[data-save-submit]").className).toBe("btn btn-primary");
  });

  test("a press that changed nothing doesn't count; a removed block does", () => {
    start();
    $("[data-block-remove]").click();
    expect(status()).toBe("Draft saved, not live yet");

    // What `cms-form.ts` fires once a block or row has really gone.
    fire("#editor", "change");
    expect(status()).toBe("Unsaved changes");
  });

  test("does nothing on a page without a save bar", () => {
    document.body.innerHTML = "<p>Pages</p>";
    expect(() => init()()).not.toThrow();
  });
});
