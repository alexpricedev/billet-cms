/**
 * What uses something in a library: the pages, slots, records and menus whose
 * published content, or newest unpublished draft, names it.
 *
 * There is no usage index to keep in step. Content names a library item by its
 * id in a fixed shape wherever it sits, so one `jsonb_path_exists` over the
 * stored revisions finds every use. Drafts count, because these answer "what
 * breaks if this is deleted", and a draft about to be published deserves the
 * warning too.
 */
import type { SQL } from "bun";

export interface ContentUsage {
  kind: "page" | "slot" | "record" | "menu";
  id: string;
  /** A page's title, a slot's or menu's label (or name), a record's title. */
  label: string;
  /** A page's URL, a slot's or menu's name, or a record's collection. */
  detail: string;
  /** The live content uses it. */
  published: boolean;
  /** The newest draft, not yet published, uses it. */
  draft: boolean;
}

interface UsageRow {
  kind: ContentUsage["kind"];
  id: string;
  label: string;
  detail: string;
  in_published: boolean;
  in_draft: boolean;
}

/**
 * Everything whose content matches `path`, a jsonpath that names the item as
 * `$id`. The path is always a constant in the calling service; the id is bound.
 */
export const findContentUsage = async (
  path: string,
  id: string,
  sql: SQL,
): Promise<ContentUsage[]> => {
  const rows = (await sql`
    WITH targets AS (
      SELECT 'page' AS kind, p.id, p.title AS label, p.url AS detail,
             p.published_revision_id AS published_id
      FROM cms_pages p
      UNION ALL
      SELECT 'slot', s.id, COALESCE(s.label, s.name), s.name,
             s.published_revision_id
      FROM cms_slots s
      UNION ALL
      SELECT 'record', rec.id, rec.title, rec.collection,
             rec.published_revision_id
      FROM cms_records rec
      UNION ALL
      SELECT 'menu', m.id, COALESCE(m.label, m.name), m.name,
             m.published_revision_id
      FROM cms_menus m
    ),
    checked AS (
      SELECT t.kind, t.id, t.label, t.detail,
             EXISTS (
               SELECT 1 FROM cms_revisions r
               WHERE r.id = t.published_id
                 AND jsonb_path_exists(r.content, ${path}::text::jsonpath,
                       jsonb_build_object('id', ${id}::text))
             ) AS in_published,
             EXISTS (
               SELECT 1 FROM (
                 SELECT r.id, r.content FROM cms_revisions r
                 WHERE r.target_type = t.kind AND r.target_id = t.id
                 ORDER BY r.created_at DESC, r.id DESC
                 LIMIT 1
               ) latest
               WHERE latest.id IS DISTINCT FROM t.published_id
                 AND jsonb_path_exists(latest.content, ${path}::text::jsonpath,
                       jsonb_build_object('id', ${id}::text))
             ) AS in_draft
      FROM targets t
    )
    SELECT kind, id, label, detail, in_published, in_draft
    FROM checked
    WHERE in_published OR in_draft
    ORDER BY kind, lower(label), id
  `) as UsageRow[];
  return rows.map((row) => ({
    kind: row.kind,
    id: row.id,
    label: row.label,
    detail: row.detail,
    published: row.in_published,
    draft: row.in_draft,
  }));
};
