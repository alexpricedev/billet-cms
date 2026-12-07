/**
 * Reading published collection records, for the site.
 *
 * A collection's records are rows in `cms_records`, each pointing at the
 * revision an editor published. This reader answers the three questions a
 * template asks of them, each in one call:
 *
 * - `listRecords(sql, "events", { where: { start: { gte: now } }, orderBy:
 *   { field: "start" }, limit: 1 })` — a filtered, ordered, paged list and the
 *   total it was paged from ("the next event", "listings in region X, page 2",
 *   "FAQs in category Y");
 * - `getRecord(sql, "people", id)` — one record;
 * - `getRecords(sql, "faqs", ids)` — the records a `ref` field names, in the
 *   order the editor set, with any that were deleted or unpublished dropped
 *   rather than breaking the page.
 *
 * The rules are the slot reader's. Only published content is read, and every
 * row is validated against the collection's published JSON Schema (and the
 * site's own definition, when passed) before it is returned; a row that fails
 * is skipped and logged, never thrown. A query is answered from an in-memory
 * cache that drops itself when `cms_meta.content_version` moves. A preview
 * token for a record replaces that record's published content with its newest
 * draft — in filters, ordering and the result — and makes every record read on
 * that request skip the cache; slot and page reads stay cached.
 *
 * Filters name the collection's fields and are checked against its published
 * metadata. A field the collection does not declare, or an operator its kind
 * cannot answer (a `gt` on a select), throws: that is a mistake in the site's
 * code, and it should fail where it is written rather than read as "no
 * records". An unreachable database or a missing table is logged and reads as
 * an empty list, like every other reader in this package.
 */
import type { SQL } from "bun";
import { type FieldMetadata, TABLES } from "../contract";
import {
  type BlockContent,
  type BlockFields,
  type CollectionDefinition,
  collectionContentReadSchema,
} from "../fields/definition";
import type { PreviewAccess } from "../preview";
import { validateContent } from "../schema";
import { ContentCache, readerCacheOptions } from "./cache";
import {
  type FieldFilter,
  type FieldFilterValue,
  type FieldOrder,
  FieldQueryError,
  type FieldWhere,
  orderConditions,
  orderList,
  pagingClauses,
  Query,
  whereConditions,
} from "./field-query";
import { defaultSkipLogger, type SkipLogger } from "./log";

/** A value a filter compares a field with. */
export type RecordFilterValue = FieldFilterValue;

/**
 * A condition on one field: a bare value (equality, or membership on a many
 * field), or `{ in, gt, gte, lt, lte }`. See `FieldFilter`.
 */
export type RecordFilter = FieldFilter;

/** Every condition must hold. */
export type RecordWhere = FieldWhere;

export type RecordOrder = FieldOrder;

export interface RecordReadOptions<F extends BlockFields = BlockFields> {
  /**
   * The site's own collection definition: each record is parsed against its
   * read schema too, and the result is typed from it. Passing the definition
   * as the second argument instead does the same.
   */
  collection?: CollectionDefinition<F>;
  /** The request's preview access, or `null` for a published read. */
  preview?: PreviewAccess | null;
}

export interface ListRecordsOptions<F extends BlockFields = BlockFields>
  extends RecordReadOptions<F> {
  where?: RecordWhere;
  /**
   * The order, field by field. Defaults to the collection's own: the editors'
   * manual order, or the field the collection declares. `"manual"` asks for
   * the editors' order explicitly.
   */
  orderBy?: RecordOrder | readonly RecordOrder[] | "manual";
  /** At most this many records. */
  limit?: number;
  /** Skip this many first, for paging. */
  offset?: number;
}

/** One published record. */
export interface CmsRecord<T = Record<string, unknown>> {
  id: string;
  content: T;
  updatedAt: Date;
}

/** A page of records, and how many matched before `limit` and `offset`. */
export interface CmsRecordList<T = Record<string, unknown>> {
  records: CmsRecord<T>[];
  total: number;
}

export interface RecordReaderOptions {
  sql: SQL;
  now?: () => number;
  versionPollMs?: number;
  onSkip?: SkipLogger;
}

interface CollectionRow {
  name: string;
  order_field: string | null;
  order_direction: "asc" | "desc";
  json_schema: Record<string, unknown>;
  fields: FieldMetadata[];
  removed_at: Date | null;
}

interface RecordRow {
  id: string;
  content: Record<string, unknown>;
  updated_at: Date;
  total: string | number;
}

/** What the cache holds for one query: rows already validated against the stored schema. */
interface CachedList {
  records: CmsRecord[];
  total: number;
}

type CollectionRef = string | CollectionDefinition;

const nameOf = (collection: CollectionRef): string =>
  typeof collection === "string" ? collection : collection.name;

const MANUAL_ORDER = "position ASC, created_at ASC, id ASC";

export interface RecordReader {
  listRecords<F extends BlockFields>(
    collection: CollectionDefinition<F>,
    options?: ListRecordsOptions<F>,
  ): Promise<CmsRecordList<BlockContent<F>>>;
  listRecords<T = Record<string, unknown>>(
    collection: string,
    options?: ListRecordsOptions,
  ): Promise<CmsRecordList<T>>;
  getRecord<F extends BlockFields>(
    collection: CollectionDefinition<F>,
    id: string,
    options?: RecordReadOptions<F>,
  ): Promise<CmsRecord<BlockContent<F>> | null>;
  getRecord<T = Record<string, unknown>>(
    collection: string,
    id: string,
    options?: RecordReadOptions,
  ): Promise<CmsRecord<T> | null>;
  getRecords<F extends BlockFields>(
    collection: CollectionDefinition<F>,
    ids: readonly string[] | string | null | undefined,
    options?: RecordReadOptions<F>,
  ): Promise<CmsRecord<BlockContent<F>>[]>;
  getRecords<T = Record<string, unknown>>(
    collection: string,
    ids: readonly string[] | string | null | undefined,
    options?: RecordReadOptions,
  ): Promise<CmsRecord<T>[]>;
  invalidate(): void;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Build a record reader with its own cache. One per pool. */
export const createRecordReader = (
  options: RecordReaderOptions,
): RecordReader => {
  const { sql } = options;
  const onSkip = options.onSkip ?? defaultSkipLogger;

  const loadCollection = async (
    name: string,
  ): Promise<CollectionRow | null> => {
    const rows = (await sql.unsafe(
      `SELECT name, order_field, order_direction, json_schema, fields, removed_at
       FROM ${TABLES.collections} WHERE name = $1`,
      [name],
    )) as CollectionRow[];
    return rows[0] ?? null;
  };

  interface QuerySpec {
    collection: string;
    where?: RecordWhere;
    orderBy?: ListRecordsOptions["orderBy"];
    limit?: number;
    offset?: number;
    ids?: string[];
    previewId?: string | null;
  }

  /** Run one query against the published (or previewed) records. */
  const run = async (spec: QuerySpec): Promise<CachedList> => {
    const collection = await loadCollection(spec.collection);
    if (!collection) {
      onSkip(`collection "${spec.collection}" is not published`);
      return { records: [], total: 0 };
    }
    if (collection.removed_at) {
      onSkip(`collection "${spec.collection}" is no longer declared`);
      return { records: [], total: 0 };
    }
    const fields = new Map(collection.fields.map((f) => [f.name, f]));

    const query = new Query();
    const collectionParam = query.bind(collection.name);
    const previewParam = query.bind(spec.previewId ?? null);
    const who = { fn: "listRecords", owner: `collection "${collection.name}"` };
    const conditions = whereConditions(query, who, fields, spec.where);
    if (spec.ids) {
      conditions.push(
        `id::text IN (SELECT jsonb_array_elements_text(${query.bind(JSON.stringify(spec.ids))}::text::jsonb))`,
      );
    }
    // The collection's own order unless the site names one; the editors'
    // manual order always breaks ties, so paging is stable.
    const orders =
      spec.orderBy === "manual"
        ? []
        : spec.orderBy === undefined
          ? collection.order_field
            ? [
                {
                  field: collection.order_field,
                  direction: collection.order_direction,
                },
              ]
            : []
          : orderList(spec.orderBy);
    const order = [
      ...orderConditions(query, who, fields, orders),
      MANUAL_ORDER,
    ].join(", ");
    const paging = pagingClauses(query, "listRecords", spec.limit, spec.offset);

    // `live` is each record's content as the site should see it: the published
    // revision, or — for the one record a preview token names — its newest
    // draft, so a filter or an order on a changed field previews correctly.
    const rows = (await sql.unsafe(
      `WITH live AS (
         SELECT rec.id, rec.position, rec.created_at, rec.updated_at,
                CASE WHEN rec.id::text = ${previewParam}::text THEN (
                  SELECT content FROM ${TABLES.revisions}
                  WHERE target_type = 'record' AND target_id = rec.id
                  ORDER BY created_at DESC, id DESC LIMIT 1
                ) ELSE pub.content END AS content
         FROM ${TABLES.records} rec
         LEFT JOIN ${TABLES.revisions} pub ON pub.id = rec.published_revision_id
         WHERE rec.collection = ${collectionParam}
           AND (rec.published_revision_id IS NOT NULL
                OR rec.id::text = ${previewParam}::text)
       )
       SELECT id, content, updated_at, COUNT(*) OVER () AS total
       FROM live
       WHERE content IS NOT NULL
         ${conditions.map((c) => `AND (${c})`).join("\n         ")}
       ORDER BY ${order}${paging}`,
      query.params,
    )) as RecordRow[];

    const records: CmsRecord[] = [];
    for (const row of rows) {
      const validation = validateContent(collection.json_schema, row.content, {
        allowAdditionalFields: true,
      });
      if (!validation.success) {
        onSkip(
          `record ${row.id} in "${collection.name}" doesn't match its published schema`,
        );
        continue;
      }
      records.push({
        id: row.id,
        content: row.content,
        updatedAt: row.updated_at,
      });
    }
    return { records, total: rows.length > 0 ? Number(rows[0].total) : 0 };
  };

  const cache = new ContentCache<CachedList>({
    ...readerCacheOptions(sql, options, onSkip),
    load: (key) => run(JSON.parse(key) as QuerySpec),
  });

  /** Read through the cache, or around it for a record preview. */
  const read = async (
    spec: QuerySpec,
    preview: PreviewAccess | null | undefined,
  ): Promise<CachedList> => {
    try {
      if (preview?.subjectType === "record") {
        return await run({ ...spec, previewId: preview.subjectId });
      }
      return await cache.get(JSON.stringify(spec));
    } catch (error) {
      if (error instanceof FieldQueryError) throw error;
      onSkip(
        `could not read collection "${spec.collection}": ${error instanceof Error ? error.message : String(error)}`,
      );
      return { records: [], total: 0 };
    }
  };

  /** Parse each record against the site's own definition, when given one. */
  const parsed = (
    records: CmsRecord[],
    definition: CollectionDefinition | undefined,
  ): CmsRecord[] => {
    if (!definition) return records;
    const schema = collectionContentReadSchema(definition);
    const out: CmsRecord[] = [];
    for (const record of records) {
      const result = schema.safeParse(record.content);
      if (!result.success) {
        onSkip(
          `record ${record.id} in "${definition.name}" doesn't match the site's own definition`,
        );
        continue;
      }
      out.push({ ...record, content: result.data as Record<string, unknown> });
    }
    return out;
  };

  const definitionOf = (
    collection: CollectionRef,
    options: RecordReadOptions | undefined,
  ): CollectionDefinition | undefined =>
    options?.collection ??
    (typeof collection === "string" ? undefined : collection);

  const reader = {
    async listRecords(
      collection: CollectionRef,
      options: ListRecordsOptions = {},
    ): Promise<CmsRecordList> {
      const result = await read(
        {
          collection: nameOf(collection),
          ...(options.where ? { where: options.where } : {}),
          ...(options.orderBy ? { orderBy: options.orderBy } : {}),
          ...(options.limit !== undefined ? { limit: options.limit } : {}),
          ...(options.offset !== undefined ? { offset: options.offset } : {}),
        },
        options.preview,
      );
      return {
        records: parsed(result.records, definitionOf(collection, options)),
        total: result.total,
      };
    },

    async getRecord(
      collection: CollectionRef,
      id: string,
      options: RecordReadOptions = {},
    ): Promise<CmsRecord | null> {
      const [record] = await reader.getRecords(collection, [id], options);
      return record ?? null;
    },

    async getRecords(
      collection: CollectionRef,
      ids: readonly string[] | string | null | undefined,
      options: RecordReadOptions = {},
    ): Promise<CmsRecord[]> {
      const list =
        ids === null || ids === undefined
          ? []
          : typeof ids === "string"
            ? [ids]
            : [...ids];
      // An id that isn't a UUID can't name a record, and would only cost a
      // query; a repeated one is shown once, where it first appears.
      const wanted = [...new Set(list.filter((id) => UUID_PATTERN.test(id)))];
      if (wanted.length === 0) return [];
      const result = await read(
        { collection: nameOf(collection), ids: wanted, orderBy: "manual" },
        options.preview,
      );
      const byId = new Map(
        parsed(result.records, definitionOf(collection, options)).map(
          (record) => [record.id, record],
        ),
      );
      return wanted.flatMap((id) => {
        const record = byId.get(id);
        return record ? [record] : [];
      });
    },

    invalidate(): void {
      cache.invalidate();
    },
  };
  return reader as RecordReader;
};

const readers = new WeakMap<SQL, RecordReader>();

/** The process-wide record reader for a pool, created on first use. */
export const getRecordReader = (sql: SQL): RecordReader => {
  const existing = readers.get(sql);
  if (existing) return existing;
  const reader = createRecordReader({ sql });
  readers.set(sql, reader);
  return reader;
};

/**
 * A collection's published records, filtered, ordered and paged, with the
 * total they were paged from.
 *
 * ```ts
 * const { records, total } = await listRecords(sql, listings, {
 *   where: { directory: "ecologists", regions: "london" },
 *   orderBy: { field: "name" },
 *   limit: 20,
 *   offset: 20,
 * });
 * ```
 */
export function listRecords<F extends BlockFields>(
  sql: SQL,
  collection: CollectionDefinition<F>,
  options?: ListRecordsOptions<F>,
): Promise<CmsRecordList<BlockContent<F>>>;
export function listRecords<T = Record<string, unknown>>(
  sql: SQL,
  collection: string,
  options?: ListRecordsOptions,
): Promise<CmsRecordList<T>>;
export function listRecords(
  sql: SQL,
  collection: CollectionRef,
  options?: ListRecordsOptions,
): Promise<CmsRecordList> {
  return getRecordReader(sql).listRecords(collection as string, options);
}

/** One published record, or `null` when it is missing or unpublished. */
export function getRecord<F extends BlockFields>(
  sql: SQL,
  collection: CollectionDefinition<F>,
  id: string,
  options?: RecordReadOptions<F>,
): Promise<CmsRecord<BlockContent<F>> | null>;
export function getRecord<T = Record<string, unknown>>(
  sql: SQL,
  collection: string,
  id: string,
  options?: RecordReadOptions,
): Promise<CmsRecord<T> | null>;
export function getRecord(
  sql: SQL,
  collection: CollectionRef,
  id: string,
  options?: RecordReadOptions,
): Promise<CmsRecord | null> {
  return getRecordReader(sql).getRecord(collection as string, id, options);
}

/**
 * The published records a `ref` value names, in its order. Takes a single id
 * or an array (either shape a ref stores), and drops any id whose record was
 * deleted or unpublished, so a page shows the rest.
 */
export function getRecords<F extends BlockFields>(
  sql: SQL,
  collection: CollectionDefinition<F>,
  ids: readonly string[] | string | null | undefined,
  options?: RecordReadOptions<F>,
): Promise<CmsRecord<BlockContent<F>>[]>;
export function getRecords<T = Record<string, unknown>>(
  sql: SQL,
  collection: string,
  ids: readonly string[] | string | null | undefined,
  options?: RecordReadOptions,
): Promise<CmsRecord<T>[]>;
export function getRecords(
  sql: SQL,
  collection: CollectionRef,
  ids: readonly string[] | string | null | undefined,
  options?: RecordReadOptions,
): Promise<CmsRecord[]> {
  return getRecordReader(sql).getRecords(collection as string, ids, options);
}
