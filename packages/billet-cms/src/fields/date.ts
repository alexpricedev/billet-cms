/**
 * The stored shapes of a `date()` field.
 *
 * A date is stored as the text an editor chose, never as an instant: a day is
 * `"2026-03-12"` and a day with a time is `"2026-03-12T18:30"`, the wall-clock
 * time at the site with no zone attached. Both formats are fixed-width and
 * zero-padded, so comparing two values as text compares them as dates — which
 * is what lets `listRecords` filter and sort on a date with a plain string
 * comparison, and lets the site decide "the next event" by comparing against
 * its own local time formatted the same way (`formatCmsDate`).
 *
 * There is no time zone anywhere on purpose. A UK site's 18:30 event is 18:30
 * in March and in July; converting through UTC would make the stored value
 * move with daylight saving and every reader convert it back.
 */

/**
 * A real calendar day, `YYYY-MM-DD`, leap years included — the same expression
 * Zod's own `z.iso.date()` uses. It is a pattern rather than a refinement so it
 * survives into the published JSON Schema: the CMS validates a save against
 * that document, and a refinement would vanish from it, letting `2026-02-30`
 * through on the CMS side while the site's own schema refused it.
 */
const REAL_DAY =
  "(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))";

/** A day: `YYYY-MM-DD`. */
export const DATE_PATTERN = new RegExp(`^${REAL_DAY}$`);

/** A day and a wall-clock time to the minute: `YYYY-MM-DDTHH:mm`. */
export const DATE_TIME_PATTERN = new RegExp(
  `^${REAL_DAY}T(?:[01]\\d|2[0-3]):[0-5]\\d$`,
);

/** The message an editor sees for a value that is not a real date. */
export const DATE_MESSAGE = "Enter a real date.";

/** The message an editor sees for a date and time field missing its time. */
export const DATE_TIME_MESSAGE = "Enter a real date and time.";

/** True when `value` is a stored date of the given shape. */
export const isCmsDate = (value: unknown, time: boolean): value is string =>
  typeof value === "string" &&
  (time ? DATE_TIME_PATTERN : DATE_PATTERN).test(value);

/**
 * Format a `Date` the way a `date()` field stores it, in a given time zone.
 *
 * The site uses this to build the "now" it compares stored dates against:
 * `formatCmsDate(new Date(), { time: true, timeZone: "Europe/London" })` is
 * the value to pass as `{ gte }` for "events that haven't started yet".
 */
export const formatCmsDate = (
  date: Date,
  options: { time?: boolean; timeZone?: string } = {},
): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: options.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return options.time ? `${day}T${parts.hour}:${parts.minute}` : day;
};
