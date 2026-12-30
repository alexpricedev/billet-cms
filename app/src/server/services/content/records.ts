/**
 * Collections and their records, the CMS side.
 *
 * A collection is published by the site's deploy into `cms_collections` (the
 * plugin's `collection()`); a record is a `cms_records` row whose content is a
 * revision under the `record` subject, saved, previewed and published one at a
 * time exactly like a slot. The differences from a slot are the ones a list
 * needs: records are created and deleted by editors, sit in a manual order
 * (`position`), carry a copy of their title for the list, its search and the
 * ref pickers, and can be unpublished.
 */
import type {
  CollectionOrder,
  FieldMetadata,
} from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { findUserById } from "../auth";
import { db } from "../database";
import {
  checkImageGuidance,
  findDeletedImageIssues,
  findImageGuidance,
  loadMediaSizes,
  lockReferencedMedia,
  referencedMediaIds,
} from "../media/guidance";
import { missingVideoIssues } from "../videos/references";
import { type DiscardDraftResult, discardDraft } from "./discard";
import {
  blockContentIssues,
  type FieldIssue,
  normaliseBlockContent,
  type RevisionConflict,
} from "./drafts";
import {
  bumpContentVersion,
  clearPublished,
  readContentVersion,
  type UnpublishResult,
} from "./publishing";
import { type RecordOptions, TAG_OPTIONS_KEY } from "./record-options";
import { refCollections, refIssues } from "./refs";
import {
  createRevision,
  getLatestRevision,
  getRevisionById,
  type RevisionRecord,
} from "./revisions";
import { listTags } from "./tags";

export interface CollectionRecord {
  id: string;
  name: string;
  label: string;
  help: string | null;
  titleField: string;
  order: CollectionOrder;
  jsonSchema: Record<string, unknown>;
  fields: FieldMetadata[];
  removedAt: Date | null;
}

interface CollectionRow {
  id: string;
  name: string;
  label: string;
  help: string | null;
  title_field: string;
  order_field: string | null;
  order_direction: "asc" | "desc";
  json_schema: Record<string, unknown>;
  fields: FieldMetadata[];
  removed_at: Date | null;
}

const toCollection = (row: CollectionRow): CollectionRecord => ({
  id: row.id,
  name: row.name,
  label: row.label,
  help: row.help,
  titleField: row.title_field,
  order: { field: row.order_field, direction: row.order_direction },
  jsonSchema: row.json_schema,
  fields: row.fields,
  removedAt: row.removed_at,
});

/** Every collection the site still declares, in name order. */
export const listCollections = async (
  sql: SQL = db,
): Promise<CollectionRecord[]> => {
  const rows = (await sql`
    SELECT id, name, label, help, title_field, order_field, order_direction,
           json_schema, fields, removed_at
    FROM cms_collections
    WHERE removed_at IS NULL
    ORDER BY label, name
  `) as CollectionRow[];
  return rows.map(toCollection);
};

/** One collection by name, removed or not; `null` when it was never published. */
export const getCollectionByName = async (
  name: string,
  sql: SQL = db,
): Promise<CollectionRecord | null> => {
  const rows = (await sql`
    SELECT id, name, label, help, title_field, order_field, order_direction,
           json_schema, fields, removed_at
    FROM cms_collections WHERE name = ${name}
  `) as CollectionRow[];
  return rows.length > 0 ? toCollection(rows[0]) : null;
};

/** Where a record stands, for the list's status column. */
export type RecordState = "draft" | "published" | "changed";

export interface RecordSummary {
  id: string;
  collection: string;
  title: string;
  position: number;
  publishedRevisionId: string | null;
  latestRevisionId: string | null;
  state: RecordState;
  updatedAt: Date;
}

interface RecordRow {
  id: string;
  collection: string;
  title: string;
  position: number;
  published_revision_id: string | null;
  latest_revision_id: string | null;
  updated_at: Date;
}

const stateOf = (row: RecordRow): RecordState => {
  if (!row.published_revision_id) return "draft";
  return row.latest_revision_id === row.published_revision_id
    ? "published"
    : "changed";
};

const toSummary = (row: RecordRow): RecordSummary => ({
  id: row.id,
  collection: row.collection,
  title: row.title,
  position: row.position,
  publishedRevisionId: row.published_revision_id,
  latestRevisionId: row.latest_revision_id,
  state: stateOf(row),
  updatedAt: row.updated_at,
});

/** `%` and `_` are wildcards to ILIKE; a search for "50%" means the text. */
const likePattern = (search: string): string =>
  `%${search.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;

export interface ListRecordsOptions {
  /** Case-insensitive text to find in the title. */
  search?: string;
}

/**
 * A collection's records, in the order the collection declares.
 *
 * A manual collection lists by `position`. One that orders by a field sorts on
 * the newest saved value of that field, so the editor sees the same order the
 * site will once everything is published — with records that have no value
 * last, and `position` breaking ties.
 */
export const listCollectionRecords = async (
  collection: CollectionRecord,
  options: ListRecordsOptions = {},
  sql: SQL = db,
): Promise<RecordSummary[]> => {
  const search = options.search?.trim() ?? "";
  // Both directions are written out and only one is ever non-null, so the
  // field name and the direction stay bound parameters rather than SQL text.
  const field = collection.order.field;
  const direction = collection.order.direction;
  const rows = (await sql`
    SELECT r.id, r.collection, r.title, r.position, r.published_revision_id,
           r.updated_at, latest.id AS latest_revision_id
    FROM cms_records r
    LEFT JOIN LATERAL (
      SELECT id, content FROM cms_revisions
      WHERE target_type = 'record' AND target_id = r.id
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    ) latest ON true
    WHERE r.collection = ${collection.name}
      AND (${search}::text = '' OR r.title ILIKE ${likePattern(search)})
    ORDER BY
      CASE WHEN ${direction}::text = 'asc' THEN latest.content -> ${field}::text END
        ASC NULLS LAST,
      CASE WHEN ${direction}::text = 'desc' THEN latest.content -> ${field}::text END
        DESC NULLS LAST,
      r.position ASC, r.created_at ASC
  `) as RecordRow[];
  return rows.map(toSummary);
};

/** One record with its state, or `null`. */
export const getRecordById = async (
  id: string,
  sql: SQL = db,
): Promise<RecordSummary | null> => {
  if (!UUID_PATTERN.test(id)) return null;
  const rows = (await sql`
    SELECT r.id, r.collection, r.title, r.position, r.published_revision_id,
           r.updated_at,
           (SELECT id FROM cms_revisions
            WHERE target_type = 'record' AND target_id = r.id
            ORDER BY created_at DESC, id DESC LIMIT 1) AS latest_revision_id
    FROM cms_records r
    WHERE r.id = ${id}
  `) as RecordRow[];
  return rows.length > 0 ? toSummary(rows[0]) : null;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The title a record's list row shows, from its content's title field. */
const titleOf = (
  collection: CollectionRecord,
  content: Record<string, unknown>,
): string => {
  const value = content[collection.titleField];
  return typeof value === "string" ? value.trim() : "";
};

/**
 * The records every `ref` field in `fields` can pick from, keyed by
 * collection: one query per collection named, however many fields name it.
 * A form with a `tag` field also gets every tag, under `TAG_OPTIONS_KEY`.
 */
export const loadRecordOptions = async (
  fields: readonly FieldMetadata[],
  sql: SQL = db,
): Promise<RecordOptions> => {
  const options: RecordOptions = new Map();
  for (const name of refCollections(fields)) {
    if (name === TAG_OPTIONS_KEY) {
      const tags = await listTags(sql);
      options.set(
        name,
        tags.map((tag) => ({ id: tag.id, title: tag.label, published: true })),
      );
      continue;
    }
    const collection = await getCollectionByName(name, sql);
    if (!collection) {
      options.set(name, []);
      continue;
    }
    const records = await listCollectionRecords(collection, {}, sql);
    const tags = await recordTagLabels(collection, sql);
    options.set(
      name,
      records.map((record) => ({
        id: record.id,
        title: record.title,
        published: record.publishedRevisionId !== null,
        ...(tags && { tags: tags.get(record.id) ?? [] }),
      })),
    );
  }
  return options;
};

/**
 * Each record's tag labels, from the top-level `tag()` fields of its newest
 * saved revision, in the Tags screen's order; null for a collection with no
 * tag field. Reads only those fields, not the whole content. A tag deleted
 * since the record was saved is left out, as the site leaves it out.
 */
const recordTagLabels = async (
  collection: CollectionRecord,
  sql: SQL,
): Promise<Map<string, string[]> | null> => {
  const fields = collection.fields.filter((field) => field.kind === "tag");
  if (fields.length === 0) return null;
  const tags = await listTags(sql);
  const held = new Map<string, Set<string>>();
  for (const field of fields) {
    const rows = (await sql`
      SELECT r.id, latest.content -> ${field.name}::text AS value
      FROM cms_records r
      LEFT JOIN LATERAL (
        SELECT content FROM cms_revisions
        WHERE target_type = 'record' AND target_id = r.id
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      ) latest ON true
      WHERE r.collection = ${collection.name}
    `) as { id: string; value: unknown }[];
    for (const row of rows) {
      const ids = held.get(row.id) ?? new Set<string>();
      const value = row.value;
      for (const id of Array.isArray(value) ? value : [value])
        if (typeof id === "string") ids.add(id);
      held.set(row.id, ids);
    }
  }
  return new Map(
    [...held].map(([id, ids]) => [
      id,
      tags.filter((tag) => ids.has(tag.id)).map((tag) => tag.label),
    ]),
  );
};

export type SaveRecordResult =
  | {
      ok: true;
      recordId: string;
      revision: RevisionRecord;
      warnings: FieldIssue[];
    }
  | { ok: false; reason: "invalid"; issues: FieldIssue[] }
  | { ok: false; reason: "conflict"; newer: RevisionConflict };

export interface SaveRecordInput {
  collection: CollectionRecord;
  /** The record to save into, or `null` to create a new one. */
  recordId: string | null;
  content: Record<string, unknown>;
  /** The revision the editor loaded; null for a new record. */
  baseRevisionId: string | null;
  actorId: string | null;
}

/**
 * Save a record's draft, creating the record when `recordId` is null.
 *
 * The same checks a slot's save runs, in the same order — video links
 * parsed, the schema, Button text, image shape — plus the ref check: an id a
 * ref field didn't already hold must be a record in the collection it names.
 * A new record is created only once its first draft is valid, so an editor
 * who abandons a refused form leaves no empty row behind.
 */
export const saveRecordDraft = async (
  input: SaveRecordInput,
): Promise<SaveRecordResult> => {
  const { collection } = input;
  if (collection.removedAt) {
    throw new Error(`Collection "${collection.name}" is no longer published`);
  }

  const videos = normaliseBlockContent(collection, input.content);
  if (videos.issues.length > 0) {
    return { ok: false, reason: "invalid", issues: videos.issues };
  }
  const content = videos.content;

  const issues = blockContentIssues(collection, content);
  if (issues.length > 0) return { ok: false, reason: "invalid", issues };

  const guidance = await checkImageGuidance(collection.fields, content);
  if (guidance.issues.length > 0) {
    return { ok: false, reason: "invalid", issues: guidance.issues };
  }

  const outcome = await db.begin(async (tx) => {
    let recordId = input.recordId;
    let previous: Record<string, unknown> | null = null;

    if (recordId) {
      const locked = await tx`
        SELECT id FROM cms_records
        WHERE id = ${recordId} AND collection = ${collection.name}
        FOR UPDATE
      `;
      if (locked.length === 0) throw new Error(`Record ${recordId} not found`);

      const latest = await getLatestRevision("record", recordId, tx);
      if (latest && latest.id !== input.baseRevisionId) {
        return { kind: "conflict" as const, newer: latest };
      }
      previous = latest?.content ?? null;
    }

    const refs = await refIssues(collection.fields, content, previous, tx);
    const missing = await missingVideoIssues(
      [{ fields: collection.fields, content }],
      tx,
    );
    const unknown = [...refs, ...missing];
    if (unknown.length > 0) {
      return { kind: "invalid" as const, issues: unknown };
    }

    // Removed fields (Q4) ride along from the revision this save replaces,
    // exactly as a slot's do: the form has no control for them, and accepting
    // them from the client would let anyone write arbitrary keys.
    const known = new Set(collection.fields.map((field) => field.name));
    const carried = Object.fromEntries(
      Object.entries(previous ?? {}).filter(
        ([key]) => !known.has(key) && !(key in content),
      ),
    );
    const stored = { ...carried, ...content };

    if (!recordId) {
      // Serialise new records per collection so two creates can't take the
      // same position: the advisory lock is keyed on the collection name and
      // released with the transaction.
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`cms_records:${collection.name}`}))`;
      const [created] = (await tx`
        INSERT INTO cms_records (collection, title, position, created_by)
        VALUES (
          ${collection.name},
          ${titleOf(collection, stored)},
          (SELECT COALESCE(MAX(position), 0) + 1 FROM cms_records
           WHERE collection = ${collection.name}),
          ${input.actorId}
        )
        RETURNING id
      `) as { id: string }[];
      recordId = created.id;
    } else {
      await tx`
        UPDATE cms_records
        SET title = ${titleOf(collection, stored)}, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${recordId}
      `;
    }

    const revision = await createRevision(
      {
        targetType: "record",
        targetId: recordId,
        content: stored,
        createdBy: input.actorId,
      },
      tx,
    );
    return { kind: "saved" as const, recordId, revision };
  });

  if (outcome.kind === "invalid") {
    return { ok: false, reason: "invalid", issues: outcome.issues };
  }
  if (outcome.kind === "conflict") {
    const author = outcome.newer.createdBy
      ? await findUserById(outcome.newer.createdBy)
      : null;
    return {
      ok: false,
      reason: "conflict",
      newer: {
        revisionId: outcome.newer.id,
        authorEmail: author?.email ?? null,
        createdAt: outcome.newer.createdAt,
      },
    };
  }
  return {
    ok: true,
    recordId: outcome.recordId,
    revision: outcome.revision,
    warnings: guidance.warnings,
  };
};

export type PublishRecordResult =
  | {
      ok: true;
      revisionId: string;
      contentVersion: number;
      changed: boolean;
      warnings: FieldIssue[];
    }
  | { ok: false; reason: "no-draft" }
  | { ok: false; reason: "invalid"; issues: FieldIssue[] }
  | { ok: false; reason: "stale"; latestRevisionId: string };

export interface PublishRecordInput {
  collection: CollectionRecord;
  recordId: string;
  /** Publish this revision; defaults to the newest draft. */
  revisionId?: string;
  /** Refuse when a newer revision exists than the one named. */
  requireLatest?: boolean;
}

/**
 * Put a record's draft live: the same rules a slot's publish follows (the
 * revision re-checked against the schema, its images locked and the
 * deleted-image check run, `content_version` bumped), under the record's row
 * lock.
 */
export const publishRecord = async (
  input: PublishRecordInput,
): Promise<PublishRecordResult> => {
  const { collection, recordId } = input;
  if (collection.removedAt) {
    throw new Error(`Collection "${collection.name}" is no longer published`);
  }

  return await db.begin(async (tx) => {
    const locked = (await tx`
      SELECT published_revision_id FROM cms_records
      WHERE id = ${recordId} AND collection = ${collection.name}
      FOR UPDATE
    `) as { published_revision_id: string | null }[];
    if (locked.length === 0) throw new Error(`Record ${recordId} not found`);

    const revision = input.revisionId
      ? await getRevisionById(input.revisionId, tx)
      : await getLatestRevision("record", recordId, tx);
    if (revision?.targetType !== "record" || revision.targetId !== recordId) {
      return { ok: false as const, reason: "no-draft" as const };
    }

    if (input.requireLatest) {
      const latest = await getLatestRevision("record", recordId, tx);
      if (latest && latest.id !== revision.id) {
        return {
          ok: false as const,
          reason: "stale" as const,
          latestRevisionId: latest.id,
        };
      }
    }

    const issues = blockContentIssues(collection, revision.content, {
      allowAdditionalFields: true,
      skipLinkText: true,
    });
    if (issues.length > 0) {
      return { ok: false as const, reason: "invalid" as const, issues };
    }

    if (locked[0].published_revision_id === revision.id) {
      return {
        ok: true as const,
        revisionId: revision.id,
        contentVersion: await readContentVersion(tx),
        changed: false,
        warnings: [],
      };
    }

    const existingMedia = await lockReferencedMedia(tx, revision.content);
    const deleted = [
      ...findDeletedImageIssues(
        collection.fields,
        revision.content,
        existingMedia,
      ),
      ...(await missingVideoIssues(
        [{ fields: collection.fields, content: revision.content }],
        tx,
      )),
    ];
    if (deleted.length > 0) {
      return {
        ok: false as const,
        reason: "invalid" as const,
        issues: deleted,
      };
    }
    const guidance = findImageGuidance(
      collection.fields,
      revision.content,
      await loadMediaSizes(
        referencedMediaIds(collection.fields, revision.content),
        tx,
      ),
    );

    await tx`
      UPDATE cms_records
      SET published_revision_id = ${revision.id}, updated_at = CURRENT_TIMESTAMP
      WHERE id = ${recordId}
    `;
    const contentVersion = await bumpContentVersion(tx);
    return {
      ok: true as const,
      revisionId: revision.id,
      contentVersion,
      changed: true,
      warnings: guidance.warnings,
    };
  });
};

/** The first of `<slug>-copy`, `<slug>-copy-2`… no record's latest draft holds. */
const freeCopySlug = async (
  collectionName: string,
  slug: string,
): Promise<string> => {
  const base = `${slug.replace(/-copy(-\d+)?$/, "")}-copy`;
  const rows = (await db`
    SELECT latest.content->>'slug' AS slug
    FROM cms_records r
    JOIN LATERAL (
      SELECT content FROM cms_revisions
      WHERE target_type = 'record' AND target_id = r.id
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    ) latest ON true
    WHERE r.collection = ${collectionName}
  `) as { slug: string | null }[];
  const taken = new Set(rows.map((row) => row.slug));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
};

/**
 * Copy a record into a new, unpublished one: its latest draft, with " (copy)"
 * after the title so the two can be told apart in the list.
 *
 * A text field named `slug` is a convention the CMS can't see into: sites
 * use it as the record's fixed name in links and look records up by it, so a
 * copy that kept it would shadow the original once published. The copy's
 * slug gets `-copy`, or `-copy-2` and up when that is taken by another
 * record's latest draft, so duplicating an event every month never collides.
 *
 * The copy goes through `saveRecordDraft` like any new record, so it is
 * validated and placed at the end of a manually ordered collection. If the
 * longer title is what the save refuses (a title field with a length cap),
 * the copy keeps the original title instead; the editor renames it next. Any
 * other refusal is returned as is: a draft saved before a schema change can
 * fail checks it once passed, and the editor needs to see why.
 */
export const duplicateRecord = async (input: {
  collection: CollectionRecord;
  recordId: string;
  actorId: string | null;
}): Promise<SaveRecordResult> => {
  const { collection } = input;
  const latest = await getLatestRevision("record", input.recordId);
  const content = { ...(latest?.content ?? {}) };
  const slugField = collection.fields.find(
    (field) => field.name === "slug" && field.kind === "text",
  );
  const slug = content.slug;
  if (slugField && typeof slug === "string" && slug.trim() !== "") {
    content.slug = await freeCopySlug(collection.name, slug.trim());
  }
  const title = content[collection.titleField];
  const save = (copy: Record<string, unknown>) =>
    saveRecordDraft({
      collection,
      recordId: null,
      content: copy,
      baseRevisionId: null,
      actorId: input.actorId,
    });

  // A collection titled by its slug already reads apart through the slug.
  if (
    typeof title !== "string" ||
    title.trim() === "" ||
    (slugField && collection.titleField === slugField.name)
  ) {
    return save(content);
  }
  const renamed = await save({
    ...content,
    [collection.titleField]: `${title.trim()} (copy)`,
  });
  const titleRefused =
    !renamed.ok &&
    renamed.reason === "invalid" &&
    renamed.issues.some(
      (issue) => issue.path.split(".")[0] === collection.titleField,
    );
  return titleRefused ? save(content) : renamed;
};

/**
 * Discard a record's draft: its fields go back to the live revision, and so
 * does the title the list shows, which a save copies out of the draft.
 */
export const discardRecordDraft = (input: {
  collection: CollectionRecord;
  recordId: string;
  actorId: string | null;
  expectedRevisionId?: string;
}): Promise<DiscardDraftResult> =>
  discardDraft({
    targetType: "record",
    targetId: input.recordId,
    actorId: input.actorId,
    expectedRevisionId: input.expectedRevisionId,
    also: async (tx, published) => {
      await tx`
        UPDATE cms_records
        SET title = ${titleOf(input.collection, published.content)}
        WHERE id = ${input.recordId}
      `;
    },
  });

/**
 * Take a record off the site. Its drafts stay, so publishing again puts the
 * newest one back; every ref to it drops out of the site's pages meanwhile.
 */
export const unpublishRecord = (
  recordId: string,
  expectedRevisionId?: string,
): Promise<UnpublishResult> =>
  clearPublished("cms_records", recordId, expectedRevisionId);

/**
 * Why a record's live revision could not be published again as it is: a deploy
 * changed the collection since it went live. Empty when it could.
 */
export const recordRepublishIssues = async (
  collection: CollectionRecord,
  record: Pick<RecordSummary, "publishedRevisionId">,
): Promise<FieldIssue[]> => {
  if (collection.removedAt) {
    return [
      {
        path: "(collection)",
        message: `The site no longer declares "${collection.name}".`,
      },
    ];
  }
  const live = record.publishedRevisionId
    ? await getRevisionById(record.publishedRevisionId)
    : null;
  return live
    ? blockContentIssues(collection, live.content, {
        allowAdditionalFields: true,
        skipLinkText: true,
      })
    : [];
};

/**
 * Delete a record and every revision it had.
 *
 * Refs that still name it are left as they are: the site's reader skips an
 * id with no published record, so the pages that pointed at it lose one entry
 * rather than breaking, and the editor sees "A deleted record" in the picker.
 * Returns false when there was no such record.
 */
export const deleteRecord = async (
  collection: CollectionRecord,
  recordId: string,
): Promise<boolean> =>
  await db.begin(async (tx) => {
    const rows = (await tx`
      DELETE FROM cms_records
      WHERE id = ${recordId} AND collection = ${collection.name}
      RETURNING published_revision_id
    `) as { published_revision_id: string | null }[];
    if (rows.length === 0) return false;
    await tx`
      DELETE FROM cms_preview_tokens
      WHERE subject_type = 'record' AND subject_id = ${recordId}
    `;
    await tx`
      DELETE FROM cms_revisions
      WHERE target_type = 'record' AND target_id = ${recordId}
    `;
    if (rows[0].published_revision_id) await bumpContentVersion(tx);
    return true;
  });

/**
 * Swap a record with its neighbour in the manual order.
 *
 * Only a manual collection has an order to change. A move changes what the
 * site lists, so it bumps `content_version` when either record is published.
 * Returns false when there is no neighbour that way (already first or last).
 */
export const moveRecord = async (
  collection: CollectionRecord,
  recordId: string,
  direction: "up" | "down",
): Promise<boolean> => {
  if (collection.order.field !== null) return false;
  return await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`cms_records:${collection.name}`}))`;
    const rows = (await tx`
      SELECT id, position, published_revision_id FROM cms_records
      WHERE collection = ${collection.name}
      ORDER BY position ASC, created_at ASC
    `) as {
      id: string;
      position: number;
      published_revision_id: string | null;
    }[];
    const index = rows.findIndex((row) => row.id === recordId);
    const other = direction === "up" ? index - 1 : index + 1;
    if (index === -1 || other < 0 || other >= rows.length) return false;

    // Renumber the whole collection 1..n in its new order: positions may have
    // gaps or ties (a delete, two old rows created together), and a swap of two
    // tied numbers would change nothing.
    const order = rows.map((row) => row.id);
    [order[index], order[other]] = [order[other], order[index]];
    for (const [i, id] of order.entries()) {
      await tx`UPDATE cms_records SET position = ${i + 1} WHERE id = ${id}`;
    }
    if (
      rows[index].published_revision_id ||
      rows[other].published_revision_id
    ) {
      await bumpContentVersion(tx);
    }
    return true;
  });
};
