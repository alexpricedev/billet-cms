import { ensureIdentitiesView } from "../database/identity-view";
import { cleanupExpiredMcpCredentials } from "../mcp/oauth/tokens";
import { cleanupExpired } from "./auth";

/**
 * Delete every expired row the CMS owns, and re-ensure the identity view.
 *
 * `jobs.ts` runs it hourly and once at boot. The view is created at boot only
 * when missing, and a site migration drops it to retype a pinned `users` column
 * (Postgres refuses the change while it depends on it). Rebuilding it here means
 * sign-in recovers within the hour rather than waiting for a restart.
 */
export const runCleanupSweep = async (): Promise<void> => {
  await cleanupExpired();
  await cleanupExpiredMcpCredentials();
  await ensureIdentitiesView();
};
