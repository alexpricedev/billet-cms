import {
  type StoredSidebarLink,
  TABLES,
} from "@alexpricedev/billet-cms/contract";
import type { DeclaredScreens } from "./content/screens";
import { db } from "./database";
import type { Theme } from "./preferences";
import { createAuthenticatedSession, deleteSession } from "./sessions";

/**
 * A CMS user: one row of `cms_identities`.
 *
 * The CMS does not own accounts. This is a site user the CMS is allowed to sign
 * in, read through the view the site defines (the default exposes its admins).
 * `role` is whatever the view exposes — the default leaves it `'admin'`, and a
 * site that widens the view can add editor roles without the CMS knowing them.
 *
 * `theme` is the editor's saved theme, read from `cms_user_preferences` when the
 * session context is built. It is optional because a `User` built from an
 * identity alone — `findUserById`, a fixture — has no preferences row to read;
 * absent means `system`.
 *
 * `screens` is which sidebar items the site's published schema gives anything
 * to do, read beside the theme for the same reason: the layout every signed-in
 * page renders needs it. It is about the site, not the person; absent means
 * every item shows. `sidebarLinks` are the site's own links for the sidebar's
 * Site group, read the same way; absent means none. `draftCount` is how many
 * drafts are waiting for Publish, the number beside Drafts; absent shows none.
 */
export interface User {
  id: string;
  email: string;
  role: string;
  theme?: Theme;
  screens?: DeclaredScreens;
  sidebarLinks?: StoredSidebarLink[];
  draftCount?: number;
}

interface IdentityRow {
  id: string;
  email: string;
  role: string;
}

// Every query that selects an identity goes through this, so a row from the
// driver can never reach a template with a column missing its shape.
const toUser = (row: IdentityRow): User => ({
  id: row.id,
  email: row.email,
  role: row.role,
});

/** Look up an identity by id, for a session whose user is no longer an editor. */
export const findUserById = async (id: string): Promise<User | null> => {
  const results = (await db.unsafe(
    `SELECT id, email, role FROM ${TABLES.identities} WHERE id = $1`,
    [id],
  )) as IdentityRow[];

  return results.length > 0 ? toUser(results[0]) : null;
};

/**
 * Issue a fresh authenticated session, discarding whatever the request arrived
 * with.
 *
 * Every sign-in path calls this instead of createAuthenticatedSession directly:
 * reusing the id an anonymous visitor arrived with would let an attacker who
 * planted that cookie ride the session once it gains privileges. Deleting an id
 * that no longer exists is a no-op.
 */
export const regenerateSession = async (
  userId: string,
  previousSessionId?: string | null,
): Promise<string> => {
  if (previousSessionId) {
    await deleteSession(previousSessionId);
  }

  return createAuthenticatedSession(userId);
};

/**
 * Delete expired rows from the CMS's own auth tables.
 *
 * Not a correctness measure — every read filters `expires_at` — but it keeps
 * spent handoff tokens and guest sessions from accumulating.
 *
 * Called hourly by the cleanup sweep in `services/jobs.ts`; safe to run
 * concurrently with anything, and safe to run twice.
 */
export const cleanupExpired = async (): Promise<void> => {
  await db`
    DELETE FROM cms_user_tokens
    WHERE expires_at < CURRENT_TIMESTAMP
  `;

  await db`
    DELETE FROM cms_handoff_tokens
    WHERE expires_at < CURRENT_TIMESTAMP
  `;

  await db`
    DELETE FROM cms_preview_tokens
    WHERE expires_at < CURRENT_TIMESTAMP
  `;

  await db`
    DELETE FROM cms_sessions
    WHERE expires_at < CURRENT_TIMESTAMP
  `;
};
