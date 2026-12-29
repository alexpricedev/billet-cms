/**
 * `cms_meta.media_address`: the address saved media was last moved to.
 *
 * During a deploy that changes `MEDIA_PUBLIC_BASE_URL`, an instance with the old
 * value is still running beside the new one. Each instance records its own
 * address here as it starts, so the last one to start decides, and the old
 * one's hourly run sees that the address is no longer its own and leaves the
 * media alone (`services/media/addresses.ts`). `NULL` until a CMS with a media
 * bucket has started.
 */
import type { SQL } from "bun";

export const up = async (db: SQL): Promise<void> => {
  await db`ALTER TABLE cms_meta ADD COLUMN media_address TEXT NULL`;
};

export const down = async (db: SQL): Promise<void> => {
  await db`ALTER TABLE cms_meta DROP COLUMN IF EXISTS media_address`;
};
