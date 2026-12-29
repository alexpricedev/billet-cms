/**
 * Every draft on the site, in one list, with what each one changes.
 *
 * Pages, slots, menus and records all draft the same way (a revision newer than
 * the published one), but their editors are screens apart, and a page can sit
 * several levels down the tree. This reads them together for the Drafts page
 * and gives it one way to publish or discard any of them. The writes are the
 * same functions the editors call, so nothing about publishing is decided here.
 */
import { readPageSettings } from "@alexpricedev/billet-cms/contract";
import { blockLabel } from "../../utils/block-title";
import { slotTitle } from "../../utils/slot-title";
import { inList } from "../../utils/sql";
import { UUID_PATTERN } from "../../utils/uuid";
import { db } from "../database";
import { log } from "../logger";
import {
  type BlockTypeRecord,
  getBlockTypeByName,
  getPageTypeByName,
  listBlockTypes,
  listPageTypes,
} from "./definitions";
import {
  discardMenuDraft,
  discardPageDraft,
  discardSlotDraft,
} from "./discard";
import {
  type DraftChange,
  fieldLabel,
  fieldsSentence,
  menuSentence,
  pageChanges,
} from "./draft-changes";
import type { FieldIssue } from "./drafts";
import { getMenuById, listMenus, menuItemsOf, publishMenu } from "./menus";
import { asPageContent } from "./page-content";
import { parentOf } from "./page-tree";
import { publishPage } from "./page-writes";
import {
  getPageById,
  listPages,
  type PageRecord,
  type PageState,
  withDraftSettings,
} from "./pages";
import { listPendingTargets, type PendingTarget } from "./pending-targets";
import { publishSlot } from "./publishing";
import {
  discardRecordDraft,
  getCollectionByName,
  getRecordById,
  listCollections,
  publishRecord,
} from "./records";
import {
  getLatestRevision,
  getRevisionById,
  type RevisionTargetType,
} from "./revisions";
import { groupPages, listSections } from "./sections";
import { getSlotById, listSlots } from "./slots";

/** Who saved a draft's newest revision. */
export interface DraftSave {
  at: Date;
  /** The person, or whoever connected the app; `null` once their account is gone. */
  email: string | null;
  /** The connected app it came through, or `null` when a person saved it. */
  connector: string | null;
}

export interface PendingDraft {
  kind: RevisionTargetType;
  id: string;
  /** The revision this describes, which is the one Publish must name. */
  revisionId: string;
  title: string;
  /** A page's address once published, else the name the site reads it by. */
  address: string;
  /** The live address a page is leaving, when the draft moves it. */
  movesFrom: string | null;
  state: Exclude<PageState, { kind: "live" }>;
  /** The heading the draft is listed under. */
  group: { key: string; label: string };
  changes: DraftChange[];
  saved: DraftSave;
}

type Content = Record<string, unknown>;

/** The content of each revision named, by id. */
const readContents = async (
  ids: readonly string[],
): Promise<Map<string, Content>> => {
  if (ids.length === 0) return new Map();
  const rows = (await db`
    SELECT id, content FROM cms_revisions WHERE id IN ${inList(ids)}
  `) as { id: string; content: Content }[];
  return new Map(rows.map((row) => [row.id, row.content]));
};

/** Who saved each revision named, by id. */
const readSaves = async (
  ids: readonly string[],
): Promise<Map<string, DraftSave>> => {
  const rows = (await db`
    SELECT r.id, r.created_at, r.connector, i.email
    FROM cms_revisions r
    LEFT JOIN cms_identities i ON i.id = r.created_by
    WHERE r.id IN ${inList(ids)}
  `) as {
    id: string;
    created_at: Date;
    connector: string | null;
    email: string | null;
  }[];
  return new Map(
    rows.map((row) => [
      row.id,
      { at: row.created_at, email: row.email, connector: row.connector },
    ]),
  );
};

/** Social images in words, by id: "Meadow at sunrise (1200 × 630)". */
const describeImages = async (
  ids: readonly (string | null)[],
): Promise<Map<string, string>> => {
  const wanted = [...new Set(ids)].filter(
    (id): id is string => id !== null && UUID_PATTERN.test(id),
  );
  if (wanted.length === 0) return new Map();
  const rows = (await db`
    SELECT id, alt, width, height FROM cms_media WHERE id IN ${inList(wanted)}
  `) as { id: string; alt: string; width: number; height: number }[];
  return new Map(
    rows.map((row) => [
      row.id,
      `${row.alt.trim() || "An image with no description"} (${row.width} × ${row.height})`,
    ]),
  );
};

/** File names by id, for the menu links that carry no words of their own. */
const fileNames = async (): Promise<[string, string][]> => {
  const rows = (await db`SELECT id, name FROM cms_files`) as {
    id: string;
    name: string;
  }[];
  return rows.map((row) => [row.id, row.name]);
};

/**
 * The heading each drafted page goes under, and the order the pages are listed
 * in: the site's own sections first, then the top-level page a draft sits
 * beneath, then top-level pages with no drafts beneath them.
 */
const placePages = async (
  pages: PageRecord[],
  draftIds: ReadonlySet<string>,
): Promise<{ page: PageRecord; group: PendingDraft["group"] }[]> => {
  const byUrl = new Map(pages.map((page) => [page.url, page]));
  const rootOf = (page: PageRecord): PageRecord => {
    let root = page;
    for (;;) {
      const parent = parentOf(root.url, byUrl);
      if (!parent) return root;
      root = parent;
    }
  };

  const placed: { page: PageRecord; group: PendingDraft["group"] }[] = [];
  const beneath = new Map<string, PageRecord[]>();
  for (const { kind, key, label, pages: members } of groupPages(
    pages,
    await listSections(),
  )) {
    for (const page of members) {
      if (!draftIds.has(page.id)) continue;
      if (kind === "section") {
        placed.push({ page, group: { key: `section:${key}`, label } });
        continue;
      }
      const root = rootOf(page);
      beneath.set(root.id, [...(beneath.get(root.id) ?? []), page]);
    }
  }

  const alone: PageRecord[] = [];
  for (const [rootId, members] of beneath) {
    if (members.length === 1 && members[0].id === rootId) {
      alone.push(members[0]);
      continue;
    }
    const root = pages.find((page) => page.id === rootId) as PageRecord;
    for (const page of members) {
      placed.push({
        page,
        group: { key: `under:${rootId}`, label: root.title },
      });
    }
  }
  for (const page of alone) {
    placed.push({ page, group: { key: "top", label: "Top-level pages" } });
  }
  return placed;
};

const stateOf = (target: PendingTarget): PendingDraft["state"] =>
  target.publishedRevisionId === null
    ? { kind: "never" }
    : { kind: "draft", since: target.since };

/** Every draft waiting for Publish, in the order the Drafts page lists them. */
export const listPendingDrafts = async (): Promise<PendingDraft[]> => {
  const targets = await listPendingTargets();
  if (targets.length === 0) return [];

  const ofKind = (kind: RevisionTargetType) =>
    new Map(
      targets
        .filter((target) => target.kind === kind)
        .map((target) => [target.id, target]),
    );
  const pageTargets = ofKind("page");
  const slotTargets = ofKind("slot");
  const menuTargets = ofKind("menu");
  const recordTargets = ofKind("record");

  const [contents, saves, pages, pageTypeRows, blockTypeRows] =
    await Promise.all([
      readContents([
        ...new Set(
          targets.flatMap((target) =>
            [target.latestRevisionId, target.publishedRevisionId].filter(
              (id): id is string => id !== null,
            ),
          ),
        ),
      ]),
      readSaves(targets.map((target) => target.latestRevisionId)),
      listPages(),
      listPageTypes(),
      listBlockTypes(),
    ]);
  const pageTypes = new Map(pageTypeRows.map((type) => [type.name, type]));
  const blockTypes = new Map(blockTypeRows.map((type) => [type.name, type]));
  const draftOf = (target: PendingTarget): Content =>
    contents.get(target.latestRevisionId) ?? {};
  const savedOf = (target: PendingTarget): DraftSave =>
    saves.get(target.latestRevisionId) ?? {
      at: target.since,
      email: null,
      connector: null,
    };
  const liveOf = (target: PendingTarget): Content | null =>
    target.publishedRevisionId === null
      ? null
      : (contents.get(target.publishedRevisionId) ?? {});

  const drafts: PendingDraft[] = [];

  const placed = await placePages(pages, new Set(pageTargets.keys()));
  const images = await describeImages(
    placed.flatMap(({ page }) => [
      page.socialImageId,
      readPageSettings(draftOf(pageTargets.get(page.id) as PendingTarget))
        ?.socialImageId ?? null,
    ]),
  );
  const imageWords = (id: string | null) =>
    id === null ? null : (images.get(id) ?? "A deleted image");
  for (const { page, group } of placed) {
    const target = pageTargets.get(page.id) as PendingTarget;
    const content = draftOf(target);
    const live = liveOf(target);
    const draft = withDraftSettings(page, { content });
    const address = page.draftUrl ?? page.url;
    drafts.push({
      kind: "page",
      id: page.id,
      revisionId: target.latestRevisionId,
      title: draft.title,
      address,
      movesFrom: address === page.url ? null : page.url,
      state: stateOf(target),
      saved: savedOf(target),
      group,
      // The page row holds what is live, so it is the live side as it stands.
      changes: pageChanges(
        live && {
          title: page.title,
          url: page.url,
          seoDescription: page.seoDescription,
          socialImage: imageWords(page.socialImageId),
          pageType: page.pageType,
          content: asPageContent(live),
        },
        {
          title: draft.title,
          url: address,
          seoDescription: draft.seoDescription,
          socialImage: imageWords(draft.socialImageId),
          pageType: draft.pageType,
          content: asPageContent(content),
        },
        pageTypes,
        blockTypes,
      ),
    });
  }

  if (slotTargets.size > 0) {
    for (const slot of await listSlots()) {
      const target = slotTargets.get(slot.id);
      if (!target) continue;
      const live = liveOf(target);
      const changed = live
        ? fieldsSentence(
            blockTypes.get(slot.blockName)?.fields ?? [],
            live,
            draftOf(target),
          )
        : null;
      drafts.push({
        kind: "slot",
        id: slot.id,
        revisionId: target.latestRevisionId,
        title: slotTitle(slot),
        address: slot.name,
        movesFrom: null,
        state: stateOf(target),
        saved: savedOf(target),
        group: { key: "slots", label: "Shared content" },
        changes: live
          ? changed
            ? [{ label: "Content", draft: changed }]
            : []
          : [
              {
                label: "New content",
                draft:
                  "This has never been live. Publishing puts it on the site.",
              },
            ],
      });
    }
  }

  if (menuTargets.size > 0) {
    const titles = new Map([
      ...pages.map((page): [string, string] => [page.id, page.title]),
      ...(await fileNames()),
    ]);
    for (const menu of await listMenus()) {
      const target = menuTargets.get(menu.id);
      if (!target) continue;
      const live = liveOf(target);
      const changed = menuSentence(
        menuItemsOf(live),
        menuItemsOf(draftOf(target)),
        titles,
      );
      drafts.push({
        kind: "menu",
        id: menu.id,
        revisionId: target.latestRevisionId,
        title: slotTitle(menu),
        address: menu.name,
        movesFrom: null,
        state: stateOf(target),
        saved: savedOf(target),
        group: { key: "menus", label: "Menus" },
        changes: [
          ...(live
            ? []
            : [
                {
                  label: "New menu",
                  draft:
                    "This has never been live. Publishing puts it on the site.",
                },
              ]),
          ...(changed ? [{ label: "Links", draft: changed }] : []),
        ],
      });
    }
  }

  if (recordTargets.size > 0) {
    const collections = await listCollections();
    const records = (await db`
      SELECT id, collection, title FROM cms_records
      WHERE id IN ${inList([...recordTargets.keys()])}
      ORDER BY position, created_at
    `) as { id: string; collection: string; title: string }[];
    for (const collection of collections) {
      for (const record of records) {
        if (record.collection !== collection.name) continue;
        const target = recordTargets.get(record.id) as PendingTarget;
        const live = liveOf(target);
        const changed =
          live && fieldsSentence(collection.fields, live, draftOf(target));
        drafts.push({
          kind: "record",
          id: record.id,
          revisionId: target.latestRevisionId,
          title: record.title || "Untitled",
          address: collection.name,
          movesFrom: null,
          state: stateOf(target),
          saved: savedOf(target),
          group: {
            key: `collection:${collection.name}`,
            label: `Collections: ${collection.label}`,
          },
          changes: live
            ? changed
              ? [{ label: "Fields", draft: changed }]
              : []
            : [
                {
                  // An unpublished record looks the same as one that was never
                  // live, so this says only what is true of both.
                  label: "Not on the site",
                  draft:
                    "This record isn't live. Publishing puts it on the site.",
                },
              ],
        });
      }
    }
  }

  return drafts;
};

/** Which draft an action is about, and the revision the editor was shown. */
export interface DraftRef {
  kind: RevisionTargetType;
  id: string;
  revisionId: string;
}

const KINDS: readonly string[] = ["page", "slot", "menu", "record"];

/** A ref as a form posts it; `parseDraftRef` reads it back. */
export const formatDraftRef = (ref: DraftRef): string =>
  `${ref.kind}:${ref.id}:${ref.revisionId}`;

export const parseDraftRef = (value: unknown): DraftRef | null => {
  if (typeof value !== "string") return null;
  const [kind, id, revisionId, ...rest] = value.split(":");
  if (rest.length > 0 || !KINDS.includes(kind)) return null;
  if (!UUID_PATTERN.test(id ?? "") || !UUID_PATTERN.test(revisionId ?? "")) {
    return null;
  }
  return { kind: kind as RevisionTargetType, id, revisionId };
};

export type PublishDraftResult =
  | { ok: true; warnings: number }
  /** Why not, as a sentence for the editor. */
  | { ok: false; reason: string };

const GONE = "It no longer exists.";
const STALE =
  "Someone saved a newer draft while this page was open. Review it, then publish.";
const undeclared = (what: string) =>
  `The site no longer has ${what}, so it can't be published.`;

/** How many problems one refusal spells out before it counts the rest. */
const ISSUES_SHOWN = 3;

/** A refused publish's issues as prose, each named by the field it is on. */
const issuesReason = (
  issues: readonly FieldIssue[],
  labelOf: (path: string) => string | null,
): string => {
  const shown = issues.slice(0, ISSUES_SHOWN).map((issue) => {
    const label = labelOf(issue.path);
    return label ? `${label}: ${issue.message}` : issue.message;
  });
  const more = issues.length - shown.length;
  return [
    ...shown,
    ...(more > 0 ? [`There ${more === 1 ? "is" : "are"} ${more} more.`] : []),
    "Open it in the editor to fix this.",
  ].join(" ");
};

const labelIn =
  (fields: Parameters<typeof fieldsSentence>[0]) =>
  (path: string): string | null => {
    const field = fields.find(({ name }) => name === path.split(".")[0]);
    return field ? fieldLabel(field) : null;
  };

type Refusal =
  | { reason: "no-draft" }
  | { reason: "stale" }
  | { reason: "invalid"; issues: FieldIssue[] }
  | { reason: "duplicate"; issue: FieldIssue };

const refused = (
  result: Refusal,
  labelOf: (path: string) => string | null,
): PublishDraftResult => ({
  ok: false,
  reason:
    result.reason === "stale"
      ? STALE
      : result.reason === "no-draft"
        ? "There is no draft to publish."
        : issuesReason(
            result.reason === "duplicate" ? [result.issue] : result.issues,
            labelOf,
          ),
});

const pageIssueLabel =
  (
    content: Content,
    fields: Parameters<typeof fieldsSentence>[0],
    blockTypes: readonly BlockTypeRecord[],
  ) =>
  (path: string): string | null => {
    const [area, ...rest] = path.split(".");
    if (area === "fields") return labelIn(fields)(rest.join("."));
    if (area !== "blocks" || rest.length === 0) return null;
    const index = Number(rest[0]);
    const name = asPageContent(content).blocks[index]?.type;
    if (!name) return null;
    const type = blockTypes.find((candidate) => candidate.name === name);
    const block = `Block ${index + 1} (${blockLabel({ name, label: type?.label ?? "" })})`;
    const field = type && rest[1] ? labelIn(type.fields)(rest[1]) : null;
    return field ? `${block}, ${field}` : block;
  };

const publishers: Record<
  RevisionTargetType,
  (ref: DraftRef) => Promise<PublishDraftResult>
> = {
  async page({ id, revisionId }) {
    const page = await getPageById(id);
    if (!page) return { ok: false, reason: GONE };
    const content = (await getRevisionById(revisionId))?.content ?? {};
    const pageType = await getPageTypeByName(
      withDraftSettings(page, { content }).pageType,
    );
    if (!pageType || pageType.removedAt) {
      return { ok: false, reason: undeclared("this page's type") };
    }
    const result = await publishPage({
      pageId: id,
      page,
      revisionId,
      requireLatest: true,
    });
    return result.ok
      ? { ok: true, warnings: result.warnings.length }
      : refused(
          result,
          pageIssueLabel(content, pageType.fields, await listBlockTypes()),
        );
  },
  async slot({ id, revisionId }) {
    const slot = await getSlotById(id);
    if (!slot) return { ok: false, reason: GONE };
    const blockType = await getBlockTypeByName(slot.blockName);
    if (slot.removedAt || !blockType || blockType.removedAt) {
      return { ok: false, reason: undeclared("this content") };
    }
    const result = await publishSlot({
      slotId: id,
      slot,
      blockType,
      revisionId,
      requireLatest: true,
    });
    return result.ok
      ? { ok: true, warnings: result.warnings.length }
      : refused(result, labelIn(blockType.fields));
  },
  async menu({ id, revisionId }) {
    const menu = await getMenuById(id);
    if (!menu) return { ok: false, reason: GONE };
    if (menu.removedAt) return { ok: false, reason: undeclared("this menu") };
    const result = await publishMenu({
      menuId: id,
      menu,
      revisionId,
      requireLatest: true,
    });
    return result.ok ? { ok: true, warnings: 0 } : refused(result, () => null);
  },
  async record({ id, revisionId }) {
    const record = await getRecordById(id);
    if (!record) return { ok: false, reason: GONE };
    const collection = await getCollectionByName(record.collection);
    if (!collection || collection.removedAt) {
      return { ok: false, reason: undeclared("this collection") };
    }
    const result = await publishRecord({
      collection,
      recordId: id,
      revisionId,
      requireLatest: true,
    });
    return result.ok
      ? { ok: true, warnings: result.warnings.length }
      : refused(result, labelIn(collection.fields));
  },
};

/**
 * Publish the revision an editor reviewed, refusing if a newer one exists.
 *
 * Several are published one after another, each in its own transaction, so an
 * unexpected failure is answered like a refusal: thrown, it would hide that the
 * ones before it are already live.
 */
export const publishDraft = async (
  ref: DraftRef,
): Promise<PublishDraftResult> => {
  try {
    return await publishers[ref.kind](ref);
  } catch (error) {
    log.error(
      "drafts",
      `Could not publish ${ref.kind} ${ref.id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { ok: false, reason: "Something went wrong. Try again." };
  }
};

export type DiscardPendingResult =
  | { ok: true }
  | { ok: false; reason: "stale" | "never-published" | "no-draft" };

/**
 * Discard the draft an editor reviewed. A newer save is refused as stale, so
 * nobody throws away work they were not shown.
 */
export const discardPendingDraft = async (
  ref: DraftRef,
  actorId: string | null,
): Promise<DiscardPendingResult> => {
  const latest = await getLatestRevision(ref.kind, ref.id);
  if (!latest) return { ok: false, reason: "no-draft" };
  const input = { actorId, expectedRevisionId: ref.revisionId };

  const discard = async () => {
    if (ref.kind === "page")
      return discardPageDraft({ pageId: ref.id, ...input });
    if (ref.kind === "slot")
      return discardSlotDraft({ slotId: ref.id, ...input });
    if (ref.kind === "menu")
      return discardMenuDraft({ menuId: ref.id, ...input });
    const record = await getRecordById(ref.id);
    const collection = record && (await getCollectionByName(record.collection));
    return collection
      ? discardRecordDraft({ collection, recordId: ref.id, ...input })
      : { ok: false as const, reason: "no-draft" as const };
  };
  const result = await discard();
  return result.ok ? { ok: true } : { ok: false, reason: result.reason };
};
