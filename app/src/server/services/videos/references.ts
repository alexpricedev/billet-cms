/**
 * The uploaded videos a piece of content names, and whether they still exist.
 *
 * A stored `video()` value for an upload is a `cms_videos` id, so a save checks
 * it as well as its shape: an id that names nothing would publish a section with
 * a hole in it. Publishing checks again, because a video can be deleted while a
 * draft waits.
 *
 * This walks the published field metadata, as the image and ref checks do. It
 * imports nothing from `services/content`, which calls it.
 */
import type { FieldMetadata } from "@alexpricedev/billet-cms/contract";
import type { SQL } from "bun";
import { inList } from "../../utils/sql";
import { filterUuids } from "../../utils/uuid";
import { db } from "../database";

/** A set of fields and their content, with the prefix its paths carry. */
export interface VideoSource {
  prefix?: string;
  fields: readonly FieldMetadata[];
  content: Record<string, unknown>;
}

interface VideoUse {
  path: string;
  id: string;
}

export const MISSING_VIDEO_MESSAGE =
  "This uploaded video isn't in the library any more. Choose another, or remove it.";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const collect = (
  field: FieldMetadata,
  value: unknown,
  path: string,
  uses: VideoUse[],
): void => {
  if (field.kind === "video") {
    const video = asRecord(value);
    if (video?.provider === "upload" && typeof video.id === "string") {
      uses.push({ path, id: video.id });
    }
    return;
  }
  if (field.kind === "list" && field.of && Array.isArray(value)) {
    const { of } = field;
    value.forEach((item, index) => {
      collect(of, item, `${path}.${index}`, uses);
    });
    return;
  }
  const group = field.kind === "group" ? asRecord(value) : null;
  if (!group) return;
  for (const child of field.fields ?? []) {
    collect(child, group[child.name], `${path}.${child.name}`, uses);
  }
};

/** Every uploaded video `sources` name, with the path of the field naming it. */
export const collectUploadedVideos = (
  sources: readonly VideoSource[],
): VideoUse[] => {
  const uses: VideoUse[] = [];
  for (const { prefix = "", fields, content } of sources) {
    for (const field of fields) {
      collect(field, content[field.name], `${prefix}${field.name}`, uses);
    }
  }
  return uses;
};

/**
 * An issue for each uploaded video that isn't in the library, on the field that
 * names it. Content with no uploads costs no query.
 *
 * Inside a transaction the rows stay locked until it ends, so a delete waits for
 * the save or publish, then counts its use (as `lockReferencedMedia` does for
 * images).
 */
export const missingVideoIssues = async (
  sources: readonly VideoSource[],
  sql: SQL = db,
): Promise<{ path: string; message: string }[]> => {
  const uses = collectUploadedVideos(sources);
  const ids = [...new Set(filterUuids(uses.map(({ id }) => id)))];
  const rows =
    ids.length === 0
      ? []
      : ((await sql`
          SELECT id FROM cms_videos WHERE id IN ${inList(ids)}
          ORDER BY id FOR SHARE
        `) as {
          id: string;
        }[]);
  const known = new Set(rows.map(({ id }) => id));
  return uses
    .filter(({ id }) => !known.has(id.toLowerCase()))
    .map(({ path }) => ({
      path: `${path}.id`,
      message: MISSING_VIDEO_MESSAGE,
    }));
};
