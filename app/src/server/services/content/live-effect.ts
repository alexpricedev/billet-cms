/**
 * Keeping a drafts-only save off the live site.
 *
 * A page that isn't live has its address and type written straight away, and
 * two things on the site read them: a redirect from that address is removed so
 * the page can have it, and the live pages below it take their order from its
 * type. An editor may do either; a drafts-only connection must not. Both checks
 * run inside the write's transaction, so nothing can change between the check
 * and the write, and throwing rolls the whole save back.
 */
import type { SQL } from "bun";
import { getPageTypeByName } from "./definitions";

/** A drafts-only save that would have changed what visitors see. */
export class LiveEffectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LiveEffectError";
  }
}

interface PagePlace {
  url: string;
  pageType: string;
}

/**
 * Remove a redirect from an address a page is about to take.
 *
 * With `draftsOnly`, a redirect to another page stops the save. That page may
 * be off the site only for now, and its old addresses have to come back with it.
 */
export const releaseAddress = async (
  tx: SQL,
  url: string,
  pageId: string,
  draftsOnly: boolean,
): Promise<void> => {
  const removed = (await tx`
    DELETE FROM cms_redirects WHERE from_path = ${url} RETURNING to_page_id
  `) as { to_page_id: string }[];
  if (draftsOnly && removed.some((row) => row.to_page_id !== pageId)) {
    throw new LiveEffectError(
      `${url} redirects to another page, and a page there would stop the redirect.`,
    );
  }
};

/** The order a page type gives the pages below it; by hand unless it says. */
const childOrder = async (tx: SQL, pageType: string): Promise<string> =>
  (await getPageTypeByName(pageType, tx))?.children?.order ?? "manual";

/**
 * Refuse a page that isn't live an address or type that would reorder the live
 * pages below it. `current` is where the page is now, or `null` for a new one.
 */
export const refuseReorder = async (
  tx: SQL,
  next: PagePlace,
  current: PagePlace | null,
): Promise<void> => {
  const after = await childOrder(tx, next.pageType);
  const before = current ? await childOrder(tx, current.pageType) : "manual";
  // An address with no page on it is ordered by hand.
  const places =
    current?.url === next.url
      ? [{ url: next.url, changes: before !== after }]
      : [
          { url: next.url, changes: after !== "manual" },
          ...(current
            ? [{ url: current.url, changes: before !== "manual" }]
            : []),
        ];
  for (const { url, changes } of places) {
    if (!changes) continue;
    const below = await tx`
      SELECT 1 FROM cms_pages
      WHERE published_revision_id IS NOT NULL
        AND starts_with(url, ${url === "/" ? "/" : `${url}/`})
      LIMIT 1
    `;
    if (below.length > 0) {
      throw new LiveEffectError(
        `Live pages sit under ${url}, and this would change the order the site lists them in.`,
      );
    }
  }
};
