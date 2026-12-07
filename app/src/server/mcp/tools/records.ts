/**
 * The MCP tools for collections and their records.
 *
 * A collection is declared in the site's code (`collection("faqs", …)`) and
 * its records are edited here: listed, read, saved as drafts and published,
 * each through the same write layer the CMS's record form uses
 * (`saveRecordDraft`, `publishRecord`), so an agent's save meets the same
 * schema, ref check, image guidance and stale-revision check as an editor's.
 *
 * They are what a migration script drives: `save_record` with no id creates a
 * record, and `publish_record` puts it live. Collections themselves are
 * read-only, like block and page types.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  type CollectionRecord,
  getCollectionByName,
  getLatestRevision,
  getRecordById,
  getRevisionById,
  listCollectionRecords,
  listCollections,
  normaliseBlockContent,
  publishRecord,
  type RecordSummary,
  saveRecordDraft,
} from "../../services/content";
import type { McpActor } from "../auth";
import {
  errorResult,
  guard,
  iso,
  issuesResult,
  okResult,
  paginate,
} from "../results";

/** The largest serialised content one record write may carry, as for slots. */
const MAX_CONTENT_BYTES = 1024 * 1024;
const TOO_LARGE_MESSAGE =
  "This content is larger than 1 MB. Shorten it and try again.";

const describeCollection = (collection: CollectionRecord) => ({
  name: collection.name,
  label: collection.label,
  help: collection.help,
  titleField: collection.titleField,
  order: collection.order.field
    ? {
        field: collection.order.field,
        direction: collection.order.direction,
      }
    : "manual",
  previewPath: collection.previewPath,
  removed: collection.removedAt !== null,
});

const summarizeRecord = (record: RecordSummary) => ({
  id: record.id,
  collection: record.collection,
  title: record.title,
  state: record.state,
  position: record.position,
  publishedRevisionId: record.publishedRevisionId,
  latestRevisionId: record.latestRevisionId,
  updatedAt: iso(record.updatedAt),
});

const noCollection = (name: string) =>
  errorResult(
    `No collection named "${name}". Use list_collections to see the site's collections.`,
    { reason: "not-found" },
  );

const noRecord = (id: string) =>
  errorResult(`No record with id "${id}".`, { reason: "not-found" });

export const registerRecordTools = (
  server: McpServer,
  actor: McpActor | null,
): void => {
  const actorId = actor?.id ?? null;

  server.registerTool(
    "list_collections",
    {
      title: "List collections",
      description:
        "List the site's collections (for example faqs, people, events), each with its field tree and how many records it holds. Collections come from the site's code and can't be changed here.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      const collections = await listCollections();
      const counted = await Promise.all(
        collections.map(async (collection) => ({
          ...describeCollection(collection),
          fields: collection.fields,
          records: (await listCollectionRecords(collection)).length,
        })),
      );
      return okResult({ collections: counted });
    },
  );

  server.registerTool(
    "list_records",
    {
      title: "List records",
      description:
        "List one collection's records in the order the site reads them, with each record's id, title and state (draft, published or changed). Search matches titles.",
      inputSchema: z.object({
        collection: z.string().min(1).describe("Collection name, e.g. faqs."),
        search: z.string().optional().describe("Match titles containing this."),
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ collection: name, search, limit, offset }) => {
      const collection = await getCollectionByName(name);
      if (!collection) return noCollection(name);
      const records = await listCollectionRecords(collection, {
        search: search ?? "",
      });
      const page = paginate(records, limit, offset);
      return okResult({
        collection: describeCollection(collection),
        records: page.items.map(summarizeRecord),
        total: page.total,
      });
    },
  );

  server.registerTool(
    "get_record",
    {
      title: "Get record",
      description:
        "Read one record: its collection's field tree, its current draft, the revision the draft is based on, and the published content. Use the returned baseRevisionId when saving.",
      inputSchema: z.object({
        id: z.string().uuid().describe("Record id."),
        includeSchema: z
          .boolean()
          .default(false)
          .describe("Include the collection's published JSON Schema."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ id, includeSchema }) => {
      const record = await getRecordById(id);
      if (!record) return noRecord(id);
      const collection = await getCollectionByName(record.collection);
      if (!collection) return noCollection(record.collection);

      const latest = await getLatestRevision("record", record.id);
      const published =
        record.publishedRevisionId && record.publishedRevisionId !== latest?.id
          ? await getRevisionById(record.publishedRevisionId)
          : record.publishedRevisionId
            ? latest
            : null;

      return okResult({
        record: {
          ...summarizeRecord(record),
          baseRevisionId: latest?.id ?? null,
          lastSavedAt: iso(latest?.createdAt),
        },
        collection: describeCollection(collection),
        fields: collection.fields,
        draft: latest?.content ?? null,
        published: published?.content ?? null,
        ...(includeSchema ? { jsonSchema: collection.jsonSchema } : {}),
      });
    },
  );

  server.registerTool(
    "save_record",
    {
      title: "Save record draft",
      description:
        "Save a draft revision of one record, or create a record when id is omitted. This does NOT publish: the site only reads published records, so call publish_record when the person asked for it. For an existing record pass the baseRevisionId get_record returned; a stale one is refused rather than overwriting someone else's work.",
      inputSchema: z.object({
        collection: z.string().min(1).describe("Collection name, e.g. faqs."),
        id: z
          .string()
          .uuid()
          .optional()
          .describe("The record to save into. Omit to create a new record."),
        baseRevisionId: z
          .string()
          .uuid()
          .nullable()
          .default(null)
          .describe(
            "The revision get_record returned. Omit or null for a new record.",
          ),
        content: z
          .record(z.string(), z.unknown())
          .describe("The record's field values, keyed by field name."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ collection: name, id, baseRevisionId, content }) =>
      guard("save_record", async () => {
        if (
          Buffer.byteLength(JSON.stringify(content), "utf8") > MAX_CONTENT_BYTES
        ) {
          return issuesResult(TOO_LARGE_MESSAGE, "invalid", {
            issues: [{ path: "(content)", message: TOO_LARGE_MESSAGE }],
          });
        }
        const collection = await getCollectionByName(name);
        if (!collection) return noCollection(name);
        if (collection.removedAt) {
          return errorResult(
            `The site no longer declares "${name}", so its records can't be edited.`,
            { reason: "removed" },
          );
        }

        if (id) {
          const record = await getRecordById(id);
          if (!record || record.collection !== collection.name) {
            return noRecord(id);
          }
          // A retried request after a dropped response should not append a
          // second identical revision or report a conflict with itself.
          const normalised = normaliseBlockContent(collection, content).content;
          const latest = await getLatestRevision("record", id);
          if (
            latest &&
            baseRevisionId === latest.id &&
            Bun.deepEquals(latest.content, normalised)
          ) {
            return okResult({
              ok: true,
              id,
              revisionId: latest.id,
              unchanged: true,
              message:
                "The content is identical to the newest revision; nothing was written.",
            });
          }
        }

        const result = await saveRecordDraft({
          collection,
          recordId: id ?? null,
          content,
          baseRevisionId: id ? baseRevisionId : null,
          actorId,
        });

        if (result.ok) {
          return okResult({
            ok: true,
            id: result.recordId,
            created: !id,
            revisionId: result.revision.id,
            unchanged: false,
            createdAt: iso(result.revision.createdAt),
            ...(result.warnings.length > 0
              ? { warnings: result.warnings }
              : {}),
          });
        }
        if (result.reason === "invalid") {
          return issuesResult(
            `The record was not saved: ${result.issues.length} field issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }
        return issuesResult(
          "A newer draft exists. Call get_record again, reapply your change, and save with the new baseRevisionId.",
          "conflict",
          { newer: result.newer },
        );
      }),
  );

  server.registerTool(
    "publish_record",
    {
      title: "Publish record",
      description:
        "Make a record's revision live: every page that shows the record picks it up within about a second. Publish only when the person asked for it. With no revisionId it publishes the newest draft; an explicit revisionId publishes exactly that revision.",
      inputSchema: z.object({
        id: z.string().uuid().describe("Record id."),
        revisionId: z
          .string()
          .uuid()
          .optional()
          .describe("Publish this revision. Omit to publish the newest draft."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id, revisionId }) =>
      guard("publish_record", async () => {
        const record = await getRecordById(id);
        if (!record) return noRecord(id);
        const collection = await getCollectionByName(record.collection);
        if (!collection) return noCollection(record.collection);
        if (collection.removedAt) {
          return errorResult(
            `The site no longer declares "${collection.name}", so its records can't be published.`,
            { reason: "removed" },
          );
        }

        const result = await publishRecord({
          collection,
          recordId: id,
          revisionId,
        });
        if (result.ok) {
          return okResult({
            ok: true,
            revisionId: result.revisionId,
            contentVersion: result.contentVersion,
            changed: result.changed,
            ...(result.warnings.length > 0
              ? { warnings: result.warnings }
              : {}),
          });
        }
        if (result.reason === "no-draft") {
          return issuesResult("There is no draft to publish.", "no-draft");
        }
        if (result.reason === "invalid") {
          return issuesResult(
            `The record was not published: ${result.issues.length} field issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }
        return issuesResult(
          "A newer draft arrived while this one was being published, so nothing went live. Call get_record, review the newer draft, and publish it.",
          "stale",
          { latestRevisionId: result.latestRevisionId },
        );
      }),
  );
};
