/**
 * Northwind Studio's content, as plain data with fixed ids and timestamps.
 *
 * `ux/personas.md` is the source of truth for what is here. Every row is written
 * by SQL (`load.ts`), because the CMS's own services mint ids and use `now()`.
 */
import { imageId } from "./images.ts";
import { PERSONAS } from "./personas.ts";

const persona = (key: string): string => {
  const found = PERSONAS.find((candidate) => candidate.key === key);
  if (!found) throw new Error(`Unknown persona "${key}"`);
  return found.id;
};

export const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  })),
});

/** 200 UTF-16 code units (the limit the CMS enforces), emoji included. */
export const LONG_TITLE = (() => {
  const prefix = "🌊🚢 Northwind field notes: ";
  const filler =
    "what we learned shipping websites for harbours, boats and the people who love them ";
  let title = prefix;
  while (title.length < 198) title += filler;
  return `${title.slice(0, 198)}🌅`;
})();

export const SLOT_IDS = {
  "home.hero": "60000000-0000-4000-8000-000000000001",
  "footer.cta": "60000000-0000-4000-8000-000000000002",
} as const;

export const MENU_IDS = {
  header: "61000000-0000-4000-8000-000000000001",
} as const;

export const PAGE_IDS = {
  about: "30000000-0000-4000-8000-000000000001",
  work: "30000000-0000-4000-8000-000000000002",
  draftIdeas: "30000000-0000-4000-8000-000000000003",
  longTitle: "30000000-0000-4000-8000-000000000004",
} as const;

const revisionId = (n: number): string =>
  `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export interface FixtureRevision {
  id: string;
  targetType: "page" | "slot" | "record" | "menu";
  targetId: string;
  content: Record<string, unknown>;
  createdBy: string;
  /** The connected app that saved it; left out when a person did. */
  connector?: string;
  createdAt: string;
}

const photo = (key: string) => ({ mediaId: imageId(key) });

export const REVISIONS: readonly FixtureRevision[] = [
  // home.hero: published R1, then a newer draft R2.
  {
    id: revisionId(1),
    targetType: "slot",
    targetId: SLOT_IDS["home.hero"],
    content: { heading: "We make websites that last", photo: photo("harbour") },
    createdBy: persona("priya"),
    createdAt: "2026-01-10T09:00:00.000Z",
  },
  {
    id: revisionId(2),
    targetType: "slot",
    targetId: SLOT_IDS["home.hero"],
    content: {
      heading: "Websites that outlast the trend",
      photo: photo("harbour"),
    },
    createdBy: persona("leo"),
    connector: "Claude",
    createdAt: "2026-01-12T16:30:00.000Z",
  },
  // footer.cta: published.
  {
    id: revisionId(3),
    targetType: "slot",
    targetId: SLOT_IDS["footer.cta"],
    content: {
      heading: "Have a project in mind?",
      link: {
        type: "url",
        url: "mailto:hello@example.com",
        label: "Say hello",
      },
    },
    createdBy: persona("priya"),
    createdAt: "2026-01-10T09:10:00.000Z",
  },
  // /about: published.
  {
    id: revisionId(4),
    targetType: "page",
    targetId: PAGE_IDS.about,
    content: {
      blocks: [
        { type: "hero", heading: "About Northwind", photo: photo("team") },
        // The video vocabulary in every placement: a required clip and an
        // optional trailer at the top level, a list of clips and a group with
        // its own clip. One block exercises all four in the editor and on the
        // site, and gives the story's editor a published video to start from.
        {
          type: "feature",
          heading: "A film about the harbour",
          clip: {
            provider: "youtube",
            id: "M7lc1UVf-VE",
            title: "Northwind Studio showreel",
          },
          trailer: {
            provider: "vimeo",
            id: "76979871",
            title: "A walk around the boatyard",
          },
          clips: [
            {
              provider: "youtube",
              id: "aqz-KE-bpKQ",
              title: "Big Buck Bunny",
            },
            {
              provider: "vimeo",
              id: "1084537",
              title: "Making the ferry timetable",
            },
          ],
          media: {
            heading: "Inside the workshop",
            clip: {
              provider: "vimeo",
              id: "22439234",
              title: "Inside the workshop",
            },
          },
        },
        {
          type: "text",
          body: doc(
            "Northwind Studio is four people who build small, fast websites.",
            "We work with harbours, makers and anyone who wants a site that stays up.",
          ),
        },
        { type: "gallery", images: [photo("team")] },
        {
          type: "quote",
          text: "They shipped on time and the site has never gone down.",
          attribution: "A happy harbourmaster",
        },
        // A banner whose button text lives in the link itself: one Button text
        // inside the link group, and no separate text field to fill in twice.
        {
          type: "banner",
          link: {
            type: "page",
            pageId: PAGE_IDS.work,
            label: "Start a project",
          },
        },
        {
          type: "cta",
          heading: "Want to work together?",
          link: { type: "page", pageId: PAGE_IDS.work, label: "See our work" },
        },
      ],
    },
    createdBy: persona("priya"),
    createdAt: "2026-01-11T11:00:00.000Z",
  },
  // /work: three revisions; the second is published, the third is a draft.
  {
    id: revisionId(5),
    targetType: "page",
    targetId: PAGE_IDS.work,
    content: {
      blocks: [
        { type: "hero", heading: "Our work", photo: photo("project") },
        { type: "text", body: doc("A first pass at the work page.") },
      ],
    },
    createdBy: persona("priya"),
    createdAt: "2026-01-11T12:00:00.000Z",
  },
  {
    id: revisionId(6),
    targetType: "page",
    targetId: PAGE_IDS.work,
    content: {
      blocks: [
        { type: "hero", heading: "Selected work", photo: photo("project") },
        {
          type: "text",
          body: doc(
            "Three recent projects, from a ferry timetable to a boatyard shop.",
          ),
        },
        { type: "gallery", images: [photo("project"), photo("team")] },
      ],
    },
    createdBy: persona("leo"),
    createdAt: "2026-01-13T10:00:00.000Z",
  },
  {
    id: revisionId(7),
    targetType: "page",
    targetId: PAGE_IDS.work,
    content: {
      blocks: [
        { type: "hero", heading: "Selected work", photo: photo("project") },
        {
          type: "text",
          body: doc("Oops: this draft deleted the project list by mistake."),
        },
      ],
    },
    createdBy: persona("leo"),
    createdAt: "2026-01-14T08:45:00.000Z",
  },
  // /draft-ideas: never published.
  {
    id: revisionId(8),
    targetType: "page",
    targetId: PAGE_IDS.draftIdeas,
    content: {
      blocks: [
        {
          type: "text",
          body: doc("Notes toward a new homepage. Not ready to show anyone."),
        },
        { type: "gallery", images: [photo("sketch")] },
      ],
    },
    createdBy: persona("zofia"),
    createdAt: "2026-01-12T08:30:00.000Z",
  },
  // The 200-character, emoji title page: published.
  {
    id: revisionId(9),
    targetType: "page",
    targetId: PAGE_IDS.longTitle,
    content: {
      blocks: [
        {
          type: "text",
          body: doc("A page whose title is as long as the editor allows."),
        },
      ],
    },
    createdBy: persona("zofia"),
    createdAt: "2026-01-12T09:00:00.000Z",
  },
  // The header menu: published. A heading over two links, then a page link
  // whose words are the page's own title.
  {
    id: revisionId(10),
    targetType: "menu",
    targetId: MENU_IDS.header,
    content: {
      items: [
        {
          label: "Studio",
          children: [
            {
              label: "About us",
              link: { type: "page", pageId: PAGE_IDS.about },
            },
            {
              label: "Field notes",
              link: { type: "page", pageId: PAGE_IDS.longTitle },
            },
          ],
        },
        { link: { type: "page", pageId: PAGE_IDS.work } },
      ],
    },
    createdBy: persona("priya"),
    createdAt: "2026-01-13T11:00:00.000Z",
  },
];

export interface FixturePage {
  id: string;
  pageType: string;
  url: string;
  title: string;
  seoDescription: string | null;
  publishedRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export const PAGES: readonly FixturePage[] = [
  {
    id: PAGE_IDS.about,
    pageType: "landing",
    url: "/about",
    title: "About Northwind",
    seoDescription: "Four people who build small, fast websites.",
    publishedRevisionId: revisionId(4),
    createdAt: "2026-01-11T10:00:00.000Z",
    updatedAt: "2026-01-11T11:00:00.000Z",
  },
  {
    id: PAGE_IDS.work,
    pageType: "landing",
    url: "/work",
    title: "Our work",
    seoDescription: null,
    publishedRevisionId: revisionId(6),
    createdAt: "2026-01-11T11:30:00.000Z",
    updatedAt: "2026-01-13T10:00:00.000Z",
  },
  {
    id: PAGE_IDS.draftIdeas,
    pageType: "article",
    url: "/draft-ideas",
    title: "Draft ideas",
    seoDescription: null,
    publishedRevisionId: null,
    createdAt: "2026-01-12T08:00:00.000Z",
    updatedAt: "2026-01-12T08:30:00.000Z",
  },
  {
    id: PAGE_IDS.longTitle,
    pageType: "article",
    url: "/long-title",
    title: LONG_TITLE,
    seoDescription: null,
    publishedRevisionId: revisionId(9),
    createdAt: "2026-01-12T08:50:00.000Z",
    updatedAt: "2026-01-12T09:00:00.000Z",
  },
];

/** `/our-work` was this page's first URL; it now redirects to `/work`. Not `/studio`: story 08 moves `/about` there. */
export const REDIRECTS = [
  {
    id: "40000000-0000-4000-8000-000000000001",
    fromPath: "/our-work",
    toPageId: PAGE_IDS.work,
    createdAt: "2026-01-11T11:30:00.000Z",
  },
] as const;

export const SLOT_PUBLISHED = {
  "home.hero": revisionId(1),
  "footer.cta": revisionId(3),
} as const;

export const MENU_PUBLISHED = {
  header: revisionId(10),
} as const;

export const EXPORT_TOKENS = [
  {
    id: "50000000-0000-4000-8000-000000000001",
    label: "Preview environment",
    createdBy: persona("ade"),
    createdAt: "2026-01-09T12:00:00.000Z",
    lastUsedAt: "2026-01-15T07:00:00.000Z",
    revokedAt: null,
    live: true,
  },
  {
    id: "50000000-0000-4000-8000-000000000002",
    label: "Old laptop",
    createdBy: persona("ade"),
    createdAt: "2026-01-02T12:00:00.000Z",
    lastUsedAt: "2026-01-05T09:00:00.000Z",
    revokedAt: "2026-01-08T17:00:00.000Z",
    live: false,
  },
] as const;

/** Every definition row's fixed `created_at`/`updated_at`. */
/**
 * Records in the four sandbox collections (`e2e/cms.config.ts`). Most are
 * published; one FAQ has a newer draft ("changed"), one is a draft that was
 * never published, and one event is unpublished, so the Collections screen
 * shows every state.
 */
export const RECORD_IDS = {
  priya: "80000000-0000-4000-8000-000000000001",
  leo: "80000000-0000-4000-8000-000000000002",
  buying: "80000000-0000-4000-8000-000000000011",
  working: "80000000-0000-4000-8000-000000000012",
  faqCost: "80000000-0000-4000-8000-000000000021",
  faqTimeline: "80000000-0000-4000-8000-000000000022",
  faqHosting: "80000000-0000-4000-8000-000000000023",
  faqDraft: "80000000-0000-4000-8000-000000000024",
  meetup: "80000000-0000-4000-8000-000000000031",
  webinar: "80000000-0000-4000-8000-000000000032",
  openDay: "80000000-0000-4000-8000-000000000033",
} as const;

export interface FixtureRecord {
  id: string;
  collection: string;
  title: string;
  position: number;
  /** Every revision, oldest first. */
  revisions: { content: Record<string, unknown>; createdBy: string }[];
  /** Which revision (index into `revisions`) is live, or null for none. */
  published: number | null;
}

const RECORD_SPECS: readonly FixtureRecord[] = [
  {
    id: RECORD_IDS.priya,
    collection: "people",
    title: "Priya Shah",
    position: 1,
    revisions: [
      {
        content: {
          name: "Priya Shah",
          role: "Studio lead",
          portrait: photo("portrait"),
        },
        createdBy: persona("priya"),
      },
    ],
    published: 0,
  },
  {
    id: RECORD_IDS.leo,
    collection: "people",
    title: "Leo Marsh",
    position: 2,
    revisions: [
      {
        content: { name: "Leo Marsh", role: "Designer" },
        createdBy: persona("priya"),
      },
    ],
    published: 0,
  },
  {
    id: RECORD_IDS.buying,
    collection: "faq-categories",
    title: "Starting a project",
    position: 1,
    revisions: [
      { content: { name: "Starting a project" }, createdBy: persona("priya") },
    ],
    published: 0,
  },
  {
    id: RECORD_IDS.working,
    collection: "faq-categories",
    title: "Working together",
    position: 2,
    revisions: [
      { content: { name: "Working together" }, createdBy: persona("priya") },
    ],
    published: 0,
  },
  {
    id: RECORD_IDS.faqCost,
    collection: "faqs",
    title: "What does a website cost?",
    position: 1,
    revisions: [
      {
        content: {
          question: "What does a website cost?",
          answer: doc("Most projects land between £8k and £20k."),
          category: RECORD_IDS.buying,
          audience: ["clients"],
        },
        createdBy: persona("priya"),
      },
    ],
    published: 0,
  },
  {
    id: RECORD_IDS.faqTimeline,
    collection: "faqs",
    title: "How long does it take?",
    position: 2,
    revisions: [
      {
        content: {
          question: "How long does it take?",
          answer: doc("Six to ten weeks from kickoff to launch."),
          category: RECORD_IDS.buying,
          audience: ["clients"],
        },
        createdBy: persona("priya"),
      },
      {
        content: {
          question: "How long does a project take?",
          answer: doc("Usually six to ten weeks, sometimes faster."),
          category: RECORD_IDS.buying,
          audience: ["clients", "partners"],
        },
        createdBy: persona("leo"),
      },
    ],
    published: 0,
  },
  {
    id: RECORD_IDS.faqHosting,
    collection: "faqs",
    title: "Do you host the site?",
    position: 3,
    revisions: [
      {
        content: {
          question: "Do you host the site?",
          answer: doc("Yes, or we hand it over to your own team."),
          category: RECORD_IDS.working,
          audience: ["clients", "partners"],
        },
        createdBy: persona("leo"),
      },
    ],
    published: 0,
  },
  {
    id: RECORD_IDS.faqDraft,
    collection: "faqs",
    title: "Can you work with our agency?",
    position: 4,
    revisions: [
      {
        content: {
          question: "Can you work with our agency?",
          answer: doc("Draft: check with Priya before publishing."),
          category: RECORD_IDS.working,
          audience: ["partners"],
        },
        createdBy: persona("zofia"),
      },
    ],
    published: null,
  },
  {
    id: RECORD_IDS.meetup,
    collection: "events",
    title: "Harbour design meetup",
    position: 1,
    revisions: [
      {
        content: {
          title: "Harbour design meetup",
          start: "2027-02-11T18:30",
          online: false,
          capacity: 40,
          host: RECORD_IDS.priya,
        },
        createdBy: persona("priya"),
      },
    ],
    published: 0,
  },
  {
    id: RECORD_IDS.webinar,
    collection: "events",
    title: "Accessible websites webinar",
    position: 2,
    revisions: [
      {
        content: {
          title: "Accessible websites webinar",
          start: "2027-01-20T12:00",
          online: true,
          host: RECORD_IDS.leo,
        },
        createdBy: persona("leo"),
      },
    ],
    published: 0,
  },
  {
    id: RECORD_IDS.openDay,
    collection: "events",
    title: "Studio open day",
    position: 3,
    revisions: [
      {
        content: {
          title: "Studio open day",
          start: "2027-03-06T10:00",
          online: false,
          capacity: 25,
        },
        createdBy: persona("zofia"),
      },
    ],
    published: null,
  },
];

const RECORD_REVISION_BASE = 100;
const RECORDS_AT = Date.parse("2026-01-15T09:00:00.000Z");

/** Each record's revisions, with fixed ids and timestamps a minute apart. */
export const RECORD_REVISIONS: readonly FixtureRevision[] = (() => {
  let n = RECORD_REVISION_BASE;
  return RECORD_SPECS.flatMap((record) =>
    record.revisions.map((revision) => {
      n += 1;
      return {
        id: revisionId(n),
        targetType: "record" as const,
        targetId: record.id,
        content: revision.content,
        createdBy: revision.createdBy,
        createdAt: new Date(
          RECORDS_AT + (n - RECORD_REVISION_BASE) * 60_000,
        ).toISOString(),
      };
    }),
  );
})();

export const RECORDS = RECORD_SPECS.map((record) => {
  const revisions = RECORD_REVISIONS.filter((r) => r.targetId === record.id);
  return {
    ...record,
    publishedRevisionId:
      record.published === null ? null : revisions[record.published].id,
    createdBy: record.revisions[0].createdBy,
    createdAt: revisions[0].createdAt,
    updatedAt: revisions[revisions.length - 1].createdAt,
  };
});

export const DEFINITIONS_AT = "2026-01-05T09:00:00.000Z";
export const CONTENT_VERSION = 42;
