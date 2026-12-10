/**
 * The record ids a piece of content points at, through its `ref` fields.
 *
 * The schema can only say a ref is a UUID. Whether that UUID is a record in
 * the collection the field names is a `cms_records` row, so a save checks it
 * here: a typo'd id from an MCP load, or a record from the wrong collection,
 * is refused on the field that holds it.
 *
 * A ref that pointed at a record before this save is left alone even when the
 * record has since been deleted. The site already drops a deleted record from
 * the page; refusing the save would stop an editor fixing an unrelated typo
 * until they had first chosen a replacement for something they never touched.
 *
 * A `tag` field's ids are checked the same way, against `cms_tags`: its uses
 * carry `TAG_OPTIONS_KEY` where a ref's carry the collection.
 */
import type { FieldMetadata } from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { inList } from "../../utils/sql";
import { db } from "../database";
import type { FieldIssue } from "./drafts";
import { TAG_OPTIONS_KEY } from "./record-options";

export interface RefUse {
  /** Dotted path to the id, e.g. `speakers.1` or `cta.author`. */
  path: string;
  collection: string;
  id: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const collectFrom = (
  field: FieldMetadata,
  value: unknown,
  path: string,
  out: RefUse[],
): void => {
  if (value === undefined || value === null) return;
  switch (field.kind) {
    case "ref":
    case "tag": {
      const collection =
        field.kind === "tag" ? TAG_OPTIONS_KEY : (field.collection ?? "");
      if (field.many) {
        if (!Array.isArray(value)) return;
        value.forEach((id, index) => {
          if (typeof id === "string") {
            out.push({ path: `${path}.${index}`, collection, id });
          }
        });
      } else if (typeof value === "string") {
        out.push({ path, collection, id: value });
      }
      return;
    }
    case "list": {
      // A list item is a bare value with no key of its own, so it is walked by
      // the item metadata (`of`) on the item's value, never looked up by name.
      if (!field.of || !Array.isArray(value)) return;
      const of = field.of;
      value.forEach((item, index) => {
        collectFrom(of, item, `${path}.${index}`, out);
      });
      return;
    }
    case "group": {
      if (!isRecord(value)) return;
      for (const child of field.fields ?? []) {
        collectFrom(child, value[child.name], `${path}.${child.name}`, out);
      }
      return;
    }
    default:
      return;
  }
};

/** Every ref in `content`, walked through the metadata tree. */
export const collectRefs = (
  fields: readonly FieldMetadata[],
  content: unknown,
): RefUse[] => {
  if (!isRecord(content)) return [];
  const out: RefUse[] = [];
  for (const field of fields) {
    collectFrom(field, content[field.name], field.name, out);
  }
  return out;
};

/** The message on a ref that names no record in its collection. */
export const MISSING_RECORD_MESSAGE =
  "That record doesn't exist. Choose another.";

/** The message on a tag field holding an id that is no tag. */
export const MISSING_TAG_MESSAGE = "That tag doesn't exist. Choose another.";

/**
 * Issues for every ref in `content` that names no record in its collection,
 * skipping ids `previous` (the content this save replaces) already held.
 */
export const refIssues = async (
  fields: readonly FieldMetadata[],
  content: unknown,
  previous: unknown = null,
  sql: SQL = db,
): Promise<FieldIssue[]> =>
  missingRefIssues(
    collectRefs(fields, content),
    new Set(collectRefs(fields, previous).map(({ id }) => id)),
    sql,
  );

/** One block of a page: the fields its type declares and its stored value. */
interface BlockRefSource {
  fields: readonly FieldMetadata[];
  content: unknown;
}

/** Every ref across a page's blocks, its path prefixed with `blocks.<i>.`. */
export const collectBlockRefs = (
  blocks: readonly (BlockRefSource | null)[],
): RefUse[] =>
  blocks.flatMap((block, index) =>
    block
      ? collectRefs(block.fields, block.content).map((use) => ({
          ...use,
          path: `blocks.${index}.${use.path}`,
        }))
      : [],
  );

/**
 * Issues for the refs in `uses` that name no record in their collection,
 * leaving out any id in `carried` — the ids the content being replaced held.
 */
export const missingRefIssues = async (
  uses: readonly RefUse[],
  carried: ReadonlySet<string>,
  sql: SQL = db,
): Promise<FieldIssue[]> => {
  const toCheck = uses.filter(({ id }) => !carried.has(id));
  if (toCheck.length === 0) return [];

  const ids = [...new Set(toCheck.map(({ id }) => id))];
  const rows = (await sql`
    SELECT id, collection FROM cms_records WHERE id IN ${inList(ids)}
    UNION ALL
    SELECT id, ${TAG_OPTIONS_KEY} AS collection FROM cms_tags
    WHERE id IN ${inList(ids)}
  `) as { id: string; collection: string }[];
  const found = new Map(rows.map((row) => [row.id, row.collection]));

  return toCheck
    .filter(({ id, collection }) => found.get(id) !== collection)
    .map(({ path, collection }) => ({
      path,
      message:
        collection === TAG_OPTIONS_KEY
          ? MISSING_TAG_MESSAGE
          : MISSING_RECORD_MESSAGE,
    }));
};

/**
 * The collections a metadata tree's ref fields name, for the pickers, plus
 * `TAG_OPTIONS_KEY` when it has a tag field.
 */
export const refCollections = (
  fields: readonly FieldMetadata[],
): Set<string> => {
  const names = new Set<string>();
  const walk = (field: FieldMetadata): void => {
    if (field.kind === "ref" && field.collection) names.add(field.collection);
    if (field.kind === "tag") names.add(TAG_OPTIONS_KEY);
    if (field.of) walk(field.of);
    for (const child of field.fields ?? []) walk(child);
  };
  for (const field of fields) walk(field);
  return names;
};
