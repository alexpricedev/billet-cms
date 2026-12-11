import { describe, expect, test } from "bun:test";
import { resolveFileLinks } from "./files";

const FILE = "33333333-3333-4333-8333-333333333333";
const GONE = "44444444-4444-4444-8444-444444444444";

const paragraph = (fileId: string, text: string) => ({
  type: "paragraph",
  content: [
    { type: "text", text: "See " },
    {
      type: "text",
      text,
      marks: [{ type: "bold" }, { type: "link", attrs: { fileId } }],
    },
  ],
});

const lookup = async (id: string) =>
  id === FILE ? { url: "https://media.example/files/x/2/report.pdf" } : null;

describe("resolveFileLinks", () => {
  test("gives a file link mark its file's URL, at any depth", async () => {
    const content = {
      heading: "Reports",
      body: { type: "doc", content: [paragraph(FILE, "the report")] },
      rows: [{ body: { type: "doc", content: [paragraph(FILE, "again")] } }],
    };
    // Read back through JSON: the shape is the stored document, not a type.
    const resolved = JSON.parse(
      JSON.stringify(await resolveFileLinks(content, lookup)),
    );
    expect(resolved.body.content[0].content[1].marks).toEqual([
      { type: "bold" },
      {
        type: "link",
        attrs: {
          fileId: FILE,
          href: "https://media.example/files/x/2/report.pdf",
        },
      },
    ]);
    expect(
      resolved.rows[0].body.content[0].content[1].marks[1].attrs,
    ).toMatchObject({ href: "https://media.example/files/x/2/report.pdf" });
    // The stored content is not changed in place: a cache may hold it.
    expect(content.body.content[0].content[1].marks?.[1]).toEqual({
      type: "link",
      attrs: { fileId: FILE },
    });
  });

  test("drops the link mark of a deleted file and keeps its words", async () => {
    const resolved = JSON.parse(
      JSON.stringify(
        await resolveFileLinks(
          { type: "doc", content: [paragraph(GONE, "the old report")] },
          lookup,
        ),
      ),
    );
    expect(resolved.content[0].content[1]).toEqual({
      type: "text",
      text: "the old report",
      marks: [{ type: "bold" }],
    });
  });

  test("returns content with no file links as it is, without a lookup", async () => {
    const content = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "x",
              marks: [{ type: "link", attrs: { href: "https://a.example" } }],
            },
          ],
        },
      ],
    };
    let calls = 0;
    const result = await resolveFileLinks(content, async () => {
      calls += 1;
      return null;
    });
    expect(result).toBe(content);
    expect(calls).toBe(0);
  });
});
