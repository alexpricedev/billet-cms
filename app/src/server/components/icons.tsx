/**
 * The CMS's interface icons: the nav, the rich text toolbar, the Up/Down
 * arrows, a menu item's indent and outdent, the "opens in a new tab" mark, and
 * the set a site's sidebar links pick from.
 *
 * They are Lucide's line icons (https://lucide.dev), copied from
 * `lucide-static` 1.89.0 rather than installed: a handful of paths does not
 * earn a dependency. To add one, take its `<path d>` values from
 * `https://cdn.jsdelivr.net/npm/lucide-static@1.89.0/icons/<name>.svg`; a
 * `<line>`, `<rect>` or `<circle>` is rewritten as the equivalent path so
 * every icon is a list of `d` strings.
 *
 * Lucide is ISC licensed. Copyright (c) for portions of Lucide are held by
 * Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for
 * Lucide are held by Lucide Contributors 2022. Permission to use, copy,
 * modify, and/or distribute this software for any purpose with or without fee
 * is hereby granted, provided that the above copyright notice and this
 * permission notice appear in all copies.
 *
 * Decorative only: every icon is `aria-hidden`, so the control it sits in
 * must name itself (visible text or an `aria-label`).
 */

const ICONS = {
  // Nav
  house: [
    "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8",
    "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  ],
  "file-text": [
    "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z",
    "M14 2v5a1 1 0 0 0 1 1h5",
    "M10 9H8",
    "M16 13H8",
    "M16 17H8",
  ],
  video: [
    "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5",
    // <rect x=2 y=6 width=14 height=12 rx=2>.
    "M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z",
  ],
  "file-down": [
    "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z",
    "M14 2v5a1 1 0 0 0 1 1h5",
    "M12 18v-6",
    "m9 15 3 3 3-3",
  ],
  blocks: [
    "M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2",
    // <rect x=14 y=2 width=8 height=8 rx=1>.
    "M15 2h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
  ],
  "list-tree": [
    "M8 5h13",
    "M13 12h8",
    "M13 19h8",
    "M3 10a2 2 0 0 0 2 2h3",
    "M3 5v12a2 2 0 0 0 2 2h3",
  ],
  layers: [
    "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z",
    "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12",
    "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17",
  ],
  image: [
    // <rect x=3 y=3 width=18 height=18 rx=2> and <circle cx=9 cy=9 r=2>.
    "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
    "M7 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
    "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21",
  ],
  download: [
    "M12 15V3",
    "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
    "m7 10 5 5 5-5",
  ],
  tag: [
    "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z",
    // <circle cx=7.5 cy=7.5 r=.5>.
    "M7 7.5a.5.5 0 1 0 1 0a.5.5 0 1 0-1 0",
  ],
  plug: [
    "M12 22v-5",
    "M15 8V2",
    "M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z",
    "M9 8V2",
  ],
  menu: ["M4 5h16", "M4 12h16", "M4 19h16"],
  // Rich text toolbar
  bold: [
    "M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8",
  ],
  // Three <line>s.
  italic: ["M19 4h-9", "M14 20H5", "M15 4 9 20"],
  "heading-2": [
    "M4 12h8",
    "M4 18V6",
    "M12 18V6",
    "M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1",
  ],
  "heading-3": [
    "M4 12h8",
    "M4 18V6",
    "M12 18V6",
    "M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2",
    "M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2",
  ],
  "heading-4": [
    "M12 18V6",
    "M17 10v3a1 1 0 0 0 1 1h3",
    "M21 10v8",
    "M4 12h8",
    "M4 18V6",
  ],
  list: [
    "M3 5h.01",
    "M3 12h.01",
    "M3 19h.01",
    "M8 5h13",
    "M8 12h13",
    "M8 19h13",
  ],
  "list-ordered": [
    "M11 5h10",
    "M11 12h10",
    "M11 19h10",
    "M4 4h1v5",
    "M4 9h2",
    "M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02",
  ],
  link: [
    "m11 6 1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13",
    "m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11",
    "m9 15 6-6",
  ],
  // Move a block, a list row or a record
  "arrow-up": ["m5 12 7-7 7 7", "M12 19V5"],
  "arrow-down": ["M12 5v14", "m19 12-7 7-7-7"],
  // Nest a menu item under the one above it, or lift it back out
  "indent-increase": ["M21 5H11", "M21 12H11", "M21 19H11", "m3 8 4 4-4 4"],
  "indent-decrease": ["M21 5H11", "M21 12H11", "M21 19H11", "m7 8-4 4 4 4"],
  // A row that opens in place
  "chevron-right": ["m9 18 6-6-6-6"],
  // Add a menu item
  plus: ["M5 12h14", "M12 5v14"],
  // The site this CMS edits
  globe: [
    "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
    "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20",
    "M2 12h20",
  ],
  // Opens in a new tab
  "external-link": [
    "M15 3h6v6",
    "M10 14 21 3",
    "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
  ],
  // A site's own sidebar links (SIDEBAR_LINK_ICONS in the contract), beside
  // link, external-link, globe, house and file-text above
  users: [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M16 3.128a4 4 0 0 1 0 7.744",
    "M22 21v-2a4 4 0 0 0-3-3.87",
    "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  ],
  user: [
    "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2",
    "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  ],
  settings: [
    "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915",
    "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  ],
  "chart-column": [
    "M3 3v16a2 2 0 0 0 2 2h16",
    "M18 17V9",
    "M13 17V5",
    "M8 17v-3",
  ],
  inbox: [
    "M22 12h-6l-2 3h-4l-2-3H2",
    "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11",
  ],
  mail: [
    "m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7",
    "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2",
  ],
  calendar: [
    "M8 2v3",
    "M16 2v3",
    "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2",
    "M3 9h18",
  ],
  "circle-help": [
    "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
    "M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5",
    "M12 17h.01",
  ],
} as const satisfies Record<string, readonly string[]>;

export type IconName = keyof typeof ICONS;

export const Icon = ({
  name,
  size = 16,
  className,
}: {
  name: IconName;
  /** Rendered width and height in px; the drawing is on Lucide's 24px grid. */
  size?: number;
  className?: string;
}) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    className={className}
  >
    {ICONS[name].map((d) => (
      <path key={d} d={d} />
    ))}
  </svg>
);
