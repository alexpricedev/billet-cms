import { describe, expect, test } from "bun:test";
import {
  block,
  blockContentReadSchema,
  blockContentSchema,
  blockStoredSchema,
  pageType,
  pageTypeContentSchema,
  pageTypeStoredSchema,
  section,
  sidebarLink,
  slot,
} from "./definition";
import { richText, text } from "./field";

const hero = block(
  "hero",
  { label: "Hero" },
  { heading: text({ max: 80 }) },
  (content) => content.heading,
);
const prose = block(
  "prose",
  { label: "Prose" },
  { body: richText() },
  () => null,
);

describe("block", () => {
  test("keeps the label, the fields and the render function", () => {
    const definition = block(
      "hero",
      { label: "Hero" },
      { heading: text() },
      (content) => content.heading,
    );
    expect(definition.kind).toBe("block");
    expect(definition.name).toBe("hero");
    expect(definition.label).toBe("Hero");
    expect(definition.fields).toHaveProperty("heading");
    expect(definition.render({ heading: "Hi" })).toBe("Hi");
  });

  test("refuses a missing or empty label", () => {
    const fields = { heading: text() };

    // @ts-expect-error the options slot and its label are required.
    expect(() => block("hero", {}, fields)).toThrow(/non-empty label/);
    // @ts-expect-error the options slot itself is required.
    expect(() => block("hero", undefined, fields)).toThrow(/non-empty label/);
    for (const label of ["", "   ", "\n\t"]) {
      expect(() => block("hero", { label }, fields)).toThrow(/non-empty label/);
    }
  });

  test("trims surrounding whitespace from the label", () => {
    expect(
      block("hero", { label: "  Hero  " }, { heading: text() }).label,
    ).toBe("Hero");
  });

  test("validates content against its fields", () => {
    const schema = blockContentSchema(hero);
    expect(schema.safeParse({ heading: "Hi" }).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ heading: "x".repeat(81) }).success).toBe(false);
  });

  test("rejects unknown keys, matching the stored JSON Schema", () => {
    const schema = blockContentSchema(hero);
    expect(schema.safeParse({ heading: "Hi", extra: true }).success).toBe(
      false,
    );

    // The site-side rejection only matches the CMS if the stored JSON Schema
    // says the same thing, which is what `additionalProperties: false` is.
    expect(blockStoredSchema(hero).jsonSchema.additionalProperties).toBe(false);
  });

  test("the read schema strips an unknown key instead of rejecting it (Q4)", () => {
    const schema = blockContentReadSchema(hero);

    // A field the block has since dropped stays in the stored content; the read
    // path must strip it, not fail the whole block.
    expect(schema.safeParse({ heading: "Hi", extra: true }).success).toBe(true);
    expect(schema.parse({ heading: "Hi", extra: true })).toEqual({
      heading: "Hi",
    });

    // A genuine mismatch — a missing required field — still fails.
    expect(schema.safeParse({}).success).toBe(false);
  });

  test("rejects an unknown key inside a page's block variant", () => {
    const definition = pageType("landing", { allowedBlocks: [hero] });
    const schema = pageTypeContentSchema(definition);

    expect(
      schema.safeParse([{ type: "hero", heading: "Hi", extra: 1 }]).success,
    ).toBe(false);
    expect(schema.safeParse([{ type: "hero", heading: "Hi" }]).success).toBe(
      true,
    );
  });

  test('rejects a field named "type", which collides with the page discriminator', () => {
    expect(() =>
      block("weird", { label: "Weird" }, { type: text() }, () => null),
    ).toThrow(/field named "type"/);
  });
});

describe("blockStoredSchema", () => {
  test("flattens to the stored document with a schema hash", () => {
    const stored = blockStoredSchema(hero);

    expect(stored.format).toBe("billet-cms/schema");
    expect(stored.version).toBeGreaterThanOrEqual(2);
    expect(stored.name).toBe("hero");
    expect(stored.schemaHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.fields).toEqual([
      { name: "heading", kind: "text", required: true, max: 80 },
    ]);
  });

  test("hashes the same definition the same, and a changed one differently", () => {
    const same = blockStoredSchema(
      block(
        "hero",
        { label: "Hero" },
        { heading: text({ max: 80 }) },
        () => null,
      ),
    );
    const changed = blockStoredSchema(
      block(
        "hero",
        { label: "Hero" },
        { heading: text({ max: 40 }) },
        () => null,
      ),
    );

    expect(same.schemaHash).toBe(blockStoredSchema(hero).schemaHash);
    expect(changed.schemaHash).not.toBe(same.schemaHash);
  });
});

describe("slot", () => {
  test("names the block that fills it and derives the page from the name", () => {
    const definition = slot("home.hero", hero);
    expect(definition).toEqual({
      kind: "slot",
      name: "home.hero",
      blockName: "hero",
    });
  });

  test("takes a label and help", () => {
    const definition = slot("footer.legal", prose, {
      label: "Legal",
      help: "The small print",
    });
    expect(definition).toMatchObject({
      label: "Legal",
      help: "The small print",
    });
  });

  // A slot belongs to no page (0.16.0). The two options that tied it to one
  // are refused by name, so an upgrading site learns why rather than seeing
  // an option silently ignored.
  test("refuses the page and previewPath options it no longer takes", () => {
    for (const option of [{ page: "home" }, { previewPath: "/" }]) {
      expect(() =>
        slot(
          "home.hero",
          hero,
          option as unknown as Parameters<typeof slot>[2],
        ),
      ).toThrow(/slots no longer take/);
    }
  });
});

describe("pageType", () => {
  test("records its child rules by name, defaulting to the manual order", () => {
    const post = pageType("post", { allowedBlocks: [prose] });
    const blog = pageType("blog", {
      allowedBlocks: [prose],
      children: { allowed: [post, "post", "event"] },
    });

    expect(blog.children).toEqual({
      allowed: ["post", "event"],
      order: "manual",
    });
    expect(post.children).toBeUndefined();
  });

  test("refuses an unknown child order", () => {
    expect(() =>
      pageType("blog", {
        // @ts-expect-error: the order a config mistake would write
        children: { order: "random" },
      }),
    ).toThrow('Page type "blog" has an unknown children order "random"');
  });

  test("hashes child rules only when declared", () => {
    const plain = pageTypeStoredSchema(pageType("blog", {}));
    const nested = pageTypeStoredSchema(
      pageType("blog", { children: { order: "title" } }),
    );

    expect(plain.children).toBeUndefined();
    expect(nested.children).toEqual({ allowed: [], order: "title" });
    expect(nested.schemaHash).not.toBe(plain.schemaHash);
  });

  test("records the allowed, required and limited blocks", () => {
    const definition = pageType("landing", {
      allowedBlocks: [hero, prose],
      requiredBlocks: [hero],
      limits: { hero: { max: 1, position: "top" } },
    });

    expect(definition.allowedBlocks.map(({ name }) => name)).toEqual([
      "hero",
      "prose",
    ]);
    expect(definition.requiredBlocks.map(({ name }) => name)).toEqual(["hero"]);
    expect(definition.limits).toEqual({
      hero: { max: 1, position: "top" },
    });
  });

  test("validates page content as an array of the allowed blocks", () => {
    const definition = pageType("landing", {
      allowedBlocks: [hero, prose],
    });
    const schema = pageTypeContentSchema(definition);

    expect(schema.safeParse([{ type: "hero", heading: "Hi" }]).success).toBe(
      true,
    );
    expect(schema.safeParse([{ type: "unknown" }]).success).toBe(false);
  });

  test("stops at declaration when a required block isn't allowed", () => {
    expect(() =>
      pageType("landing", { allowedBlocks: [hero], requiredBlocks: [prose] }),
    ).toThrow(/requires block "prose"/);
  });

  test("stops at declaration when limits name a block that isn't allowed", () => {
    expect(() =>
      pageType("landing", { allowedBlocks: [hero], limits: { prose: {} } }),
    ).toThrow(/limits for "prose"/);
  });

  test("stops at declaration when a limit is not a non-negative integer", () => {
    expect(() =>
      pageType("landing", {
        allowedBlocks: [hero],
        limits: { hero: { max: -1 } },
      }),
    ).toThrow(/non-negative integer/);
  });

  test("stops at declaration when a limit's min is above its max", () => {
    expect(() =>
      pageType("landing", {
        allowedBlocks: [hero],
        limits: { hero: { min: 2, max: 1 } },
      }),
    ).toThrow(/min \(2\) must not be greater than max \(1\)/);
  });

  test("flattens to the stored document with a schema hash", () => {
    const stored = pageTypeStoredSchema(
      pageType("landing", {
        allowedBlocks: [hero, prose],
        requiredBlocks: [hero],
        limits: { hero: { max: 1 } },
      }),
    );

    expect(stored.name).toBe("landing");
    expect(stored.allowedBlocks).toEqual(["hero", "prose"]);
    expect(stored.requiredBlocks).toEqual(["hero"]);
    expect(stored.limits).toEqual({ hero: { max: 1 } });
    expect(stored.jsonSchema).toMatchObject({ type: "array" });
    expect(stored.schemaHash).toMatch(/^[0-9a-f]{64}$/);
  });

  // The page content schema is a discriminated union keyed on `type`. Its
  // stored JSON Schema is `oneOf` over the same variants, which for distinct
  // literals accepts exactly the documents `anyOf` did.
  test("stores the block variants as a discriminated union", () => {
    const stored = pageTypeStoredSchema(
      pageType("landing", { allowedBlocks: [hero, prose] }),
    );
    const items = stored.jsonSchema.items as { oneOf?: unknown[] };
    expect(items.oneOf).toHaveLength(2);
  });

  test("changes the schema hash when only the label or help changes", () => {
    const plain = pageTypeStoredSchema(
      pageType("landing", { allowedBlocks: [hero] }),
    );
    const relabelled = pageTypeStoredSchema(
      pageType("landing", { allowedBlocks: [hero], label: "Landing page" }),
    );
    const helped = pageTypeStoredSchema(
      pageType("landing", { allowedBlocks: [hero], help: "The home page" }),
    );

    expect(relabelled.schemaHash).not.toBe(plain.schemaHash);
    expect(helped.schemaHash).not.toBe(plain.schemaHash);
    expect(relabelled.label).toBe("Landing page");
  });
});

describe("section", () => {
  test("records the name, label and path patterns", () => {
    expect(
      section("case-studies", {
        label: "Case studies",
        paths: ["/case-study-*"],
      }),
    ).toEqual({
      kind: "section",
      name: "case-studies",
      label: "Case studies",
      paths: ["/case-study-*"],
    });
  });

  test("leaves the label absent, so the CMS can humanise the name", () => {
    const definition = section("journal", {
      paths: ["/journal", "/journal/**"],
    });

    expect(definition.label).toBeUndefined();
    expect(definition.paths).toEqual(["/journal", "/journal/**"]);
  });

  test("accepts every wildcard form a path pattern allows", () => {
    for (const path of [
      "/",
      "/journal",
      "/journal/**",
      "/case-study-*",
      "/*",
      "/**",
      "/blog/*/comments",
    ]) {
      expect(() => section("journal", { paths: [path] })).not.toThrow();
    }
  });

  test("requires a non-empty array of paths", () => {
    // @ts-expect-error paths is required.
    expect(() => section("journal", {})).toThrow(/non-empty array of paths/);
    expect(() => section("journal", { paths: [] })).toThrow(
      /non-empty array of paths/,
    );
    // @ts-expect-error a single string is not an array of paths.
    expect(() => section("journal", { paths: "/journal" })).toThrow(
      /non-empty array of paths/,
    );
  });

  // The patterns are matched against page URLs, which are site paths, so one
  // that could never be a page URL is refused where it is declared.
  test("refuses a path pattern that isn't a same-origin site path", () => {
    for (const path of [
      "journal",
      "https://evil.example/*",
      "//evil.example/**",
      "/journal//**",
      "/\\evil.example",
      "",
    ]) {
      expect(() => section("journal", { paths: [path] })).toThrow(
        /invalid path pattern/,
      );
    }
  });

  test("refuses a label that is not a non-empty string", () => {
    for (const label of ["", "   ", 5, null]) {
      expect(() =>
        section("journal", {
          paths: ["/journal"],
          // @ts-expect-error the label must be a string.
          label,
        }),
      ).toThrow(/non-empty label/);
    }
  });

  test("refuses an invalid section name", () => {
    for (const name of ["Journal", "1journal", "journal posts", "héro", ""]) {
      expect(() => section(name, { paths: ["/journal"] })).toThrow(
        /Invalid section name/,
      );
    }
  });
});

describe("sidebarLink", () => {
  test("keeps a site path, a trimmed label and the named icon", () => {
    expect(
      sidebarLink({
        label: "  Editors ",
        href: "/admin/editors",
        icon: "users",
      }),
    ).toEqual({
      kind: "sidebarLink",
      label: "Editors",
      href: "/admin/editors",
      icon: "users",
    });
  });

  test("defaults the icon to link", () => {
    expect(sidebarLink({ label: "Account", href: "/account" }).icon).toBe(
      "link",
    );
  });

  // The CMS resolves the path against the site, so anything that could take
  // the editor somewhere else is refused where it is written.
  test.each([
    "https://elsewhere.example/admin",
    "//elsewhere.example/admin",
    "/\\elsewhere.example",
    "admin/editors",
    "",
    "/admin editors",
  ])("refuses the href %p", (href) => {
    expect(() => sidebarLink({ label: "Editors", href })).toThrow(
      /Sidebar link "Editors" has an invalid href/,
    );
  });

  test("refuses an icon the CMS doesn't draw", () => {
    expect(() =>
      sidebarLink({
        label: "Editors",
        href: "/admin/editors",
        // @ts-expect-error: not one of SIDEBAR_LINK_ICONS
        icon: "rocket",
      }),
    ).toThrow(/unknown icon "rocket": use one of link, /);
  });

  test("refuses an empty or blank label, and one over 40 characters", () => {
    expect(() => sidebarLink({ label: "", href: "/a" })).toThrow(
      "A sidebar link must have a non-empty label",
    );
    expect(() => sidebarLink({ label: "   ", href: "/a" })).toThrow(
      "A sidebar link must have a non-empty label",
    );
    expect(() =>
      sidebarLink({ label: "x".repeat(40), href: "/a" }),
    ).not.toThrow();
    expect(() => sidebarLink({ label: "x".repeat(41), href: "/a" })).toThrow(
      /longer than 40 characters/,
    );
  });
});

describe("name validation", () => {
  test("accepts valid block, field and page type names", () => {
    expect(() =>
      block("hero", { label: "Hero" }, { heading: text() }, () => null),
    ).not.toThrow();
    expect(() =>
      block(
        "hero-2",
        { label: "Hero 2" },
        { heroBanner_1: text() },
        () => null,
      ),
    ).not.toThrow();
    expect(() =>
      block("a", { label: "A" }, { a: text() }, () => null),
    ).not.toThrow();
    expect(() =>
      block("a".repeat(64), { label: "A" }, { heading: text() }, () => null),
    ).not.toThrow();
    expect(() => pageType("landing", {})).not.toThrow();
    expect(() => pageType("blogPost", {})).not.toThrow();
  });

  test("rejects an invalid block name", () => {
    for (const name of [
      "Hero",
      "1hero",
      "-hero",
      "hero!",
      "héro",
      "",
      "a".repeat(65),
    ]) {
      expect(() =>
        block(name, { label: "Hero" }, { heading: text() }, () => null),
      ).toThrow(/Invalid block name/);
    }
  });

  test("rejects an invalid field name, naming the block it is in", () => {
    for (const field of ["Heading", "1heading", "head ing", "héad", ""]) {
      expect(() =>
        block("hero", { label: "Hero" }, { [field]: text() }, () => null),
      ).toThrow(/Invalid field name .* in block "hero"/);
    }
  });

  test("rejects an invalid page type name", () => {
    for (const name of ["Landing", "1landing", "land ing", "héro", ""]) {
      expect(() => pageType(name, {})).toThrow(/Invalid page type name/);
    }
  });

  test("accepts valid slot names, including a dotted page prefix", () => {
    for (const name of [
      "home",
      "home.hero",
      "footer.legal-notice",
      "home.hero-2",
      "a".repeat(64),
    ]) {
      expect(() => slot(name, hero)).not.toThrow();
    }
  });

  // A dot anywhere used to pass, so a name like "home..hero" named a page the
  // CMS could never match. Each segment now has to be non-empty.
  test("rejects an invalid slot name", () => {
    for (const name of [
      "Home.hero",
      "1home",
      ".hero",
      "home.",
      "home..hero",
      "home.hero.",
      "home hero",
      "home/hero",
      "a".repeat(65),
      "",
    ]) {
      expect(() => slot(name, hero)).toThrow(/Invalid slot name/);
    }
  });
});
