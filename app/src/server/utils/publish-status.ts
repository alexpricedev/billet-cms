import { formatWhen } from "./format";

export interface PublishStatusInput {
  /** When the newest revision was saved; null when nothing was ever saved. */
  latestRevisionAt: Date | null;
  /** Whether the newest revision is already the one the site renders. */
  upToDate: boolean;
  /** Whether anything is live at all. */
  published: boolean;
  /** When the live revision was saved; null when nothing is live. */
  publishedRevisionAt: Date | null;
}

export interface PublishStatus {
  /** The state in a few words. */
  label: string;
  /** When the draft and the live version were saved; null when neither exists. */
  detail: string | null;
}

/** What the bar says while the form holds changes no revision has. */
export const UNSAVED_LABEL = "Unsaved changes";

/**
 * What is live and what is draft.
 *
 * The label is short enough to share a phone's row with a button or two, and
 * it is also why Publish and Preview are greyed out when they are: a disabled
 * button points at it. The detail has the times, which come from the revisions
 * themselves and are labelled UTC, as History labels them: the CMS has no
 * per-editor timezone to render them in.
 */
export const publishStatus = ({
  latestRevisionAt,
  upToDate,
  published,
  publishedRevisionAt,
}: PublishStatusInput): PublishStatus => {
  if (!latestRevisionAt) return { label: "Nothing saved yet", detail: null };
  const saved = `Saved ${formatWhen(latestRevisionAt)} UTC.`;
  if (!published || !publishedRevisionAt) {
    return { label: "Draft saved, never published", detail: saved };
  }
  const live = `Live since ${formatWhen(publishedRevisionAt)} UTC.`;
  return upToDate
    ? { label: "Live, no changes", detail: live }
    : { label: "Draft saved, not live yet", detail: `${saved} ${live}` };
};
