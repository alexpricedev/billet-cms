import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { startupLines } from "./startup";

// link() reads the terminal for itself, so the cases that want real links pin
// one and the rest pin its absence.
const KEYS = ["TERM", "CI", "NO_COLOR", "NO_HYPERLINK"] as const;
const original = new Map<string, string | undefined>();

const osc8 = (url: string, text: string): string =>
  `\u001b]8;;${url}\u001b\\${text}\u001b]8;;\u001b\\`;

// What is left on screen once a terminal has consumed the link escapes.
const ESC = String.fromCharCode(27);
const LINK_ESCAPE = new RegExp(`${ESC}\\]8;;[^${ESC}]*${ESC}\\\\`, "g");
const COLOUR_ESCAPE = new RegExp(`${ESC}\\[[0-9;]*m`, "g");
const visible = (line: string): string =>
  line.replace(LINK_ESCAPE, "").replace(COLOUR_ESCAPE, "");

const PORT = 55300;
const URL = `http://localhost:${PORT}`;
const AT = new Date(2026, 10, 11, 9, 5, 7);
// Dimmed, because nothing here sets NO_COLOR.
const RULE = "\u001b[2m── 09:05:07 ────────────\u001b[22m";

beforeEach(() => {
  for (const key of KEYS) {
    original.set(key, process.env[key]);
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of KEYS) {
    const value = original.get(key);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

test("plain is one message with the URL spelled out", () => {
  expect(startupLines({ port: PORT, pretty: false, links: false })).toEqual([
    `Listening on ${URL}`,
  ]);
});

describe("pretty", () => {
  test("shows a short label where links render", () => {
    process.env.TERM = "xterm-256color";

    expect(
      startupLines({ port: PORT, pretty: true, links: true, at: AT }),
    ).toEqual(["", RULE, `Server  ${osc8(URL, "localhost:55300")}`]);
  });

  test("shows the whole URL where they don't", () => {
    expect(
      startupLines({ port: PORT, pretty: true, links: false, at: AT }),
    ).toEqual(["", RULE, `Server  ${URL}`]);
  });

  // `bun run dev` prefixes every line with `dev:server | ` (13 columns) and
  // the panel it runs in is about 40 wide.
  test("fits beside the dev:server prefix in a 40-column panel", () => {
    process.env.TERM = "xterm-256color";

    for (const line of startupLines({
      port: PORT,
      pretty: true,
      links: true,
      at: AT,
    })) {
      expect(visible(line).length).toBeLessThanOrEqual(40 - 13);
    }
  });

  // `bun --watch` prints the block again on every save; the time is what tells
  // one start from the next.
  test("carries the start time and no escapes under NO_COLOR", () => {
    process.env.NO_COLOR = "1";

    const [, rule] = startupLines({
      port: PORT,
      pretty: true,
      links: false,
      at: new Date(2026, 10, 11, 23, 59, 0),
    });

    expect(rule).toBe("── 23:59:00 ────────────");
  });
});
