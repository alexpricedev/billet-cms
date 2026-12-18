/**
 * Menus: reading the menus a site declared, and drafting, publishing and
 * restoring their content.
 *
 * A menu is the named link tree a site's `menu()` declares — a header, a
 * footer — and `cms_menus` holds what a deploy published for it: its label,
 * how deep the tree may go (`depth`) and the most items it may hold
 * (`max_items`). Its content is a revision (`target_type = 'menu'`) holding
 * `{ items }`, drafted and published exactly as a slot's is: a save names the
 * revision it was based on and is refused when a newer one exists, a publish
 * moves `published_revision_id` and bumps `content_version`, and a restore
 * copies an old revision into a new draft. A menu has no preview: it shows on
 * every page, so no one page is the place for its draft.
 *
 * Content is checked with the plugin's own `menuContentSchema`, built from the
 * stored `depth` and `max_items`, so what the CMS saves is what the site's
 * reader accepts.
 */
import {
  type MenuContent,
  type MenuItem,
  menuContentSchema,
} from "@alexpricedev/billet-cms/fields";
import { inList } from "../../utils/sql";
import { UUID_PATTERN } from "../../utils/uuid";
import { db } from "../database";
import {
  describeConflict,
  type FieldIssue,
  formatIssues,
  type SaveDraftResult,
} from "./drafts";
import { buildExcerpt } from "./history-excerpt";
import type { PageState } from "./pages";
import {
  bumpContentVersion,
  readContentVersion,
  readRevisionHistory,
  type SlotHistoryPage,
  summariseHistory,
} from "./publishing";
import {
  createRevision,
  getLatestRevision,
  getRevisionById,
  type RevisionRecord,
} from "./revisions";

export interface MenuRecord {
  id: string;
  name: string;
  label: string | null;
  help: string | null;
  /** How many levels the tree may have, 1 to 3. */
  depth: number;
  /** The most items across every level, or null for no cap. */
  maxItems: number | null;
  /** Whether the menu's items carry descriptions. */
  descriptions: boolean;
  removedAt: Date | null;
  publishedRevisionId: string | null;
}

interface MenuRow {
  id: string;
  name: string;
  label: string | null;
  help: string | null;
  depth: number;
  max_items: number | null;
  descriptions: boolean;
  removed_at: Date | null;
  published_revision_id: string | null;
}

const toMenu = (row: MenuRow): MenuRecord => ({
  id: row.id,
  name: row.name,
  label: row.label,
  help: row.help,
  depth: row.depth,
  maxItems: row.max_items,
  descriptions: row.descriptions,
  removedAt: row.removed_at,
  publishedRevisionId: row.published_revision_id,
});

/** Every menu, removed ones included, in the order the site declares them. */
export const listMenus = async (): Promise<MenuRecord[]> => {
  const rows = (await db`
    SELECT id, name, label, help, depth, max_items, descriptions, removed_at,
           published_revision_id
    FROM cms_menus
    ORDER BY position, name
  `) as MenuRow[];
  return rows.map(toMenu);
};

export const getMenuById = async (id: string): Promise<MenuRecord | null> => {
  const rows = (await db`
    SELECT id, name, label, help, depth, max_items, descriptions, removed_at,
           published_revision_id
    FROM cms_menus
    WHERE id = ${id}
  `) as MenuRow[];
  return rows.length > 0 ? toMenu(rows[0]) : null;
};

/** Read one menu by the name the site reads it by (`header`). */
export const getMenuByName = async (
  name: string,
): Promise<MenuRecord | null> => {
  const rows = (await db`
    SELECT id, name, label, help, depth, max_items, descriptions, removed_at,
           published_revision_id
    FROM cms_menus
    WHERE name = ${name}
  `) as MenuRow[];
  return rows.length > 0 ? toMenu(rows[0]) : null;
};

interface MenuStateRow {
  id: string;
  published_revision_id: string | null;
  latest_id: string | null;
  latest_created_at: Date | null;
}

/**
 * Whether each menu's newest edit is live, in one query for the whole list —
 * the same rule `listSlotStates` applies to slots.
 */
export const listMenuStates = async (): Promise<Map<string, PageState>> => {
  const rows = (await db`
    SELECT m.id, m.published_revision_id,
           latest.id AS latest_id, latest.created_at AS latest_created_at
    FROM cms_menus m
    LEFT JOIN LATERAL (
      SELECT id, created_at
      FROM cms_revisions
      WHERE target_type = 'menu' AND target_id = m.id
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    ) latest ON true
  `) as MenuStateRow[];

  const states = new Map<string, PageState>();
  for (const row of rows) {
    if (row.published_revision_id === null) {
      states.set(row.id, { kind: "never" });
    } else if (
      row.latest_id !== null &&
      row.latest_id !== row.published_revision_id &&
      row.latest_created_at
    ) {
      states.set(row.id, { kind: "draft", since: row.latest_created_at });
    } else {
      states.set(row.id, { kind: "live" });
    }
  }
  return states;
};

/** A stored revision's items, or none when it holds no tree. */
export const menuItemsOf = (
  content: Record<string, unknown> | null | undefined,
): MenuItem[] =>
  Array.isArray(content?.items) ? (content.items as MenuItem[]) : [];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Drop a blank `label` anywhere in the tree.
 *
 * The schema refuses an empty label rather than reading it as absent, but an
 * empty box is how an editor says "use the page's title". Dropping it here
 * lets that page link save, and leaves a URL link or a heading to the schema's
 * own message about the words it needs.
 */
const dropBlankLabels = (items: unknown): unknown => {
  if (!Array.isArray(items)) return items;
  return items.map((item) => {
    if (!isRecord(item)) return item;
    const { label, description, children, ...rest } = item;
    return {
      ...rest,
      ...(typeof label === "string" && label.trim() === "" ? {} : { label }),
      ...(description === undefined ||
      (typeof description === "string" && description.trim() === "")
        ? {}
        : { description }),
      ...(children === undefined
        ? {}
        : { children: dropBlankLabels(children) }),
    };
  });
};

export type MenuCheck =
  | { ok: true; content: MenuContent }
  | { ok: false; issues: FieldIssue[] };

/**
 * Check a menu's content against its declared depth and item cap.
 *
 * The schema's own sentences ("A link to a URL needs a label", "This menu goes
 * 2 levels deep at most") are written for an editor, so they pass through as
 * they are; Zod's built-in ones (a label over the length cap, a malformed page
 * id) are rewritten the way a slot's are. The parsed value is what gets stored,
 * so a label is saved trimmed.
 */
export const checkMenuContent = (
  menu: Pick<MenuRecord, "depth" | "maxItems"> & { descriptions?: boolean },
  content: unknown,
): MenuCheck => {
  const normalised = isRecord(content)
    ? { ...content, items: dropBlankLabels(content.items) }
    : content;
  const schema = menuContentSchema({
    depth: menu.depth,
    ...(menu.maxItems !== null ? { max: menu.maxItems } : {}),
    descriptions: menu.descriptions === true,
  });
  const parsed = schema.safeParse(normalised);
  if (parsed.success) return { ok: true, content: parsed.data };

  const issues = parsed.error.issues.map((issue) => {
    const path = issue.path.map((segment) =>
      typeof segment === "symbol" ? String(segment) : segment,
    );
    if (issue.code === "custom") {
      return { path: path.join("."), message: issue.message };
    }
    const [formatted] = formatIssues(
      [{ path, message: issue.message }],
      normalised,
    );
    return formatted;
  });
  return { ok: false, issues };
};

/** A deploy stopped declaring the menu: its content is kept but not edited. */
const assertDeclared = (menu: MenuRecord): void => {
  if (menu.removedAt) {
    throw new Error(`Menu "${menu.name}" is no longer declared by the site`);
  }
};

export interface SaveMenuDraftInput {
  menuId: string;
  /** The menu row, when the caller already has it. */
  menu?: MenuRecord;
  /** The `{ items }` tree to save. */
  content: unknown;
  /** The revision the editor loaded; null when there was none. */
  baseRevisionId: string | null;
  /** The identity saving, for `created_by`. */
  actorId: string | null;
}

/**
 * Save a menu draft, validating its tree and guarding against a newer save.
 *
 * The same rule as `saveSlotDraft`: a save based on anything but the newest
 * revision is refused with `conflict`, and the check and the insert run in one
 * transaction under a row lock on the menu. A menu has no image guidance, so a
 * save that goes through carries no warnings.
 */
export const saveMenuDraft = async (
  input: SaveMenuDraftInput,
): Promise<SaveDraftResult> => {
  const menu = input.menu ?? (await getMenuById(input.menuId));
  if (!menu) throw new Error(`Menu ${input.menuId} not found`);
  assertDeclared(menu);

  const checked = checkMenuContent(menu, input.content);
  if (!checked.ok) {
    return { ok: false, reason: "invalid", issues: checked.issues };
  }

  const outcome = await db.begin(async (tx) => {
    const locked = await tx`
      SELECT id FROM cms_menus WHERE id = ${menu.id} FOR UPDATE
    `;
    if (locked.length === 0) throw new Error(`Menu ${menu.id} not found`);

    const latest = await getLatestRevision("menu", menu.id, tx);
    if (latest && latest.id !== input.baseRevisionId) {
      return { kind: "conflict" as const, newer: latest };
    }

    const revision = await createRevision(
      {
        targetType: "menu",
        targetId: menu.id,
        content: checked.content as unknown as Record<string, unknown>,
        createdBy: input.actorId,
      },
      tx,
    );
    return { kind: "saved" as const, revision };
  });

  if (outcome.kind === "conflict") {
    return {
      ok: false,
      reason: "conflict",
      newer: await describeConflict(outcome.newer),
    };
  }
  return { ok: true, revision: outcome.revision, warnings: [] };
};

export type PublishMenuResult =
  | {
      ok: true;
      revisionId: string;
      contentVersion: number;
      /** False when the menu already pointed at this revision. */
      changed: boolean;
    }
  | { ok: false; reason: "no-draft" }
  | { ok: false; reason: "invalid"; issues: FieldIssue[] }
  | { ok: false; reason: "stale"; latestRevisionId: string };

export interface PublishMenuInput {
  menuId: string;
  menu?: MenuRecord;
  /** Publish this revision; defaults to the newest draft. */
  revisionId?: string;
  /** Refuse when a newer revision exists than the one named (the form's case). */
  requireLatest?: boolean;
}

/**
 * Make a menu revision the one the site reads.
 *
 * `publishSlot`'s rules: under a row lock, a revision of another target is "no
 * draft", a named revision with a newer one after it is "stale" when the
 * caller asked, the revision is re-checked against the menu's current depth and
 * cap (a deploy may have tightened them since it was saved), and re-publishing
 * the live revision writes nothing and leaves `content_version` alone.
 */
export const publishMenu = async (
  input: PublishMenuInput,
): Promise<PublishMenuResult> => {
  const menu = input.menu ?? (await getMenuById(input.menuId));
  if (!menu) throw new Error(`Menu ${input.menuId} not found`);
  assertDeclared(menu);

  return await db.begin(async (tx) => {
    const locked = (await tx`
      SELECT published_revision_id FROM cms_menus
      WHERE id = ${menu.id} FOR UPDATE
    `) as { published_revision_id: string | null }[];
    if (locked.length === 0) throw new Error(`Menu ${menu.id} not found`);

    const revision = input.revisionId
      ? await getRevisionById(input.revisionId, tx)
      : await getLatestRevision("menu", menu.id, tx);
    if (revision?.targetType !== "menu" || revision.targetId !== menu.id) {
      return { ok: false as const, reason: "no-draft" as const };
    }

    if (input.requireLatest) {
      const latest = await getLatestRevision("menu", menu.id, tx);
      if (latest && latest.id !== revision.id) {
        return {
          ok: false as const,
          reason: "stale" as const,
          latestRevisionId: latest.id,
        };
      }
    }

    const checked = checkMenuContent(menu, revision.content);
    if (!checked.ok) {
      return {
        ok: false as const,
        reason: "invalid" as const,
        issues: checked.issues,
      };
    }

    if (locked[0].published_revision_id === revision.id) {
      return {
        ok: true as const,
        revisionId: revision.id,
        contentVersion: await readContentVersion(tx),
        changed: false,
      };
    }

    await tx`
      UPDATE cms_menus
      SET published_revision_id = ${revision.id}, updated_at = CURRENT_TIMESTAMP
      WHERE id = ${menu.id}
    `;
    const contentVersion = await bumpContentVersion(tx);

    return {
      ok: true as const,
      revisionId: revision.id,
      contentVersion,
      changed: true,
    };
  });
};

/**
 * A menu revision in one line: its top-level items' words, a page or file link
 * with no words of its own reading as the page's title or the file's name, as
 * it does on the site.
 */
const menuExcerpt = (
  content: Record<string, unknown>,
  titles: ReadonlyMap<string, string>,
): string =>
  buildExcerpt(
    menuItemsOf(content).map(
      (item) =>
        item.label ??
        (item.link?.type === "page"
          ? titles.get(item.link.pageId)
          : item.link?.type === "file"
            ? titles.get(item.link.fileId)
            : null),
    ),
  );

/** The revisions of one menu, newest first, in pages. */
export const listMenuHistory = async (
  menu: MenuRecord,
  options: { before?: string | null } = {},
): Promise<SlotHistoryPage> => {
  const before = options.before ?? null;
  const { rows, hasOlder } = await readRevisionHistory("menu", menu.id, before);

  // The titles of every page and file a top-level link names, in one read for
  // the page of revisions rather than one per row. Ids are UUIDs on both
  // tables, so one map holds both.
  const pageIds = new Set<string>();
  const fileIds = new Set<string>();
  for (const row of rows) {
    for (const item of menuItemsOf(row.content)) {
      if (item.label !== undefined) continue;
      if (item.link?.type === "page" && UUID_PATTERN.test(item.link.pageId)) {
        pageIds.add(item.link.pageId);
      } else if (
        item.link?.type === "file" &&
        UUID_PATTERN.test(item.link.fileId)
      ) {
        fileIds.add(item.link.fileId);
      }
    }
  }
  const pages =
    pageIds.size > 0
      ? ((await db`
          SELECT id, title FROM cms_pages WHERE id IN ${inList([...pageIds])}
        `) as { id: string; title: string }[])
      : [];
  const files =
    fileIds.size > 0
      ? ((await db`
          SELECT id, name AS title FROM cms_files
          WHERE id IN ${inList([...fileIds])}
        `) as { id: string; title: string }[])
      : [];
  const titles = new Map(
    [...pages, ...files].map((target) => [target.id, target.title]),
  );

  return {
    revisions: summariseHistory(
      rows,
      menu.publishedRevisionId,
      before,
      (content) => menuExcerpt(content, titles),
    ),
    hasOlder,
  };
};

export type RestoreMenuResult =
  | { ok: true; revision: RevisionRecord }
  | { ok: false; reason: "not-found" };

/**
 * Restore an old menu revision by copying it into a new draft. Making the copy
 * live is a separate Publish, as it is for a slot.
 */
export const restoreMenuRevision = async (input: {
  menuId: string;
  revisionId: string;
  menu?: MenuRecord;
  actorId: string | null;
}): Promise<RestoreMenuResult> => {
  const menu = input.menu ?? (await getMenuById(input.menuId));
  if (!menu) throw new Error(`Menu ${input.menuId} not found`);
  assertDeclared(menu);

  const source = await getRevisionById(input.revisionId);
  if (source?.targetType !== "menu" || source.targetId !== menu.id) {
    return { ok: false, reason: "not-found" };
  }

  const revision = await createRevision({
    targetType: "menu",
    targetId: menu.id,
    content: source.content,
    createdBy: input.actorId,
    restoredFrom: source.id,
  });
  return { ok: true, revision };
};
