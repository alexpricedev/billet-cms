/**
 * Tags: one set of labels the editors keep, shared by every collection.
 *
 * A `tag()` field stores tag ids (`cms_tags.id`), and the site filters records
 * by a tag's slug, so a tag is content an editor manages here, not a definition
 * a deploy publishes. Every write bumps `content_version`: the site's record
 * cache holds results filtered by slug, and a renamed or deleted tag changes
 * which records a filter matches.
 *
 * The CMS's Tags screen and the MCP tag tools both write through these
 * functions, so a slug is checked the same way whoever sent it.
 */
import {
  MAX_TAG_LABEL_LENGTH,
  MAX_TAG_SLUG_LENGTH,
  TAG_SLUG_PATTERN,
} from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { db } from "../database";
import { bumpContentVersion } from "./publishing";

export interface TagRecord {
  id: string;
  slug: string;
  label: string;
  createdAt: Date;
  updatedAt: Date;
}

interface TagRow {
  id: string;
  slug: string;
  label: string;
  created_at: Date;
  updated_at: Date;
}

const toTag = (row: TagRow): TagRecord => ({
  id: row.id,
  slug: row.slug,
  label: row.label,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** The unique index on `cms_tags.slug` (migration 027). */
const SLUG_INDEX = "cms_tags_slug_idx";

/** Which input a refusal is about, so a form can mark the right field. */
export type TagField = "slug" | "label";

export interface TagIssue {
  field: TagField;
  message: string;
}

export type TagWriteResult =
  | { ok: true; tag: TagRecord }
  | { ok: false; reason: "invalid"; issues: TagIssue[] }
  | { ok: false; reason: "not-found" };

export interface TagInput {
  slug: string;
  label: string;
}

/** Every tag, by label: the order the Tags screen and every picker show. */
export const listTags = async (sql: SQL = db): Promise<TagRecord[]> => {
  const rows = (await sql`
    SELECT id, slug, label, created_at, updated_at
    FROM cms_tags
    ORDER BY lower(label), slug
  `) as TagRow[];
  return rows.map(toTag);
};

export const getTagById = async (
  id: string,
  sql: SQL = db,
): Promise<TagRecord | null> => {
  const rows = (await sql`
    SELECT id, slug, label, created_at, updated_at
    FROM cms_tags WHERE id = ${id}
  `) as TagRow[];
  return rows[0] ? toTag(rows[0]) : null;
};

export const getTagBySlug = async (
  slug: string,
  sql: SQL = db,
): Promise<TagRecord | null> => {
  const rows = (await sql`
    SELECT id, slug, label, created_at, updated_at
    FROM cms_tags WHERE slug = ${slug}
  `) as TagRow[];
  return rows[0] ? toTag(rows[0]) : null;
};

/** Turn a label into the slug it suggests: "Planning & Policy" → "planning-policy". */
export const slugifyTag = (label: string): string =>
  label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_TAG_SLUG_LENGTH)
    .replace(/-+$/, "");

const SLUG_TAKEN_MESSAGE = "Another tag already uses this slug.";

/** The trimmed input and its issues; an empty slug is filled from the label. */
const checkInput = (
  input: TagInput,
): { slug: string; label: string; issues: TagIssue[] } => {
  const label = input.label.trim();
  const slug = input.slug.trim() || slugifyTag(label);
  const issues: TagIssue[] = [];
  if (label === "") {
    issues.push({ field: "label", message: "Give the tag a name." });
  } else if (label.length > MAX_TAG_LABEL_LENGTH) {
    issues.push({
      field: "label",
      message: `Keep the name to ${MAX_TAG_LABEL_LENGTH} characters or fewer.`,
    });
  }
  if (slug === "") {
    // Only reachable with a label of nothing but punctuation; the label's own
    // issue already covers an empty one.
    if (label !== "") {
      issues.push({
        field: "slug",
        message: "Give the tag a slug: lower-case letters and numbers.",
      });
    }
  } else if (slug.length > MAX_TAG_SLUG_LENGTH) {
    issues.push({
      field: "slug",
      message: `Keep the slug to ${MAX_TAG_SLUG_LENGTH} characters or fewer.`,
    });
  } else if (!TAG_SLUG_PATTERN.test(slug)) {
    issues.push({
      field: "slug",
      message:
        "Use lower-case letters and numbers, with words joined by hyphens.",
    });
  }
  return { slug, label, issues };
};

const isSlugConflict = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { errno?: unknown }).errno;
  const index = (error as { constraint?: unknown }).constraint;
  return code === "23505" && index === SLUG_INDEX;
};

const slugTaken = (): TagWriteResult => ({
  ok: false,
  reason: "invalid",
  issues: [{ field: "slug", message: SLUG_TAKEN_MESSAGE }],
});

/** Add a tag. An empty slug is made from the label. */
export const createTag = async (
  input: TagInput,
  sql: SQL = db,
): Promise<TagWriteResult> => {
  const { slug, label, issues } = checkInput(input);
  if (issues.length > 0) return { ok: false, reason: "invalid", issues };
  try {
    return await sql.begin(async (tx) => {
      const rows = (await tx`
        INSERT INTO cms_tags (slug, label)
        VALUES (${slug}, ${label})
        RETURNING id, slug, label, created_at, updated_at
      `) as TagRow[];
      await bumpContentVersion(tx);
      return { ok: true as const, tag: toTag(rows[0]) };
    });
  } catch (error) {
    if (isSlugConflict(error)) return slugTaken();
    throw error;
  }
};

/**
 * Rename a tag: its label, its slug, or both. Records keep the tag either way,
 * because they store its id; a site filtering by the old slug stops matching.
 */
export const updateTag = async (
  id: string,
  input: TagInput,
  sql: SQL = db,
): Promise<TagWriteResult> => {
  const { slug, label, issues } = checkInput(input);
  if (issues.length > 0) return { ok: false, reason: "invalid", issues };
  try {
    return await sql.begin(async (tx) => {
      const rows = (await tx`
        UPDATE cms_tags
        SET slug = ${slug}, label = ${label}, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${id}
        RETURNING id, slug, label, created_at, updated_at
      `) as TagRow[];
      if (!rows[0]) return { ok: false as const, reason: "not-found" as const };
      await bumpContentVersion(tx);
      return { ok: true as const, tag: toTag(rows[0]) };
    });
  } catch (error) {
    if (isSlugConflict(error)) return slugTaken();
    throw error;
  }
};

/**
 * Delete a tag. The ids already stored in revisions stay where they are and
 * match nothing: the site's filters skip them, and the record form drops one
 * the next time that record is saved.
 */
export const deleteTag = async (id: string, sql: SQL = db): Promise<boolean> =>
  sql.begin(async (tx) => {
    const rows = (await tx`
      DELETE FROM cms_tags WHERE id = ${id} RETURNING id
    `) as { id: string }[];
    if (rows.length === 0) return false;
    await bumpContentVersion(tx);
    return true;
  });

/** How many records' newest revisions carry each tag, for the Tags screen. */
export const countTagUses = async (
  sql: SQL = db,
): Promise<Map<string, number>> => {
  // A record's tags can sit in any `tag` field its collection declares, at the
  // top level; the screen's count is a guide, so nested tag fields (inside a
  // list or group) are not walked here.
  const rows = (await sql`
    WITH latest AS (
      SELECT DISTINCT ON (r.id) r.id, r.collection, rev.content
      FROM cms_records r
      JOIN cms_revisions rev
        ON rev.target_type = 'record' AND rev.target_id = r.id
      ORDER BY r.id, rev.created_at DESC, rev.id DESC
    ),
    tag_fields AS (
      SELECT c.name AS collection, field ->> 'name' AS field
      FROM cms_collections c, jsonb_array_elements(c.fields) AS field
      WHERE field ->> 'kind' = 'tag' AND c.removed_at IS NULL
    )
    SELECT tag_id, count(DISTINCT latest.id)::int AS uses
    FROM latest
    JOIN tag_fields ON tag_fields.collection = latest.collection
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE jsonb_typeof(latest.content -> tag_fields.field)
        WHEN 'array' THEN latest.content -> tag_fields.field
        WHEN 'string' THEN jsonb_build_array(latest.content -> tag_fields.field)
        ELSE '[]'::jsonb
      END
    ) AS tag_id
    GROUP BY tag_id
  `) as { tag_id: string; uses: number }[];
  return new Map(rows.map((row) => [row.tag_id, row.uses]));
};
