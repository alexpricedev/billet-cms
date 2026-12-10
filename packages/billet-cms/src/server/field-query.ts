/**
 * The SQL behind a site's filtered, ordered read of typed fields.
 *
 * `listRecords` filters a record's content and `listPages` a page's own
 * fields; both are a jsonb object of published fields, checked against the
 * metadata the site published, so they share this builder. It is internal:
 * neither the query nor its helpers are part of the package's exports.
 *
 * Every value is a bound parameter, and every field name too — the only text
 * spliced into the SQL is operators and casts chosen here. The SQL expression
 * holding the content is always the column alias `content`.
 */
import { type FieldMetadata, TABLES } from "../contract";

/** A value a filter compares a field with. */
export type FieldFilterValue = string | number | boolean;

/**
 * A condition on one field.
 *
 * A bare value is equality — or, on a `select({ many: true })`, a many `ref`
 * or a many `tag`, membership ("regions include london"). `in` matches any of
 * several values (for a many field: shares any of them). A `tag` field is
 * filtered by a tag's slug or its id, never by what is stored: the content
 * holds ids, and a site names a tag by its slug. `gt`, `gte`, `lt` and `lte`
 * compare a `number`, a `date` or a `text` field: dates compare as dates
 * because they are stored as fixed-width text (`formatCmsDate` builds the
 * value to compare with).
 */
export type FieldFilter =
  | FieldFilterValue
  | {
      in?: readonly FieldFilterValue[];
      gt?: string | number;
      gte?: string | number;
      lt?: string | number;
      lte?: string | number;
    };

/** Every condition must hold. */
export type FieldWhere = Record<string, FieldFilter>;

export interface FieldOrder {
  field: string;
  direction?: "asc" | "desc";
}

/** Who is asking and about what, for the message a mistake throws. */
export interface QueryOwner {
  /** The function the site called, e.g. `listRecords`. */
  fn: string;
  /** What the fields belong to, e.g. `collection "events"`. */
  owner: string;
}

/**
 * A query under construction: SQL text with `$n` placeholders, and their values.
 *
 * A JSON value is bound as its text and cast `::text::jsonb`, never straight to
 * `::jsonb`: Bun JSON-encodes a string bound at a jsonb parameter, so
 * `'["london"]'` would arrive as one jsonb *string* and match nothing.
 */
export class Query {
  readonly params: unknown[] = [];

  /** Bind a value and return its placeholder. */
  bind(value: unknown): string {
    this.params.push(value);
    return `$${this.params.length}`;
  }
}

/** An error a caller's mistake throws, so a reader can tell it from a failed read. */
export class FieldQueryError extends Error {}

const isOperatorObject = (
  filter: FieldFilter,
): filter is Exclude<FieldFilter, FieldFilterValue> =>
  typeof filter === "object" && filter !== null;

const COMPARABLE_KINDS = new Set(["number", "date", "text"]);
const EQUATABLE_KINDS = new Set([
  "text",
  "number",
  "boolean",
  "date",
  "select",
  "ref",
  "tag",
]);

/**
 * The jsonb array of the ids of the tags `slugs` (a bound jsonb array of
 * strings) names, each by its slug or its id; SQL NULL when it names none, so
 * a filter on an unknown tag matches nothing rather than everything — a many
 * field contains the empty array, and `@> '[]'` is always true.
 */
const tagIds = (slugs: string): string =>
  `(SELECT jsonb_agg(tag.id::text) FROM ${TABLES.tags} AS tag WHERE tag.slug IN (SELECT jsonb_array_elements_text(${slugs}::text::jsonb)) OR tag.id::text IN (SELECT jsonb_array_elements_text(${slugs}::text::jsonb)))`;

const COMPARISONS = [
  ["gt", ">"],
  ["gte", ">="],
  ["lt", "<"],
  ["lte", "<="],
] as const;

/** The SQL condition for one field filter. */
const condition = (
  query: Query,
  who: QueryOwner,
  field: FieldMetadata | undefined,
  name: string,
  filter: FieldFilter,
): string => {
  const fail = (message: string): never => {
    throw new FieldQueryError(`${who.fn}: ${message}`);
  };
  if (!field) return fail(`${who.owner} has no field "${name}" to filter on`);
  if (!EQUATABLE_KINDS.has(field.kind)) {
    return fail(
      `"${name}" in ${who.owner} is a ${field.kind} field, which can't be filtered`,
    );
  }
  const key = query.bind(name);
  const value = `content -> ${key}::text`;
  const many = field.many === true;

  if (field.kind === "tag")
    return tagCondition(query, fail, name, value, many, filter);

  if (!isOperatorObject(filter)) {
    const bound = query.bind(JSON.stringify(many ? [filter] : filter));
    return many
      ? `${value} @> ${bound}::text::jsonb`
      : `${value} = ${bound}::text::jsonb`;
  }

  const parts: string[] = [];
  if (filter.in !== undefined) {
    if (!Array.isArray(filter.in)) fail(`"${name}" { in } must be an array`);
    const bound = query.bind(JSON.stringify(filter.in));
    parts.push(
      many
        ? `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE '[]'::jsonb END) AS element WHERE ${bound}::text::jsonb @> jsonb_build_array(element))`
        : `${bound}::text::jsonb @> jsonb_build_array(${value})`,
    );
  }
  for (const [operator, sqlOperator] of COMPARISONS) {
    const bound = filter[operator];
    if (bound === undefined) continue;
    if (!COMPARABLE_KINDS.has(field.kind) || many) {
      fail(
        `"${name}" in ${who.owner} is a ${field.kind} field, which can't be compared with ${operator}`,
      );
    }
    if (field.kind === "number") {
      if (typeof bound !== "number" || !Number.isFinite(bound)) {
        fail(`"${name}" { ${operator} } needs a number`);
      }
      parts.push(
        `CASE WHEN jsonb_typeof(${value}) = 'number' THEN (content ->> ${key}::text)::numeric END ${sqlOperator} ${query.bind(bound)}::numeric`,
      );
    } else {
      if (typeof bound !== "string") {
        fail(`"${name}" { ${operator} } needs a string`);
      }
      // "C" collation compares byte by byte, which is what makes a stored date
      // compare as a date; a locale collation may skip the hyphens.
      parts.push(
        `(content ->> ${key}::text) COLLATE "C" ${sqlOperator} ${query.bind(bound)}::text COLLATE "C"`,
      );
    }
  }
  if (parts.length === 0) {
    fail(
      `the filter on "${name}" names no condition; use a value, or in, gt, gte, lt or lte`,
    );
  }
  return parts.join(" AND ");
};

/** The condition on a `tag` field: membership of the named tags' ids. */
const tagCondition = (
  query: Query,
  fail: (message: string) => never,
  name: string,
  value: string,
  many: boolean,
  filter: FieldFilter,
): string => {
  const slugs = (values: readonly unknown[]): string => {
    if (!values.every((slug) => typeof slug === "string")) {
      fail(`"${name}" is a tag field, filtered by a tag's slug or id`);
    }
    return query.bind(JSON.stringify(values));
  };

  if (!isOperatorObject(filter)) {
    const ids = tagIds(slugs([filter]));
    // A bare value is one tag, so its ids are at most one: the slug's.
    return many
      ? `${value} @> ${ids}`
      : `${ids} @> jsonb_build_array(${value})`;
  }
  const { in: any, ...rest } = filter;
  if (Object.keys(rest).length > 0) {
    fail(
      `"${name}" is a tag field, which can only be matched with a value or in`,
    );
  }
  if (any === undefined) {
    fail(`the filter on "${name}" names no condition; use a value or in`);
  }
  if (!Array.isArray(any)) fail(`"${name}" { in } must be an array`);
  const ids = tagIds(slugs(any as readonly unknown[]));
  return many
    ? `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE '[]'::jsonb END) AS element WHERE ${ids} @> jsonb_build_array(element))`
    : `${ids} @> jsonb_build_array(${value})`;
};

/** One SQL condition per filtered field. */
export const whereConditions = (
  query: Query,
  who: QueryOwner,
  fields: ReadonlyMap<string, FieldMetadata>,
  where: FieldWhere | undefined,
): string[] =>
  Object.entries(where ?? {}).map(([name, filter]) =>
    condition(query, who, fields.get(name), name, filter),
  );

/** The `ORDER BY` terms for the named fields, nulls last. */
export const orderConditions = (
  query: Query,
  who: QueryOwner,
  fields: ReadonlyMap<string, FieldMetadata>,
  orders: readonly FieldOrder[],
): string[] =>
  orders.map(({ field: name, direction = "asc" }) => {
    const field = fields.get(name);
    // A tag's id has no order an editor would recognise, so a tag field is
    // filtered on, never sorted by.
    if (
      !field ||
      field.many ||
      field.kind === "tag" ||
      !EQUATABLE_KINDS.has(field.kind)
    ) {
      throw new FieldQueryError(
        `${who.fn}: ${who.owner} can't be ordered by "${name}"`,
      );
    }
    if (direction !== "asc" && direction !== "desc") {
      throw new FieldQueryError(
        `${who.fn}: order direction must be "asc" or "desc"`,
      );
    }
    const key = query.bind(name);
    const expression =
      field.kind === "number"
        ? `CASE WHEN jsonb_typeof(content -> ${key}::text) = 'number' THEN (content ->> ${key}::text)::numeric END`
        : field.kind === "boolean"
          ? `CASE WHEN jsonb_typeof(content -> ${key}::text) = 'boolean' THEN (content ->> ${key}::text)::boolean END`
          : `(content ->> ${key}::text) COLLATE "C"`;
    return `${expression} ${direction.toUpperCase()} NULLS LAST`;
  });

/** `orderBy` as a list, whichever shape the site passed. */
export const orderList = (
  orderBy: FieldOrder | readonly FieldOrder[] | undefined,
): readonly FieldOrder[] =>
  orderBy === undefined
    ? []
    : Array.isArray(orderBy)
      ? orderBy
      : [orderBy as FieldOrder];

/** `LIMIT` and `OFFSET` clauses, refusing anything but a non-negative integer. */
export const pagingClauses = (
  query: Query,
  fn: string,
  limit: number | undefined,
  offset: number | undefined,
): string => {
  let sql = "";
  for (const [label, value] of [
    ["LIMIT", limit],
    ["OFFSET", offset],
  ] as const) {
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < 0) {
      throw new FieldQueryError(
        `${fn}: ${label.toLowerCase()} must be a non-negative integer`,
      );
    }
    sql += ` ${label} ${query.bind(value)}`;
  }
  return sql;
};
