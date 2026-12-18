/** As much of a published field as the walk reads. */
interface FieldNode {
  readonly name: string;
  readonly kind: string;
  readonly required?: boolean;
  readonly of?: FieldNode;
  readonly fields?: readonly FieldNode[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const ABSENT = Symbol("absent");

const clean = (field: FieldNode, value: unknown): unknown => {
  if (field.kind === "list") {
    const of = field.of;
    if (!of || !Array.isArray(value)) return value;
    return value.map((item) => {
      const next = clean(of, item);
      return next === ABSENT ? item : next;
    });
  }
  if (field.kind !== "group" || !field.fields || !isRecord(value)) return value;

  const next = cleanFields(field.fields, value);
  return !field.required && Object.keys(next).length === 0 ? ABSENT : next;
};

const cleanFields = (
  fields: readonly FieldNode[],
  content: Record<string, unknown>,
): Record<string, unknown> => {
  // Copied, never rebuilt from the declared fields: a key no field declares
  // must still reach the strict schema, which refuses it.
  const next: Record<string, unknown> = { ...content };
  for (const field of fields) {
    if (!(field.name in next)) continue;
    const value = clean(field, next[field.name]);
    if (value === ABSENT) delete next[field.name];
    else next[field.name] = value;
  }
  return next;
};

/**
 * Leave out every optional group that arrived with nothing in it.
 *
 * An optional group nobody filled in is absent, the way an optional image with
 * no picture is. Sent as `{}` it is present, so the schema checks it and
 * refuses the save for the group's required fields: fields the editor never
 * opened, on a page they changed somewhere else. The editor's script leaves an
 * untouched group out, and this is the same answer for a caller that does not:
 * an older copy of that script, or a tool sending `{}`.
 *
 * A required group is kept empty, so the schema names what is missing in it. A
 * list keeps its items, empty or not: an item is a row the caller sent, and
 * dropping one would move every index after it.
 */
export const withoutEmptyOptionalGroups = <T>(
  fields: readonly FieldNode[],
  content: T,
): T => (isRecord(content) ? (cleanFields(fields, content) as T) : content);
