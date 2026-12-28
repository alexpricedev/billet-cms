import type { ComponentChildren } from "preact";
import { type PublishStatus, UNSAVED_LABEL } from "../../utils/publish-status";

export interface SaveBarProps {
  /** The id of the form Save draft submits. */
  formId: string;
  /** What is saved and live; null for something that has never been saved. */
  status: PublishStatus | null;
  /** The form was rendered holding changes no revision has. */
  unsaved?: boolean;
  /** Whether a saved draft is waiting for Publish. */
  canPublish: boolean;
  /** Null where nothing can be edited, so there is nothing to save. */
  saveLabel: string | null;
  /** Null for something that has never been saved. */
  publish: {
    action: string;
    csrfToken: string;
    revisionId: string | null;
    /** The confirm step's title and sentence. */
    title: string;
    message: string;
  } | null;
  /** The quieter actions: History, Preview, Discard draft and the like. */
  children?: ComponentChildren;
}

/**
 * The bar every editor ends in: the state on the left, the actions on the
 * right, Save draft and Publish last.
 *
 * Publish posts the last saved revision, so it is off while the form holds
 * something newer. The server knows that when it re-renders a form without
 * saving it; `components/unsaved-status.ts` does the same on the first edit.
 */
export const SaveBar = ({
  formId,
  status,
  unsaved = false,
  canPublish,
  saveLabel,
  publish,
  children,
}: SaveBarProps) => {
  const publishReady = canPublish && !unsaved;
  return (
    <section
      className="cms-actions cms-save-bar"
      aria-label="Publishing"
      data-save-bar={formId}
    >
      <div className="cms-save-bar-status">
        <p
          className="cms-publish-status"
          role="status"
          id="publish-status"
          data-save-status={UNSAVED_LABEL}
        >
          {unsaved ? UNSAVED_LABEL : status?.label}
        </p>
        {status?.detail && (
          <p className="cms-publish-detail">{status.detail}</p>
        )}
      </div>
      {children && <div className="cms-save-bar-more">{children}</div>}
      <div className="cms-save-bar-main">
        {/* Outside the save form so the bar can be sticky and hold every
            action, but still a submit of it: `form` is what keeps Enter in a
            field saving, and the preview guard's `requestSubmit` working. */}
        {saveLabel && (
          <button
            type="submit"
            form={formId}
            className={`cms-save btn ${publishReady ? "btn-secondary" : "btn-primary"}`}
            data-save-submit
          >
            {saveLabel}
          </button>
        )}
        {publish && (
          <form
            method="POST"
            action={publish.action}
            data-confirm={publish.message}
            data-confirm-title={publish.title}
            data-confirm-label="Publish"
            data-confirm-danger="false"
          >
            <input type="hidden" name="_csrf" value={publish.csrfToken} />
            {/* The revision this form rendered. Publishing it, rather than the
                newest at submit time, is what makes a stale click a warning
                instead of someone else's draft going live unseen. */}
            <input
              type="hidden"
              name="revision"
              value={publish.revisionId ?? ""}
            />
            <button
              type="submit"
              className={`cms-publish-button btn ${publishReady ? "btn-primary" : "btn-secondary"}`}
              disabled={!publishReady}
              aria-describedby={publishReady ? undefined : "publish-status"}
              data-publish-submit
            >
              Publish
            </button>
          </form>
        )}
      </div>
    </section>
  );
};
