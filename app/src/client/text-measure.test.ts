import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Glob } from "bun";

// Text has no max-width (DESIGN.md): words run to the width of the box they
// are in. Size the box — the page column, a card, a field, a dialog — never
// the paragraph, heading or intro inside it. A capped paragraph leaves a dead
// column down the right of its box, and every cap was a different number.
// This fails on a max-width in `ch` or `em`, or on a selector whose last part
// is text: a text element, or a class named for the words it holds.

const TEXT_UNIT = /\d(?:ch|em)\b/;
const TEXT_SELECTOR =
  /(?:^|[\s>+~])(?:p|h[1-6]|li|dd|dt|blockquote|figcaption)(?=$|[.:[\s#])|[.#][\w-]*(?:intro|title|subtitle|text|description|lede)(?=$|[\s.:[#])/;

/** Every max-width declaration, with the innermost rule's selector. */
const maxWidths = (source: string): { selector: string; value: string }[] => {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, " ");
  const found: { selector: string; value: string }[] = [];
  const stack: string[] = [];
  let start = 0;
  for (let index = 0; index < css.length; index++) {
    const char = css[index];
    if (char === "{") {
      stack.push(css.slice(start, index).trim());
      start = index + 1;
    } else if (char === "}" || char === ";") {
      const match = /^\s*max-(?:width|inline-size)\s*:\s*([\s\S]+)$/.exec(
        css.slice(start, index),
      );
      if (match?.[1])
        found.push({ selector: stack.at(-1) ?? "", value: match[1].trim() });
      if (char === "}") stack.pop();
      start = index + 1;
    }
  }
  return found;
};

const textMeasures = (source: string): string[] =>
  maxWidths(source)
    .filter(
      ({ selector, value }) =>
        TEXT_UNIT.test(value) ||
        selector
          .split(",")
          .map((part) => part.replace(/\([^()]*\)/g, " ").trim())
          .some((part) => TEXT_SELECTOR.test(part)),
    )
    .map(({ selector, value }) => `${selector} { max-width: ${value} }`);

describe("text measure", () => {
  const files = [...new Glob("src/client/**/*.css").scanSync(".")];

  test("there are stylesheets to check", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  test("no stylesheet caps the width of text", () => {
    const found = files.flatMap((file) =>
      textMeasures(readFileSync(file, "utf8")).map(
        (rule) => `${file}: ${rule}`,
      ),
    );
    expect(found).toEqual([]);
  });

  test("the guard catches a capped paragraph and an intro", () => {
    expect(textMeasures(".x p { max-width: 60ch; }")).toHaveLength(1);
    expect(textMeasures(".cms-intro { max-width: 640px; }")).toHaveLength(1);
    expect(textMeasures(".card { max-width: 40rem; }")).toEqual([]);
  });
});
