import type { PageState } from "../../services/content";

const formatDate = (date: Date) =>
  date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/**
 * Whether a page's or slot's newest edit is live: Live, Draft since, or Never
 * published. `short` drops the draft's date, for a list long enough that a date
 * on every other row would be noise.
 */
export const StateBadge = ({
  state,
  short = false,
}: {
  state: PageState;
  short?: boolean;
}) =>
  state.kind === "draft" ? (
    <span
      className="cms-slot-state cms-slot-state-draft"
      title={short ? `Since ${formatDate(state.since)}` : undefined}
    >
      {short ? "Draft" : `Draft since ${formatDate(state.since)}`}
    </span>
  ) : state.kind === "never" ? (
    <span className="cms-slot-state cms-slot-state-never">Never published</span>
  ) : (
    <span className="cms-slot-state cms-slot-state-live">Live</span>
  );
