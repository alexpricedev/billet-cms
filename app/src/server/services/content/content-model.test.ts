import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  block,
  boolean,
  type CollectionDefinition,
  collection,
  date,
  group,
  image,
  link,
  list,
  number,
  pageType,
  ref,
  richText,
  select,
  text,
} from "@alexpricedev/billet-cms/fields";
import {
  createCmsPages,
  createRecordReader,
} from "@alexpricedev/billet-cms/server";
import {
  seedBlockType,
  seedCollection,
  seedPageType,
} from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";
import { jsonbValue } from "../../utils/sql";

const connection = testDatabase();

mock.module("../database", () => ({
  get db() {
    return connection;
  },
}));

import {
  type CollectionRecord,
  createPage,
  getCollectionByName,
  publishPage,
  publishRecord,
  savePageDraft,
  saveRecordDraft,
} from "./index";

/**
 * A real site's content model, declared the way its code would declare it:
 * the nine collections of a directory-and-insights site (people, testimonials,
 * client and supplier logos, plans, FAQ categories, FAQs, events and
 * listings), a block that picks FAQs by reference, and an article page type
 * whose kind, date, author and summary are page fields.
 *
 * The test is the feature's acceptance: every collection can be declared and
 * edited (saved and published through the CMS's own write layer), referenced
 * from a block, and queried from site code the way its templates will.
 */
const REGIONS = [
  "london",
  "south-east",
  "south-west",
  "east",
  "west-midlands",
  "east-midlands",
  "north-west",
  "north-east",
  "yorkshire",
  "wales",
] as const;

const people = collection("people", {
  fields: {
    name: text({ max: 80 }),
    role: text({ max: 80 }),
    photo: image({ required: false }),
    bio: text({ max: 200, required: false }),
    onTeam: boolean(),
  },
});

const clientLogos = collection("client-logos", {
  label: "Client logos",
  fields: {
    name: text({ max: 80 }),
    logo: image(),
    square: boolean(),
    transacted: boolean(),
  },
});

const supplierLogos = collection("supplier-logos", {
  label: "Supplier logos",
  fields: { name: text({ max: 80 }), logo: image(), square: boolean() },
});

const testimonials = collection("testimonials", {
  fields: {
    quote: text({ max: 600 }),
    name: text({ max: 80 }),
    role: text({ max: 80, required: false }),
    company: text({ max: 80, required: false }),
    logo: ref("client-logos", { required: false }),
    siteArea: text({ max: 10, required: false }),
    audiences: select({
      options: ["developers", "ecologists", "planners", "architects"],
      many: true,
      required: false,
    }),
  },
});

const plans = collection("plans", {
  fields: {
    name: text({ max: 60 }),
    price: text({ max: 40 }),
    note: text({ max: 120, required: false }),
    line: text({ max: 200 }),
    features: list(text({ max: 120 }), { max: 12 }),
    extra: text({ max: 200, required: false }),
    cta: link(),
    lead: boolean(),
  },
});

const faqCategories = collection("faq-categories", {
  label: "FAQ categories",
  title: "label",
  fields: {
    label: text({ max: 60 }),
    heading: text({ max: 120 }),
    slug: text({ max: 60 }),
  },
});

const faqs = collection("faqs", {
  label: "FAQs",
  fields: {
    question: text({ max: 200 }),
    answer: richText(),
    slug: text({ max: 120 }),
    category: ref("faq-categories"),
  },
});

const events = collection("events", {
  order: { field: "start" },
  fields: {
    title: text({ max: 120 }),
    sub: text({ max: 200, required: false }),
    start: date({ time: true }),
    minutes: number({ integer: true, min: 1 }),
    place: text({ max: 120 }),
    speaker: ref("people", { required: false }),
    photo: image({ required: false }),
    signUp: link({ required: false }),
    pastLinks: list(group({ label: text({ max: 60 }), link: link() }), {
      required: false,
    }),
  },
});

const listings = collection("listings", {
  order: { field: "name" },
  fields: {
    directory: select({ options: ["ecologists", "planners"] }),
    name: text({ max: 120 }),
    cieem: boolean(),
    address: list(text({ max: 120 }), { max: 4, required: false }),
    town: text({ max: 60 }),
    postcode: text({ max: 10 }),
    phone: text({ max: 30, required: false }),
    website: link({ required: false }),
    email: text({ max: 120, required: false }),
    regions: select({ options: REGIONS, many: true, min: 1 }),
    logo: image({ required: false }),
  },
});

const COLLECTIONS: CollectionDefinition[] = [
  people,
  clientLogos,
  supplierLogos,
  testimonials,
  plans,
  faqCategories,
  faqs,
  events,
  listings,
];

const faqBlock = block(
  "faq",
  { label: "FAQ" },
  {
    heading: text({ max: 120 }),
    questions: ref("faqs", { many: true, min: 1, max: 12 }),
  },
  () => null,
);

const prose = block(
  "prose",
  { label: "Prose" },
  { body: richText() },
  () => null,
);

const article = pageType("article", {
  allowedBlocks: [prose, faqBlock],
  fields: {
    kind: select({
      options: ["news", "guide", "report", "event", "case-study"],
    }),
    published: date(),
    author: ref("people"),
    summary: text({ max: 300 }),
  },
});

const doc = (value: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
});

describe("a directory-and-insights site's content model", () => {
  let editorId: string;
  let mediaId: string;
  const ids = new Map<string, string>();

  const collectionNamed = async (name: string): Promise<CollectionRecord> =>
    (await getCollectionByName(name)) as CollectionRecord;

  /** Save and publish a record through the CMS's write layer. */
  const live = async (
    name: string,
    content: Record<string, unknown>,
  ): Promise<string> => {
    const target = await collectionNamed(name);
    const saved = await saveRecordDraft({
      collection: target,
      recordId: null,
      content,
      baseRevisionId: null,
      actorId: editorId,
    });
    if (!saved.ok) {
      throw new Error(`${name}: ${JSON.stringify(saved, null, 2)}`);
    }
    const published = await publishRecord({
      collection: target,
      recordId: saved.recordId,
    });
    if (!published.ok) throw new Error(`${name}: publish refused`);
    return saved.recordId;
  };

  const logo = () => ({ mediaId, alt: "Logo" });

  beforeAll(async () => {
    await cleanupTestData(connection);
    for (const definition of COLLECTIONS) {
      await seedCollection(connection, definition);
    }
    await seedBlockType(connection, prose);
    await seedBlockType(connection, faqBlock);
    await seedPageType(connection, article);
    editorId = (await seedIdentity(connection, "editor@example.com")).id;
    const media = (await connection`
      INSERT INTO cms_media
        (object_key, content_type, byte_size, width, height, alt, variants)
      VALUES ('media/logo/original.webp', 'image/webp', 10, 800, 400,
              'Logo', ${jsonbValue([])})
      RETURNING id
    `) as { id: string }[];
    mediaId = media[0].id;

    ids.set(
      "ada",
      await live("people", {
        name: "Ada Lovelace",
        role: "Director",
        onTeam: true,
      }),
    );
    ids.set(
      "client",
      await live("client-logos", {
        name: "Northwind",
        logo: logo(),
        square: false,
        transacted: true,
      }),
    );
    await live("supplier-logos", {
      name: "Meadow Banks",
      logo: logo(),
      square: true,
    });
    await live("testimonials", {
      quote: "They found units in a week.",
      name: "Sam",
      logo: ids.get("client"),
      siteArea: "NCA-87",
      audiences: ["developers"],
    });
    await live("plans", {
      name: "BNG Core",
      price: "From £0",
      line: "Matched pricing.",
      features: ["Brokerage", "Legal pack"],
      cta: { type: "url", url: "/buy", label: "Get a quote" },
      lead: true,
    });
    ids.set(
      "developers",
      await live("faq-categories", {
        label: "Developers",
        heading: "For developers",
        slug: "developers",
      }),
    );
    ids.set(
      "general",
      await live("faq-categories", {
        label: "General",
        heading: "General questions",
        slug: "general",
      }),
    );
    for (const [question, category] of [
      ["What is BNG?", "general"],
      ["How do I buy units?", "developers"],
      ["How long does it take?", "developers"],
    ] as const) {
      ids.set(
        question,
        await live("faqs", {
          question,
          answer: doc("An answer."),
          slug: question.toLowerCase().replace(/[^a-z]+/g, "-"),
          category: ids.get(category),
        }),
      );
    }
    for (const [title, start] of [
      ["Lunch & Learn: March", "2026-03-12T12:30"],
      ["Lunch & Learn: January", "2027-01-14T12:30"],
      ["Lunch & Learn: February", "2027-02-11T12:30"],
    ] as const) {
      await live("events", {
        title,
        start,
        minutes: 45,
        place: "Online",
        speaker: ids.get("ada"),
      });
    }
    for (let index = 0; index < 25; index += 1) {
      await live("listings", {
        directory: index % 5 === 0 ? "planners" : "ecologists",
        name: `Firm ${String(index).padStart(2, "0")}`,
        cieem: index % 2 === 0,
        town: "Bristol",
        postcode: "BS1 1AA",
        regions: index % 3 === 0 ? ["south-west", "wales"] : ["south-west"],
      });
    }
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  const records = () =>
    createRecordReader({
      sql: connection,
      now: () => Date.now(),
      versionPollMs: 0,
      onSkip: (message) => {
        throw new Error(`unexpected skip: ${message}`);
      },
    });

  test("every collection is declared, edited and readable", async () => {
    const read = records();
    for (const definition of COLLECTIONS) {
      const { total } = await read.listRecords(definition);
      expect(total).toBeGreaterThan(0);
    }
  });

  test("the directory filters by region and CIEEM, and pages on the server", async () => {
    const read = records();
    const where = {
      directory: "ecologists",
      regions: "wales",
      cieem: true,
    } as const;
    const first = await read.listRecords(listings, {
      where,
      limit: 2,
      offset: 0,
    });
    expect(first.total).toBe(4);
    expect(first.records.map((record) => record.content.name)).toEqual([
      "Firm 06",
      "Firm 12",
    ]);
    const second = await read.listRecords(listings, {
      where,
      limit: 2,
      offset: 2,
    });
    expect(second.records.map((record) => record.content.name)).toEqual([
      "Firm 18",
      "Firm 24",
    ]);
  });

  test("the FAQ hub counts questions per category, and a block resolves its picks", async () => {
    const read = records();
    const developers = await read.listRecords(faqs, {
      where: { category: ids.get("developers") as string },
    });
    expect(developers.total).toBe(2);

    const picked = await read.getRecords(faqs, [
      ids.get("How long does it take?") as string,
      ids.get("What is BNG?") as string,
    ]);
    expect(picked.map((record) => record.content.question)).toEqual([
      "How long does it take?",
      "What is BNG?",
    ]);
  });

  test("the next event is a query by date", async () => {
    const [next] = (
      await records().listRecords(events, {
        where: { start: { gte: "2026-12-07T00:00" } },
        limit: 1,
      })
    ).records;
    expect(next?.content.title).toBe("Lunch & Learn: January");
    const past = await records().listRecords(events, {
      where: { start: { lt: "2026-12-07T00:00" } },
    });
    expect(past.records.map((record) => record.content.title)).toEqual([
      "Lunch & Learn: March",
    ]);
  });

  test("articles carry typed page fields, and the hub lists them by kind", async () => {
    for (const [url, kind, publishedOn] of [
      ["/insights/one", "news", "2026-11-01"],
      ["/insights/two", "guide", "2026-10-01"],
      ["/insights/three", "news", "2026-12-01"],
    ] as const) {
      const created = await createPage({
        pageType: "article",
        url,
        title: url,
      });
      if (!created.ok) throw new Error("create failed");
      const saved = await savePageDraft({
        pageId: created.page.id,
        content: {
          blocks: [
            {
              type: "faq",
              heading: "Questions",
              questions: [ids.get("What is BNG?")],
            },
          ],
          fields: {
            kind,
            published: publishedOn,
            author: ids.get("ada"),
            summary: "A summary.",
          },
        },
        baseRevisionId: null,
        actorId: editorId,
      });
      if (!saved.ok) throw new Error(JSON.stringify(saved));
      const published = await publishPage({ pageId: created.page.id });
      if (!published.ok) throw new Error("publish failed");
    }

    const pages = createCmsPages({
      sql: connection,
      now: () => Date.now(),
      versionPollMs: 0,
    });
    const news = await pages.listPages({
      type: "article",
      where: { kind: "news" },
      orderBy: { field: "published", direction: "desc" },
    });
    expect(news.total).toBe(2);
    expect(news.pages.map((page) => page.url)).toEqual([
      "/insights/three",
      "/insights/one",
    ]);
    expect(news.pages[0].fields.author).toBe(ids.get("ada"));
  });
});
