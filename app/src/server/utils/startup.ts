import { dim, link } from "../services/logger";

type StartupOptions = {
  port: number;
  /** `prettyLogs()` — a laid-out block rather than log messages. */
  pretty: boolean;
  /** `linksSupported()` — whether a short label can stand in for a URL. */
  links: boolean;
  /** When the server started listening; the block is headed with it. */
  at?: Date;
};

// As wide as the rows under it, so it reads as their heading.
const RULE_WIDTH = 24;

const pad = (n: number): string => String(n).padStart(2, "0");

// `bun --watch` restarts the server on every save and each restart prints the
// block again, so a run of them is otherwise a wall of identical rows. The rule
// separates one start from the next and the time says which is the latest.
const rule = (at: Date): string => {
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  const head = `── ${time} `;
  return dim(head + "─".repeat(RULE_WIDTH - head.length));
};

/**
 * What the server says once it is listening: where it is.
 *
 * Plain returns a log message with the URL spelled out. Pretty returns a block
 * to print as-is, built to fit beside `bun run dev`'s `dev:server | ` prefix in
 * a panel about forty columns wide.
 *
 * Built from the bound port rather than APP_URL so the link points at the
 * process that just started: each workspace listens on its own port, and
 * outside dev APP_URL would send the click to the deployed CMS instead of the
 * local listen this reports.
 */
export const startupLines = ({
  port,
  pretty,
  links,
  at = new Date(),
}: StartupOptions): string[] => {
  const url = `http://localhost:${port}`;

  if (!pretty) return [`Listening on ${link(url)}`];

  // Where a link renders the scheme is dropped from what is shown: those seven
  // characters are what pushed this row past the edge of the panel.
  return [
    "",
    rule(at),
    `Server  ${links ? link(url, `localhost:${port}`) : url}`,
  ];
};
