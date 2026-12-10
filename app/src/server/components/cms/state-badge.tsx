import type { PageState } from "../../services/content";

const formatDate = (date: Date) =>
  date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/** Whether a page's or slot's newest edit is live: Live, Draft since, or Never published. */
export const StateBadge = ({ state }: { state: PageState }) =>
  state.kind === "draft" ? (
    <span className="cms-slot-state cms-slot-state-draft">
      Draft since {formatDate(state.since)}
    </span>
  ) : state.kind === "never" ? (
    <span className="cms-slot-state cms-slot-state-never">Never published</span>
  ) : (
    <span className="cms-slot-state cms-slot-state-live">Live</span>
  );
