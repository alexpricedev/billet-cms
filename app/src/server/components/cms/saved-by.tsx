import type { DraftSave } from "../../services/content";
import { formatDayShort, formatTime, formatWhen } from "../../utils/format";
import { personFromEmail } from "../../utils/person";

/** A connected app's square sparkle, a person's round initials, or a "?". */
const Mark = ({ save }: { save: DraftSave }) => {
  if (save.connector !== null) {
    return (
      <span className="saved-mark saved-mark-ai" aria-hidden="true">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3l2.1 6.1a1.3 1.3 0 0 0 .8.8L21 12l-6.1 2.1a1.3 1.3 0 0 0-.8.8L12 21l-2.1-6.1a1.3 1.3 0 0 0-.8-.8L3 12l6.1-2.1a1.3 1.3 0 0 0 .8-.8z" />
        </svg>
      </span>
    );
  }
  if (save.email === null) {
    return (
      <span className="saved-mark" aria-hidden="true">
        ?
      </span>
    );
  }
  const { initials, tone } = personFromEmail(save.email);
  return (
    <span className={`saved-mark saved-mark-${tone}`} aria-hidden="true">
      {initials}
    </span>
  );
};

const nameOf = (save: DraftSave): string =>
  save.connector ??
  (save.email === null ? "Unknown" : personFromEmail(save.email).name);

/** Who last saved a draft, and when: the mark, the name and the time. */
export const SavedBy = ({ save }: { save: DraftSave }) => (
  <span className="saved-by">
    <Mark save={save} />
    <span className="saved-by-words">
      <span className="sr-only">Last saved by </span>
      <span className="saved-by-name" title={nameOf(save)}>
        {nameOf(save)}
      </span>
      <span className="saved-by-when">
        {save.connector !== null && "AI · "}
        {formatDayShort(save.at)}, {formatTime(save.at)} UTC
      </span>
    </span>
  </span>
);

/** The same in a sentence, with the account an app is connected to. */
export const SavedBySentence = ({ save }: { save: DraftSave }) => (
  <p className="saved-by-sentence">
    <Mark save={save} />
    <span>
      Last saved by{" "}
      {save.connector !== null ? (
        <>
          <strong>{save.connector}</strong>, an AI app
          {save.email !== null && ` connected by ${save.email}`},
        </>
      ) : (
        <strong>{save.email ?? "someone who no longer has an account"}</strong>
      )}{" "}
      on {formatWhen(save.at)} UTC.
    </span>
  </p>
);
