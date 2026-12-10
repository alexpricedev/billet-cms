import { afterEach, describe, expect, test } from "bun:test";
import type { FieldMetadata } from "@alexpricedev/billet-cms/contract";
import {
  boolean,
  date,
  link,
  list,
  number,
  ref,
  select,
  tag,
  text,
} from "@alexpricedev/billet-cms/fields";
import { renderToString } from "preact-render-to-string";
import { FieldControl } from "../server/components/cms/field-control";
import {
  type RecordOptions,
  TAG_OPTIONS_KEY,
} from "../server/services/content/record-options";
import { buildContent, buildPageContent, init } from "./cms-form";

/**
 * The collection-era field kinds, rendered by the server's own control and
 * read back by the client's own walker (the same round trip as
 * `cms-form-group.test.tsx`), so the two halves can't drift apart.
 */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

const refOptions: RecordOptions = new Map([
  [
    "people",
    [
      { id: A, title: "Ada", published: true },
      { id: B, title: "Bo", published: false },
      { id: C, title: "Cy", published: true },
    ],
  ],
  [
    "faqs",
    [
      { id: A, title: "How much?", published: true, tags: ["Costs"] },
      { id: B, title: "Who plans?", published: true, tags: [] },
      { id: C, title: "When?", published: true, tags: ["Costs", "Planning"] },
    ],
  ],
  [
    TAG_OPTIONS_KEY,
    [
      { id: A, title: "Costs", published: true },
      { id: B, title: "Planning", published: true },
    ],
  ],
]);

const pages = [
  { id: A, title: "About", url: "/about" },
  { id: B, title: "Buy BNG", url: "/buy-bng" },
  { id: C, title: "Contact", url: "/contact-us" },
];

const render = (field: FieldMetadata, value: unknown): void => {
  const html = renderToString(
    <FieldControl
      field={field}
      value={value}
      pages={pages}
      refOptions={refOptions}
      uploadCsrfToken="upload-token"
    />,
  );
  document.body.innerHTML = `<form data-cms-form><input type="hidden" data-cms-content value="{}">${html}</form>`;
  // happy-dom does not apply an `<option selected>` attribute that arrives
  // through `innerHTML` (a browser does), so the server's choice is applied
  // here; without it every select would read as its first option.
  for (const option of Array.from(
    document.querySelectorAll<HTMLOptionElement>("option[selected]"),
  )) {
    option.selected = true;
  }
  init();
};

const read = () =>
  buildContent(document.querySelector("form") as HTMLFormElement);

const roundTrip = (field: FieldMetadata, value: unknown) => {
  render(field, value);
  return read();
};

const click = (target: Element | null) => {
  target?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("date", () => {
  test("a day and a day with a time round-trip as the stored text", () => {
    expect(roundTrip(date().metadata("day"), "2026-03-12")).toEqual({
      day: "2026-03-12",
    });
    render(date({ time: true }).metadata("start"), "2026-03-12T18:30");
    expect(
      document.querySelector("[data-date-input]")?.getAttribute("type"),
    ).toBe("datetime-local");
    expect(read()).toEqual({ start: "2026-03-12T18:30" });
  });

  test("an empty date is left out", () => {
    expect(roundTrip(date().metadata("day"), undefined)).toEqual({});
  });
});

describe("number", () => {
  test("reads back as a number, and an empty box as nothing", () => {
    const field = number({ min: 0, integer: true }).metadata("minutes");
    expect(roundTrip(field, 90)).toEqual({ minutes: 90 });
    expect(roundTrip(field, undefined)).toEqual({});
  });

  test("says its range in the help line", () => {
    render(number({ min: 1, max: 5 }).metadata("n"), 2);
    expect(document.body.textContent).toContain("From 1 to 5.");
  });
});

describe("boolean", () => {
  test("a ticked box is true and an unticked one is false, never absent", () => {
    const field = boolean().metadata("onTeam");
    expect(roundTrip(field, true)).toEqual({ onTeam: true });
    expect(roundTrip(field, undefined)).toEqual({ onTeam: false });
  });
});

describe("select", () => {
  test("one choice round-trips, and Choose… reads as nothing", () => {
    const field = select({ options: ["ecologists", "planners"] }).metadata(
      "directory",
    );
    expect(roundTrip(field, "planners")).toEqual({ directory: "planners" });
    expect(roundTrip(field, undefined)).toEqual({});
  });

  test("a value the deploy no longer offers stays selected and named", () => {
    render(select({ options: ["a"] }).metadata("s"), "gone");
    expect(document.body.textContent).toContain("gone (no longer offered)");
    expect(read()).toEqual({ s: "gone" });
  });

  test("many reads the ticked boxes in declared order", () => {
    const field = select({
      options: ["north", "south", "east"],
      many: true,
    }).metadata("regions");
    expect(roundTrip(field, ["east", "north"])).toEqual({
      regions: ["north", "east"],
    });
    expect(roundTrip(field, undefined)).toEqual({ regions: [] });
  });
});

describe("tag", () => {
  test("many reads the ticked tags, offering every tag by name", () => {
    const field = tag({ many: true }).metadata("tags");
    render(field, [B]);
    expect(document.body.textContent).toContain("Costs");
    expect(document.body.textContent).toContain("Planning");
    expect(read()).toEqual({ tags: [B] });
    expect(roundTrip(field, undefined)).toEqual({ tags: [] });
  });

  test("a deleted tag has no box, so the next save drops it", () => {
    expect(roundTrip(tag({ many: true }).metadata("tags"), [C, A])).toEqual({
      tags: [A],
    });
  });

  test("one tag round-trips its id, and Choose… reads as nothing", () => {
    const field = tag().metadata("topic");
    expect(roundTrip(field, A)).toEqual({ topic: A });
    expect(roundTrip(field, undefined)).toEqual({});
  });

  test("with no tags yet, points the editor at the Tags screen", () => {
    const html = renderToString(
      <FieldControl
        field={tag({ many: true }).metadata("tags")}
        value={undefined}
        refOptions={new Map()}
        uploadCsrfToken="upload-token"
      />,
    );
    expect(html).toContain('href="/cms/tags"');
  });
});

describe("ref", () => {
  test("one record round-trips its id; an unpublished one says so", () => {
    const field = ref("people").metadata("author");
    render(field, B);
    expect(document.body.textContent).toContain("Bo (not published)");
    expect(read()).toEqual({ author: B });
  });

  test("a deleted record stays selected and is named as deleted", () => {
    const gone = "44444444-4444-4444-8444-444444444444";
    render(ref("people").metadata("author"), gone);
    expect(document.body.textContent).toContain("A deleted record");
    expect(read()).toEqual({ author: gone });
  });

  test("many is an ordered list of picks the editor can reorder", () => {
    const field = ref("people", { many: true }).metadata("speakers");
    render(field, [A, B, C]);
    expect(read()).toEqual({ speakers: [A, B, C] });

    const rows = document.querySelectorAll("[data-list-item]");
    click(rows[2].querySelector("[data-list-up]"));
    expect(read()).toEqual({ speakers: [A, C, B] });
    click(rows[0].querySelector("[data-list-down]"));
    expect(read()).toEqual({ speakers: [C, A, B] });
  });

  test("Add all fills the empty row, then adds every record not yet picked", () => {
    render(ref("people", { many: true }).metadata("speakers"), []);
    click(document.querySelector("[data-list-add-all]"));
    expect(read()).toEqual({ speakers: [A, B, C] });

    render(ref("people", { many: true }).metadata("speakers"), [C]);
    click(document.querySelector("[data-list-add-all]"));
    expect(read()).toEqual({ speakers: [C, A, B] });
  });

  test("Add all stops at the maximum and marks both buttons", () => {
    render(ref("people", { many: true, max: 2 }).metadata("speakers"), [B]);
    click(document.querySelector("[data-list-add-all]"));
    expect(read()).toEqual({ speakers: [B, A] });
    for (const button of Array.from(
      document.querySelectorAll("[data-list-add], [data-list-add-all]"),
    )) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
    }
  });

  test("only a ref list gets Add all", () => {
    render(list(text()).metadata("tags"), ["one"]);
    expect(document.querySelector("[data-list-add-all]")).toBeNull();
  });
});

describe("ref search", () => {
  const box = () =>
    document.querySelector<HTMLInputElement>(
      "[data-pick-query]",
    ) as HTMLInputElement;
  const list = () =>
    document.querySelector<HTMLElement>("[data-pick-options]") as HTMLElement;
  const option = (title: string) =>
    Array.from(list().querySelectorAll<HTMLElement>("[data-value]")).find(
      (each) => each.textContent?.startsWith(title),
    ) as HTMLElement;
  const shown = () =>
    Array.from(list().querySelectorAll<HTMLElement>("[data-value]"))
      .filter((each) => !each.hidden)
      .map((each) => each.textContent);
  const type = (text: string) => {
    box().value = text;
    box().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const key = (name: string) =>
    box().dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true }),
    );

  test("the script swaps the dropdown for a search box holding the pick", () => {
    render(ref("people").metadata("author"), B);
    expect(
      document.querySelector("form")?.hasAttribute("data-pick-search-on"),
    ).toBe(true);
    expect(box().value).toBe("Bo (not published)");
    expect(box().getAttribute("role")).toBe("combobox");
    expect(list().hidden).toBe(true);
  });

  test("typing filters the records, ignoring case, and Enter picks one", () => {
    render(ref("people").metadata("author"), A);
    type("CY");
    expect(list().hidden).toBe(false);
    expect(box().getAttribute("aria-expanded")).toBe("true");
    expect(shown()).toEqual(["Cy"]);
    expect(box().getAttribute("aria-activedescendant")).toBe(option("Cy").id);

    key("Enter");
    expect(read()).toEqual({ author: C });
    expect(list().hidden).toBe(true);
    expect(box().value).toBe("Cy");
    expect(option("Cy").getAttribute("aria-selected")).toBe("true");
    expect(option("Ada").getAttribute("aria-selected")).toBe("false");
  });

  test("a record's tags show beside it, and typing one narrows to that group", () => {
    render(ref("faqs").metadata("question"), "");
    expect(option("When?").textContent).toBe("When? Costs, Planning");

    type("plan");
    // "Who plans?" by its title, "When?" by its tag.
    expect(shown()).toEqual(["Who plans?", "When? Costs, Planning"]);
    type("costs");
    expect(shown()).toEqual(["How much? Costs", "When? Costs, Planning"]);

    key("Enter");
    expect(read()).toEqual({ question: A });
    // The box holds the title alone, not the tags.
    expect(box().value).toBe("How much?");
  });

  test("no match says so, and Escape puts the current pick back", () => {
    render(ref("people").metadata("author"), A);
    type("zz");
    expect(shown()).toEqual([]);
    expect(list().querySelector<HTMLElement>("[data-pick-none]")?.hidden).toBe(
      false,
    );
    key("Escape");
    expect(list().hidden).toBe(true);
    expect(box().value).toBe("Ada");
    expect(read()).toEqual({ author: A });
  });

  test("the arrows open every record and move through them; a click picks", () => {
    render(ref("people").metadata("author"), A);
    key("ArrowDown");
    expect(shown()).toEqual(["Ada", "Bo (not published)", "Cy"]);
    expect(option("Ada").hasAttribute("data-active")).toBe(true);
    key("ArrowDown");
    expect(box().getAttribute("aria-activedescendant")).toBe(option("Bo").id);
    click(option("Cy"));
    expect(read()).toEqual({ author: C });
    expect(box().value).toBe("Cy");
  });

  test("emptying the box and leaving it clears the pick", () => {
    render(ref("people").metadata("author"), A);
    box().value = "";
    box().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(
      document.querySelector<HTMLSelectElement>("[data-ref-input]")?.value,
    ).toBe("");
  });

  test("Add all writes each row's box as well as its pick", () => {
    render(ref("people", { many: true }).metadata("speakers"), []);
    click(document.querySelector("[data-list-add-all]"));
    expect(
      Array.from(
        document.querySelectorAll<HTMLInputElement>(
          "[data-list-items] [data-pick-query]",
        ),
      ).map((each) => each.value),
    ).toEqual(["Ada", "Bo (not published)", "Cy"]);
  });
});

describe("link page search", () => {
  const box = () =>
    document.querySelector<HTMLInputElement>(
      '[data-link-destination="page"] [data-pick-query]',
    ) as HTMLInputElement;
  const shown = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-link-destination="page"] [data-pick-options] [data-value]',
      ),
    )
      .filter((each) => !each.hidden)
      .map((each) => each.textContent);

  test("a link's page is picked by title or URL from the search box", () => {
    render(link().metadata("cta"), { type: "page", pageId: A, label: "Go" });
    expect(box().value).toBe("About (/about)");

    box().value = "contact-us";
    box().dispatchEvent(new Event("input", { bubbles: true }));
    expect(shown()).toEqual(["Contact (/contact-us)"]);
    box().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );

    expect(read()).toEqual({ cta: { type: "page", pageId: C, label: "Go" } });
    expect(box().value).toBe("Contact (/contact-us)");
  });
});

describe("list rows move up and down", () => {
  test("moving keeps focus on the pressed button and saves in the new order", () => {
    render(list(text()).metadata("tags"), ["one", "two", "three"]);
    const rows = document.querySelectorAll("[data-list-item]");
    const up = rows[1].querySelector<HTMLButtonElement>("[data-list-up]");
    up?.focus();
    click(up);
    expect(read()).toEqual({ tags: ["two", "one", "three"] });
    expect(document.activeElement).toBe(up);

    // The first row's Up and the last row's Down do nothing.
    click(rows[1].querySelector("[data-list-up]"));
    click(rows[2].querySelector("[data-list-down]"));
    expect(read()).toEqual({ tags: ["two", "one", "three"] });
  });
});

describe("a page type's own fields", () => {
  test("post under fields, beside the blocks, and never inside one", () => {
    document.body.innerHTML = `
      <form data-cms-form>
        <input type="hidden" data-cms-content value="{}">
        <section data-cms-page-fields>
          <div data-field data-field-kind="number" data-field-name="price">
            <input type="number" data-number-input value="12">
          </div>
        </section>
        <div data-cms-page-content>
          <div data-cms-blocks>
            <fieldset data-cms-block data-block-type="prose">
              <div data-field data-field-kind="text" data-field-name="body">
                <input type="text" data-text-input value="Hello">
              </div>
            </fieldset>
          </div>
        </div>
      </form>`;
    init();
    const form = document.querySelector("form") as HTMLFormElement;
    form.dispatchEvent(new Event("submit"));

    const hidden = form.querySelector<HTMLInputElement>("[data-cms-content]");
    expect(JSON.parse(hidden?.value ?? "")).toEqual({
      blocks: [{ type: "prose", body: "Hello" }],
      fields: { price: 12 },
    });
    expect(buildPageContent(form)).toEqual({
      blocks: [{ type: "prose", body: "Hello" }],
      fields: { price: 12 },
    });
  });
});
