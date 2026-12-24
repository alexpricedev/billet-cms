/**
 * The database names `scripts/workspace.ts` creates and drops. Pure, so
 * `fixtures/workspace-names.test.ts` can cover them without a Postgres.
 */

// Postgres cuts a longer identifier short without an error.
const MAX_DATABASE_NAME = 63;

/**
 * Why a workspace can't have this slug, or undefined when it can.
 *
 * Its databases are `<dev base>-<slug>`, `<test base>-<slug>` and the second
 * one's `-wN` children. A slug that ends like a child names a database the
 * parallel test runner uses, and one too long has its own suffix cut off.
 */
export const slugFault = (
  bases: readonly string[],
  slug: string,
): string | undefined => {
  if (!slug) return "it has no usable characters";
  if (/(?:^|-)w\d+$/.test(slug)) {
    return "a name ending in w and a number is how the parallel test databases are named";
  }
  const longest = Math.max(...bases.map((base) => base.length));
  const room = MAX_DATABASE_NAME - longest - "--w999".length;
  if (slug.length > room) return `it is longer than ${room} characters`;
  return undefined;
};

/** Whether `name` is a parallel-test child of `parent`: the same name plus `-wN`. */
export const isWorkerDatabase = (name: string, parent: string): boolean =>
  name.startsWith(parent) && /^-w\d+$/.test(name.slice(parent.length));
