/**
 * Discard draft, on an editor's publishing row: a POST of its own, behind the
 * confirm step, that puts the editor back on what is live. Drawn only where
 * there is a live version to go back to and a draft on top of it.
 */
export const DiscardDraft = ({
  action,
  csrfToken,
  title,
  history = true,
}: {
  action: string;
  csrfToken: string;
  /** The thing being edited, for the confirm step's title. */
  title: string;
  /** Whether the editor has a History screen to find the draft in afterwards. */
  history?: boolean;
}) => (
  <form
    method="POST"
    action={action}
    data-confirm={
      history
        ? "This goes back to the version that is live. The draft stays in History, where you can restore it. Changes on this page that you haven't saved are lost."
        : "This goes back to the version that is live, and the draft is lost, along with changes on this page that you haven't saved."
    }
    data-confirm-title={`Discard the draft of '${title}'?`}
    data-confirm-label="Discard draft"
    data-confirm-danger="true"
  >
    <input type="hidden" name="_csrf" value={csrfToken} />
    <button type="submit" className="cms-discard-button btn btn-ghost">
      Discard draft
    </button>
  </form>
);
