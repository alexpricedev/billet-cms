import { describe, expect, test } from "bun:test";
import { Glob } from "bun";

// The guardrails on client code, as a test rather than a paragraph. Billet's
// client has three tiers — plain forms with redirects, forms enhanced with a
// server-rendered fragment, and presentation over rows already on the page —
// and everything below is what stops a fourth tier appearing: a client that
// fetches JSON, builds its own markup, and holds domain state. See CLAUDE.md,
// "Client code has three tiers". Raise a budget or add an exemption only with
// the reason written next to it.

const CLIENT = "src/client";
const SERVER = "src/server";

// The places the client talks to the server and parses what comes back. The
// request helper is the enhanced-form protocol; the image picker is the third
// recorded exception (AGENTS.md) — a library grid, alt search, paging and a
// drop zone cannot be a server-rendered form. `upload-shared.ts` holds that
// exception's upload half for the picker and the Media page's staged tiles; it
// is confined to `POST /cms/media`. Both build every tile with
// createElement/textContent. `video-upload.ts` is the same exception for a
// video, which takes long enough to need progress and a way to stop: three
// upload routes, and one `<option>` built the same way.
const NETWORK_AND_MARKUP_ALLOWED = new Set([
  `${CLIENT}/reactive/request.ts`,
  `${CLIENT}/image-picker.ts`,
  `${CLIENT}/upload-shared.ts`,
  `${CLIENT}/video-upload.ts`,
]);

// Minified bytes for the main entry point. It is 5,292 bytes (5.17 KiB) at the
// time of writing, and an application component costs 1–2 KiB — contact-directory
// and a two-part comment thread, built to test this layer, cost 1.6 KiB and
// 2.2 KiB.
//
// So the headroom is the number that matters, not the ceiling: 16,000 bytes
// (15.6 KiB) leaves room for roughly five more components at that size before a
// deliberate decision is needed. It was 12,000 bytes when main.js was about
// 9.1 KB, which sounds generous but left room for barely one more component,
// and the next one tripped a failure message accusing code that was doing
// exactly what this layer is for. Raise it again only with the same arithmetic
// written down — the number moving is the signal that something is being built
// on the client that belongs on the server.
const MAIN_BUNDLE_BUDGET_BYTES = 16_000;

// Minified bytes for the block editor, `cms-form.ts`. It is 12,840 bytes
// (12.54 KiB) at the time of writing, after the shared image picker replaced the
// reuse `<select>`, its options template and the image-field handlers. This is the one recorded exception to "the
// client is presentation only" (AGENTS.md): a contenteditable rich-text field,
// repeatable rows and the media focal picker need client JS, and the script is
// kept to walking the server-rendered DOM back into the hidden `content` field.
// 14,000 bytes leaves room for a small editor feature before a deliberate
// decision is needed — the same arithmetic as the main bundle above, and the
// number moving is the signal that the editor is growing into an application.
// It was 12,000 when the bundle was 9,803; the editor has since added the page
// block controls (move, remove, the Add-limit state) and the "no blocks yet"
// toggle, which is the tier-3 work this budget is meant to accommodate rather
// than the start of an application.
//
// The last rise, 13,500 → 14,000, is the link field's fixes: dropping New tab
// for Email and Phone, compacting the phone number's spaces to the `tel:`
// allowlist, keeping a page link that has only hover text, and re-naming the
// radios in a cloned list row so two rows are not one browser radio group. It
// measured 13,863, so the old budget had no room for this. Raise it again only
// with the same arithmetic written down.
//
// The rise 14,000 → 14,300 was the long text field: a `max` over 120 renders a
// textarea, and the client collapses pasted line breaks to single spaces on
// save, counts it like the input, grows it on first paint and as the editor
// types (including in cloned list rows and blocks), and keeps Enter from adding
// a break. It measured 14,133.
//
// This rise, 14,300 → 14,600, is the review of that work: a box with no layout
// (in a collapsed `<details>`) is left un-grown instead of being pinned to zero
// height; a ResizeObserver re-grows it when its width changes, so a narrowed
// window, a rotated phone or a late web font re-wraps to a taller box; and the
// live counter counts the same collapsed string the save stores. It measures
// 14,509, so the old budget had no room for this. 14,600 keeps a few lines'
// headroom; the number moving is still the signal, so raise it again only with
// the same arithmetic written down.
//
// The Add block menu (open/close, arrows, Enter/Space, Escape, outside click)
// replaced the per-type button loop and its hint state, so the bundle measures
// 14,322 even with the menu in it — inside the existing budget, and no rise was
// needed.
//
// This rise, 14,600 → 15,300, is clearing a field's server error as the editor
// fixes it: the control group the change landed in drops its `aria-invalid` and
// the server's message once the value changes, and a length error waits for the
// count to come back within the limit before the counter takes over again. It
// measures 15,135, so the old budget had no room for this. 15,300 keeps a few
// lines' headroom; the number moving is still the signal, so raise it again
// only with the same arithmetic written down.
//
// This rise, 15,300 → 15,700, is placing the Add block menu where it fits: on
// open it measures the room between the sticky top bar (only when that bar
// spans the viewport) and the button, and sets `data-placement="below"` when
// the menu is taller than that room. It measures 15,586, so the old budget had
// no room for this. 15,700 keeps a few lines' headroom; the number moving is
// still the signal, so raise it again only with the same arithmetic written
// down.
//
// This rise, 15,700 → 16,500, is keeping a link's entries after a refused
// save: an empty destination no longer throws the whole link away, so a
// required link posts its chosen type and the server names the missing part.
// That must leave a container the editor never touched alone, so the script
// also reads the placeholder row an empty list renders and an optional group's
// marker. It measured 15,586 before this change and 16,449 after it; the first
// half of the fix alone measured 15,697, which fitted the old 15,700 with 3
// bytes to spare rather than overflowing it. 16,500 keeps a few lines'
// headroom; the number moving is still the signal, so raise it again only with
// the same arithmetic written down.
//
// This rise, 16,500 → 17,200, is the video field: the script reads its two
// boxes back into `{ url, title }` for the server to parse, and reuses the
// required-blank and untouched-container rules the link field already needed.
// It measures 16,840, so the old budget had no room for this. 17,200 keeps a
// few lines' headroom; the number moving is still the signal, so raise it again
// only with the same arithmetic written down.
//
// This rise, 17,200 → 18,000, is collections (contract 0.14): five new field
// kinds read back from their one input each (date, number, yes/no, select and
// ref — a many ref reuses the list control), and Up/Down on a list row, which
// moves a neighbour around the row so nothing is rebuilt or renumbered. It
// measures 17,763, so the old budget had no room for this. 18,000 keeps a few
// lines' headroom; raise it again only with the same arithmetic written down.
//
// This rise, 18,000 → 18,600, is a many ref's Add all: one click fills the
// list with every record its picker offers, filling empty rows before adding
// one, skipping records already picked and stopping at the maximum, and the
// Add-limit state now covers that button as well. It measured 17,866 before
// and 18,476 after. 18,600 keeps a few lines' headroom; raise it again only
// with the same arithmetic written down.
//
// This rise, 18,600 → 18,900, is the slide on Up/Down: a moved row or block
// animates from where it was (measure, swap, `animate` the offset back to
// zero), skipped under reduced motion. Presentation only; the DOM order is
// final before it starts. It measured 18,476 before and 18,767 after.
//
// This rise, 18,900 → 19,100, is the same slide on Remove: the row or block
// leaves at once, and what was below it (later rows, the list's Add buttons,
// later blocks, the Add block control) slides up into the gap. It measured
// 18,767 before and 18,933 after.
//
// This rise, 19,100 → 19,800, is the removed row or block's exit: an inert,
// aria-hidden copy takes its place, fades, then closes its gap, so what was
// below moves up with the space rather than over it. Its selects' choices are
// copied across (a clone drops them) and its ids, names and `data-*` hooks are
// stripped so nothing counts or submits it; the Add limit counts real rows for
// the same reason. The real element is gone before the copy appears. It
// measured 18,933 before and 19,700 after.
//
// This rise, 19,800 → 22,500, is a ref's search box: a collection of 150 FAQs
// is a dropdown nobody can scroll through, so the server renders its records
// as a list beside a search box as well as the select, and the script swaps
// them, filters the list as the editor types (case and accents ignored), and
// gives it the combobox keyboard: arrows, Enter, Escape, with the active row
// announced through `aria-activedescendant`. A pick writes the select, which
// the form still saves. It measured 19,700 before and 22,371 after; a first
// draft measured 23,027, and sharing one lookup across the six listeners
// brought it down. 22,500 keeps a few lines' headroom; raise it again only
// with the same arithmetic written down.
//
// This rise, 22,500 → 23,000, is a link to a file: the link field's File
// destination is read like a page's, and the rich text toolbar's File menu
// wraps the selection in an anchor to `#cms-file-<id>` that the serializer
// reads back as `attrs.fileId`, since a file link stores the id and never a
// URL a replace would break. It measured 22,378 before and 22,828 after. An
// uploaded video's id is read the same way, which took it to 22,895, and
// keeping a saved one while uploads are off took it to 22,980.
const CMS_FORM_BUNDLE_BUDGET_BYTES = 23_000;

// Minified bytes for the shared image picker, `image-picker.ts`, including the
// `upload-shared.ts` it imports. It is 9,988 bytes at the time of writing,
// after the upload wire format was split out for the Media page's tiles.
//
// This is the third recorded exception (AGENTS.md): the picker has to read the
// options route, upload with progress and build tiles from JSON, which no
// server-rendered form can do. The budget is a fence around that job, not room
// to grow: it holds the modal, focus trap, paging, search, drop zone and the
// closed-field update and nothing else. Using it for block `image` fields added
// the too-narrow warning (the picker knows the chosen width), binding for
// pickers cloned into list rows after load, and scrolling that warning above
// the sticky action bar after a pick, which took it from 7,912 to 9,988.
// 10,000 bytes still holds, but there is one line of headroom left: raising it
// is the signal to ask whether a feature belongs in the picker or in the server
// that renders the field. See `image-picker.test.ts` for what the client is
// expected to do.
const IMAGE_PICKER_BUNDLE_BUDGET_BYTES = 10_000;

// Minified bytes for the Media page's staged upload tiles, `media-upload.ts`,
// including the `upload-shared.ts` it imports. It is 8,551 bytes at the time of
// writing.
//
// This is the same third recorded exception (AGENTS.md), not a fourth: a
// dropped or chosen file has to become a tile holding its own alt text before
// anything is sent, which a server-rendered form cannot do. The budget is a
// fence around staging, progress and retry around the shared upload — not room
// for the Media page to grow into an application. 10,000 bytes leaves room for
// a small fix; raising it is the signal to ask whether a feature belongs in
// this script or in the server that renders the page. See
// `media-upload.test.ts` for what the client is expected to do.
const MEDIA_UPLOAD_BUNDLE_BUDGET_BYTES = 10_000;

// Minified bytes for `video-upload.ts`, including what it takes from
// `upload-shared.ts`. It is 5,814 bytes at the time of writing. The server
// renders both states of the field and the library's list, so this is only the
// sending, the player swap and the captions; a feature that doesn't fit here
// belongs in that markup.
const VIDEO_UPLOAD_BUNDLE_BUDGET_BYTES = 6_500;

// Minified bytes for the page editor's presentation, `page-editor.ts`: the
// folded blocks' lines, Open all, the search preview, and opening whatever hides
// a control the editor is sent to. It is presentation over server-rendered rows
// like `main.ts`, and has its own file because only this page needs it. It is
// 2,730 bytes at the time of writing.
const PAGE_EDITOR_BUNDLE_BUDGET_BYTES = 3_500;

const sources = (root: string): string[] =>
  Array.from(new Glob("**/*.{ts,tsx}").scanSync(root))
    .filter((file) => !file.includes(".test.") && !file.includes("test-utils"))
    .map((file) => `${root}/${file}`)
    .sort();

type Rule = { name: string; pattern: RegExp; why: string };

const FORBIDDEN_IN_CLIENT: Rule[] = [
  {
    name: "network",
    pattern: /\bfetch\(|XMLHttpRequest|new WebSocket|new EventSource/,
    why: "the client talks to the server through server.submit, and the server answers with HTML",
  },
  {
    name: "markup built on the client",
    pattern:
      /\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|DOMParser|createElement\(\s*["']template["']/,
    why: "the server renders every piece of markup; the client inserts what it was sent",
  },
  {
    name: "JSON consumed by the page",
    pattern: /JSON\.parse\(/,
    why: "the JSON API is for machines; a page reading it is a client application",
  },
  {
    name: "client routing",
    pattern:
      /history\.(pushState|replaceState)|location\.(assign|replace)\(|location\.href\s*=/,
    why: "navigation is a link or a server redirect",
  },
  {
    name: "client storage",
    pattern: /localStorage|sessionStorage|indexedDB/,
    why: "state lives on the server; signals hold interface state for one page view",
  },
];

// One import statement per match: a line starting with `import`, up to the
// first semicolon — anchored to the line start so the word in a comment doesn't
// swallow the code after it. Type-only imports are erased and cross freely.
const importStatements = (source: string): string[] =>
  source.match(/^import\s[^;]*;/gm) ?? [];

const isTypeOnly = (statement: string): boolean =>
  /^import\s+type\b/.test(statement);

describe("client boundaries", () => {
  const clientFiles = sources(CLIENT);
  const serverFiles = sources(SERVER);

  test("client code has files to check", () => {
    expect(clientFiles.length).toBeGreaterThan(0);
    expect(serverFiles.length).toBeGreaterThan(0);
  });

  for (const rule of FORBIDDEN_IN_CLIENT) {
    test(`no ${rule.name} outside the request helper`, async () => {
      const offenders: string[] = [];
      for (const file of clientFiles) {
        if (NETWORK_AND_MARKUP_ALLOWED.has(file)) continue;
        const source = await Bun.file(file).text();
        const match = source.match(rule.pattern);
        if (match) offenders.push(`${file}: ${match[0]}`);
      }
      expect(offenders, `${rule.name} in client code — ${rule.why}`).toEqual(
        [],
      );
    });
  }

  test("client code imports nothing from the server at runtime", async () => {
    const offenders: string[] = [];
    for (const file of clientFiles) {
      const source = await Bun.file(file).text();
      for (const statement of importStatements(source)) {
        if (isTypeOnly(statement)) continue;
        if (/from\s+["'](@server\/|(\.\.\/)+server\/)/.test(statement)) {
          offenders.push(`${file}: ${statement.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("server code imports nothing from the client at runtime", async () => {
    // Types cross freely — that is how templates typecheck their binding
    // names. Runtime imports of client code would put DOM code in the server
    // process; `src/shared/` is where code both sides run belongs.
    const offenders: string[] = [];
    for (const file of serverFiles) {
      const source = await Bun.file(file).text();
      for (const statement of importStatements(source)) {
        if (isTypeOnly(statement)) continue;
        if (/from\s+["'](@client\/|(\.\.\/)+client\/)/.test(statement)) {
          offenders.push(`${file}: ${statement.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("shared code has no DOM or Node dependency", async () => {
    const offenders: string[] = [];
    for (const file of sources("src/shared")) {
      const source = await Bun.file(file).text();
      if (/\b(document|window|navigator)\b\./.test(source)) {
        offenders.push(`${file}: DOM access`);
      }
      for (const statement of importStatements(source)) {
        if (isTypeOnly(statement)) continue;
        if (/from\s+["'](node:|bun|@client\/|@server\/)/.test(statement)) {
          offenders.push(`${file}: ${statement.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("style.css is a manifest and nothing else", async () => {
    // `@import` is hoisted above every other rule in a file, so a rule written
    // in style.css lands *after* every imported one and silently wins ties
    // against the pages and components it looks like it precedes. Keeping the
    // entry to imports is what makes the order on screen the cascade order.
    const source = await Bun.file(`${CLIENT}/style.css`).text();
    const offenders = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("@import "));
    expect(
      offenders,
      "style.css must hold only @import lines — put rules in base.css or a page/component file",
    ).toEqual([]);
  });

  test("the main bundle stays under its byte budget", async () => {
    // Built in memory with the same flags as `build:client`, so the number is
    // the one that ships. Nothing is written to dist/.
    const result = await Bun.build({
      entrypoints: [`${CLIENT}/main.ts`],
      minify: true,
      target: "browser",
    });
    expect(result.success).toBe(true);
    const main = result.outputs.find((output) => output.kind === "entry-point");
    expect(main).toBeDefined();
    expect(
      main?.size ?? Number.POSITIVE_INFINITY,
      "main.js is over budget — is this presentation over server-rendered rows, or a client application?",
    ).toBeLessThan(MAIN_BUNDLE_BUDGET_BYTES);
  });

  test("the block editor bundle stays under its byte budget", async () => {
    // Built in memory with the same flags as `build:client`, so the number is
    // the one that ships. Nothing is written to dist/.
    const result = await Bun.build({
      entrypoints: [`${CLIENT}/cms-form.ts`],
      minify: true,
      target: "browser",
    });
    expect(result.success).toBe(true);
    const bundle = result.outputs.find(
      (output) => output.kind === "entry-point",
    );
    expect(bundle).toBeDefined();
    expect(
      bundle?.size ?? Number.POSITIVE_INFINITY,
      "cms-form.js is over budget — it is the one client-JS exception, kept to walking server-rendered DOM rather than a client application.",
    ).toBeLessThan(CMS_FORM_BUNDLE_BUDGET_BYTES);
  });

  test("the image picker bundle stays under its byte budget", async () => {
    // Built in memory with the same flags as `build:client`, so the number is
    // the one that ships. Nothing is written to dist/.
    const result = await Bun.build({
      entrypoints: [`${CLIENT}/image-picker.ts`],
      minify: true,
      target: "browser",
    });
    expect(result.success).toBe(true);
    const bundle = result.outputs.find(
      (output) => output.kind === "entry-point",
    );
    expect(bundle).toBeDefined();
    expect(
      bundle?.size ?? Number.POSITIVE_INFINITY,
      "image-picker.js is over budget — the picker is a library grid and a drop zone, not a second application.",
    ).toBeLessThan(IMAGE_PICKER_BUNDLE_BUDGET_BYTES);
  });

  test("the media upload bundle stays under its byte budget", async () => {
    // Built in memory with the same flags as `build:client`, so the number is
    // the one that ships. Nothing is written to dist/.
    const result = await Bun.build({
      entrypoints: [`${CLIENT}/media-upload.ts`],
      minify: true,
      target: "browser",
    });
    expect(result.success).toBe(true);
    const bundle = result.outputs.find(
      (output) => output.kind === "entry-point",
    );
    expect(bundle).toBeDefined();
    expect(
      bundle?.size ?? Number.POSITIVE_INFINITY,
      "media-upload.js is over budget — the Media page's tiles stage one shared upload, not a second application.",
    ).toBeLessThan(MEDIA_UPLOAD_BUNDLE_BUDGET_BYTES);
  });

  test("the video upload bundle stays under its byte budget", async () => {
    const result = await Bun.build({
      entrypoints: [`${CLIENT}/video-upload.ts`],
      minify: true,
      target: "browser",
    });
    expect(result.success).toBe(true);
    const bundle = result.outputs.find(
      (output) => output.kind === "entry-point",
    );
    expect(
      bundle?.size ?? Number.POSITIVE_INFINITY,
      "video-upload.js is over budget — it sends a file and swaps server-rendered markup, nothing more.",
    ).toBeLessThan(VIDEO_UPLOAD_BUNDLE_BUDGET_BYTES);
  });

  test("the page editor bundle stays under its byte budget", async () => {
    const result = await Bun.build({
      entrypoints: [`${CLIENT}/page-editor.ts`],
      minify: true,
      target: "browser",
    });
    expect(result.success).toBe(true);
    const bundle = result.outputs.find(
      (output) => output.kind === "entry-point",
    );
    expect(
      bundle?.size ?? Number.POSITIVE_INFINITY,
      "page-editor.js is over budget — is this presentation over server-rendered rows, or a client application?",
    ).toBeLessThan(PAGE_EDITOR_BUNDLE_BUDGET_BYTES);
  });
});
