/**
 * The definitions the e2e site declares and publishes on deploy.
 *
 * This is the "site code" half of the contract: blocks, slots, menus, page
 * types, sections and sidebar links, written with the plugin's field vocabulary. Deploying is
 * `publish(sql, siteDefinitions)` — the same call `bunx billet-cms-publish`
 * makes (see `e2e/e2e.test.ts`) — after which the CMS builds its form from the
 * published metadata and never imports this file.
 */
import {
  block,
  boolean,
  collection,
  date,
  group,
  image,
  link,
  list,
  menu,
  number,
  pageType,
  ref,
  richText,
  section,
  select,
  sidebarLink,
  slot,
  tag,
  text,
  video,
} from "../packages/billet-cms/src/fields/index.ts";

export const hero = block(
  "hero",
  { label: "Hero" },
  {
    heading: text({ max: 120, label: "Heading" }),
    // `minWidth` guidance is enforced by the CMS when the draft is saved, so the
    // seeded media row has to be wide enough.
    photo: image({ label: "Photo", minWidth: 400 }),
  },
  (content) => ({ heading: content.heading, photo: content.photo }),
);

export const homeHero = slot("home.hero", hero, { label: "Home hero" });

export const textBlock = block(
  "text",
  { label: "Rich text" },
  { body: richText({ label: "Body" }) },
  (content) => ({ body: content.body }),
);

export const gallery = block(
  "gallery",
  { label: "Gallery" },
  {
    images: list(image({ label: "Image", minWidth: 400 }), {
      label: "Images",
      min: 1,
      max: 6,
    }),
  },
  (content) => ({ images: content.images }),
);

export const quote = block(
  "quote",
  { label: "Quote" },
  {
    text: text({ max: 400, label: "Quote" }),
    attribution: text({ max: 120, label: "Attribution" }),
    link: link({ label: "Link", required: false }),
  },
  (content) => ({
    text: content.text,
    attribution: content.attribution,
    link: content.link,
  }),
);

export const cta = block(
  "cta",
  { label: "Call to action" },
  {
    heading: text({ max: 120, label: "Heading" }),
    link: link({ label: "Button link" }),
  },
  (content) => ({ heading: content.heading, link: content.link }),
);

export const footerCta = slot("footer.cta", cta, {
  label: "Footer call to action",
});

/**
 * A repeated pair, which `list()` alone cannot hold. Here so the publish step
 * carries a `group` through real Postgres — the metadata tree, the nested
 * JSON Schema and the schema hash — rather than only through unit tests.
 */
export const steps = block(
  "steps",
  { label: "Steps" },
  {
    heading: text({ max: 120, label: "Heading" }),
    items: list(
      group({
        title: text({ max: 60, label: "Title" }),
        body: text({ max: 200, label: "Body" }),
      }),
      { label: "Steps", min: 1, max: 4 },
    ),
  },
);

/**
 * A button whose words live in the link itself.
 *
 * One link field, no separate text field: the editor shows the link's own
 * Button text inside the group, so the block is a banner with a call to action
 * and nothing to fill in twice.
 */
export const banner = block(
  "banner",
  { label: "Banner" },
  {
    link: link({ label: "Button link" }),
  },
);

/**
 * The video vocabulary in every placement it can take: a required video and an
 * optional one at the top level, a list of videos, and a group holding one.
 *
 * The optional one and the list also take uploads; the other two are links only,
 * so both kinds of control are on one form.
 *
 * The fixture page carries all four so the sandbox shows the control's saved,
 * empty and refused states in the page the story starts from, and the site's
 * renderer turns each stored `{provider, id, title}` into the same embed a real
 * site would publish.
 */
export const feature = block(
  "feature",
  { label: "Feature" },
  {
    heading: text({ max: 120, label: "Heading" }),
    clip: video({ label: "Clip" }),
    trailer: video({ label: "Trailer", required: false, upload: true }),
    clips: list(video({ label: "Clip", upload: true }), {
      label: "Clips",
      min: 1,
      max: 3,
    }),
    media: group(
      {
        heading: text({ max: 120, label: "Heading" }),
        clip: video({ label: "Clip" }),
      },
      { label: "Feature" },
    ),
  },
);

/**
 * Four collections, so the sandbox has records to edit: people (manual order,
 * a portrait), FAQ categories and FAQs (a ref, a `many` select), and events
 * (sorted by a date with a time, a boolean, a number).
 */
export const people = collection("people", {
  label: "People",
  fields: {
    name: text({ max: 80, label: "Name" }),
    role: text({ max: 80, label: "Role", required: false }),
    portrait: image({ label: "Portrait", required: false }),
  },
});

export const faqCategories = collection("faq-categories", {
  label: "FAQ categories",
  fields: { name: text({ max: 60, label: "Name" }) },
});

export const faqs = collection("faqs", {
  label: "FAQs",
  fields: {
    question: text({ max: 200, label: "Question" }),
    answer: richText({ label: "Answer" }),
    category: ref("faq-categories", { label: "Category" }),
    audience: select({
      label: "Audience",
      options: [
        { value: "clients", label: "Clients" },
        { value: "partners", label: "Partners" },
      ],
      many: true,
      required: false,
    }),
    tags: tag({ label: "Tags", many: true, required: false }),
  },
});

export const events = collection("events", {
  label: "Events",
  order: { field: "start" },
  fields: {
    title: text({ max: 120, label: "Title" }),
    start: date({ time: true, label: "Starts" }),
    online: boolean({ label: "Online", required: false }),
    capacity: number({
      integer: true,
      min: 1,
      label: "Capacity",
      required: false,
    }),
    host: ref("people", { label: "Host", required: false }),
  },
});

/** A block that shows records: a heading and FAQs picked in order. */
export const faqBlock = block(
  "faq",
  { label: "FAQ" },
  {
    heading: text({ max: 120, label: "Heading" }),
    questions: ref("faqs", { many: true, label: "Questions" }),
  },
);

export const landing = pageType("landing", {
  label: "Landing",
  allowedBlocks: [
    hero,
    textBlock,
    gallery,
    quote,
    cta,
    steps,
    banner,
    feature,
    faqBlock,
  ],
  requiredBlocks: [],
  limits: { hero: { max: 1, position: "top" } },
});

export const article = pageType("article", {
  label: "Article",
  allowedBlocks: [textBlock, quote, gallery],
  requiredBlocks: [textBlock],
  // Optional, so the fixture's existing articles stay valid without them.
  fields: {
    kind: select({
      label: "Kind",
      options: ["note", "case-study"],
      required: false,
    }),
    publishedOn: date({ label: "Published on", required: false }),
    author: ref("people", { label: "Author", required: false }),
  },
});

/**
 * Two sections over the fixture site's pages, so the Pages list shows both
 * kinds of grouping: `/work` and any future `/case-study-…` page under "Case
 * studies", the journal and its article pages under "Journal", and `/about`
 * left over under its page type ("Landing").
 */
export const sections = [
  section("case-studies", {
    label: "Case studies",
    paths: ["/case-study-*", "/work"],
  }),
  section("journal", {
    label: "Journal",
    paths: ["/journal", "/journal/**", "/draft-*", "/long-title"],
  }),
];

/** The site's header navigation: a heading over links, two levels at most. */
export const headerMenu = menu("header", {
  label: "Top menu",
  depth: 2,
  max: 8,
});

/** The site's own screens an editor reaches from the CMS sidebar. */
export const sidebarLinks = [
  sidebarLink({ label: "Editors", href: "/admin/editors", icon: "users" }),
  sidebarLink({ label: "Your account", href: "/account", icon: "user" }),
];

export const siteDefinitions = {
  blocks: [
    hero,
    textBlock,
    gallery,
    quote,
    cta,
    steps,
    banner,
    feature,
    faqBlock,
  ],
  slots: [homeHero, footerCta],
  menus: [headerMenu],
  pageTypes: [landing, article],
  sections,
  collections: [people, faqCategories, faqs, events],
  sidebarLinks,
};
