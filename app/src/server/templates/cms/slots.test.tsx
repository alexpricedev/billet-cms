import { describe, expect, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import type { PageState, SlotRecord } from "../../services/content";
import type { User } from "../../services/users";
import { SlotsList } from "./slots";

const user = { id: "u1", email: "priya@example.com" } as unknown as User;

const slot = (id: string, name: string, label: string | null): SlotRecord => ({
  id,
  name,
  blockName: "hero",
  label,
  help: null,
  removedAt: null,
  publishedRevisionId: null,
});

const render = (slots: SlotRecord[], states = new Map<string, PageState>()) =>
  renderToString(<SlotsList user={user} slots={slots} states={states} />);

describe("SlotsList", () => {
  test("lists slots in the order given, each linked to its editor", () => {
    const html = render([
      slot("s2", "site.header", "Header"),
      slot("s1", "site.footer", "Footer"),
    ]);

    expect(html).toContain("Shared content");
    expect(html.indexOf(">Header<")).toBeLessThan(html.indexOf(">Footer<"));
    expect(html).toContain('href="/cms/slots/s2"');
    expect(html).toContain('href="/cms/slots/s1"');
    expect(html).toContain("<code>site.footer</code>");
  });

  test("says whether each slot is live", () => {
    const html = render(
      [slot("s1", "site.footer", "Footer"), slot("s2", "site.header", null)],
      new Map([
        ["s1", { kind: "live" }],
        ["s2", { kind: "never" }],
      ]),
    );

    expect(html).toContain("cms-slot-state-live");
    expect(html).toContain("Never published");
  });

  test("says the site declares none when there are no slots", () => {
    const html = render([]);

    expect(html).toContain("The site declares no shared content.");
    expect(html).not.toContain("cms-slot-list");
  });
});
