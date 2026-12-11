import { describe, expect, test } from "bun:test";
import type { RichTextDocument } from "@alexpricedev/billet-cms/fields";
import { renderToString } from "preact-render-to-string";
import { RichTextView } from "./rich-text";

const render = (document: RichTextDocument): string =>
  renderToString(<RichTextView document={document} />);

describe("RichTextView", () => {
  test("renders the allowed block nodes", () => {
    const html = render({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 3 },
          content: [{ type: "text", text: "Title" }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Body" }],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "one" }],
                },
              ],
            },
          ],
        },
      ],
    });

    expect(html).toContain("<h3>Title</h3>");
    expect(html).toContain("<p>Body</p>");
    expect(html).toContain("<ul><li><p>one</p></li></ul>");
  });

  test("renders inline marks, including a link", () => {
    const html = render({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hi", marks: [{ type: "bold" }] },
            { type: "text", text: " and " },
            { type: "text", text: "italic", marks: [{ type: "italic" }] },
            {
              type: "text",
              text: "link",
              marks: [{ type: "link", attrs: { href: "https://example.com" } }],
            },
          ],
        },
      ],
    });

    expect(html).toContain("<strong>Hi</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain('<a href="https://example.com">link</a>');
  });

  // The stored mark names the file, not an address; the editor draws it with
  // the stand-in href `cms-form.ts` reads back as the id.
  test("renders a file link with the editor's stand-in address", () => {
    const fileId = "33333333-3333-4333-8333-333333333333";
    const html = render({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "the report",
              marks: [{ type: "link", attrs: { fileId } }],
            },
          ],
        },
      ],
    });
    expect(html).toContain(`<a href="#cms-file-${fileId}">the report</a>`);
  });

  test("gives an empty document a paragraph to hold the caret", () => {
    expect(render({ type: "doc", content: [] })).toContain("<p></p>");
  });
});
