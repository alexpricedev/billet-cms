/**
 * The MCP tools for the files library: PDFs a link can point at.
 *
 * Every write goes through `services/files`, the functions the Files screen
 * calls, so an agent's upload is sniffed for `%PDF-`, capped and refused with
 * the same words as an editor's. The bytes travel base64-encoded in the call,
 * as `upload_media`'s do, for the same reasons (see `tools/media.ts`).
 *
 * A link stores a file's id, never its URL, so `replace_file` is how a newer
 * version of a document goes live everywhere at once: same id, new bytes, new
 * URL, every link following within about a second. `delete_file` refuses while
 * anything links to the file, naming what does, unless `force` says the person
 * has seen that list and wants it gone anyway — the confirm the Files screen
 * shows.
 */
import {
  MAX_FILE_NAME_LENGTH,
  MAX_FILE_UPLOAD_BYTES,
} from "@alexpricedev/billet-cms/contract";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  createFile,
  deleteFile,
  type FileIssue,
  type FileRecord,
  type FileUsage,
  getFileById,
  getFileUsage,
  listFiles,
  renameFile,
  replaceFile,
} from "../../services/files";
import type { McpActor } from "../auth";
import { errorResult, guard, iso, okResult, paginate } from "../results";
import { decodeBase64 } from "./media";

const MB = 1024 * 1024;

const describeFile = (file: FileRecord) => ({
  fileId: file.id,
  name: file.name,
  filename: file.filename,
  url: file.url,
  byteSize: file.byteSize,
  updatedAt: iso(file.updatedAt),
});

const describeUsage = (usage: FileUsage[]) =>
  usage.map((entry) => ({
    kind: entry.kind,
    id: entry.id,
    label: entry.label,
    detail: entry.detail,
    published: entry.published,
    draft: entry.draft,
  }));

const noFile = (fileId: string) =>
  errorResult(`No file with id ${fileId}. Use list_files to see the files.`, {
    reason: "not-found",
  });

const notBase64 = () =>
  errorResult(
    "data isn't valid base64. Encode the file's bytes with the standard alphabet (A-Z, a-z, 0-9, + and /).",
    {
      reason: "invalid",
      issues: [{ path: "data", message: "Not valid base64." }],
    },
  );

const invalid = (issues: FileIssue[]) => {
  const paths = { file: "data", name: "name" } as const;
  return errorResult(issues.map((issue) => issue.message).join(" "), {
    reason: "invalid",
    issues: issues.map((issue) => ({
      path: paths[issue.field],
      message: issue.message,
    })),
  });
};

const fileIdSchema = z.uuid().describe("The file's id, from list_files.");

const dataSchema = z
  .string()
  .min(1)
  .describe(
    `The PDF's bytes, base64-encoded (standard alphabet). At most ${Math.round(MAX_FILE_UPLOAD_BYTES / MB)} MB before encoding.`,
  );

const filenameSchema = z
  .string()
  .min(1)
  .max(255)
  .describe(
    "The file's name, e.g. annual-report-2026.pdf. It becomes the end of the file's URL. The type is read from the bytes, not from this.",
  );

export const registerFileTools = (
  server: McpServer,
  actor: McpActor | null,
): void => {
  const actorId = actor?.id ?? null;

  server.registerTool(
    "upload_file",
    {
      title: "Upload a file",
      description: `Add a PDF to the files library and get its fileId, for a link value {type: "file", fileId}, a menu item's link, or a rich text link mark {type: "link", attrs: {fileId}}. Only PDFs are accepted, read from the bytes. Send them base64-encoded in data (at most ${Math.round(MAX_FILE_UPLOAD_BYTES / MB)} MB before encoding). Uploading byte-identical content again returns the existing fileId with unchanged: true and writes nothing. To publish a newer version of a document that is already linked, use replace_file instead, so every link follows.`,
      inputSchema: z.object({
        data: dataSchema,
        filename: filenameSchema,
        name: z
          .string()
          .max(MAX_FILE_NAME_LENGTH)
          .optional()
          .describe(
            "The display name editors see and a link reads as when it has no label. Defaults to the filename without .pdf.",
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ data, filename, name }) =>
      guard("upload_file", async () => {
        const bytes = decodeBase64(data);
        if (!bytes) return notBase64();
        const result = await createFile({ bytes, filename, name, actorId });
        if (!result.ok) return invalid(result.issues);
        return okResult({
          ok: true,
          ...describeFile(result.file),
          ...(result.reused ? { unchanged: true } : {}),
        });
      }),
  );

  server.registerTool(
    "list_files",
    {
      title: "List files",
      description:
        'List the files library (PDFs) by name. Link to one with {type: "file", fileId}; the site reads it as the file\'s current URL.',
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .describe("Filter by name or filename, case ignored."),
        limit: z.number().int().min(1).max(100).default(25),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ query, limit, offset }) =>
      guard("list_files", async () => {
        const result = paginate(
          await listFiles({ search: query }),
          limit,
          offset,
        );
        return okResult({
          files: result.items.map(describeFile),
          total: result.total,
        });
      }),
  );

  server.registerTool(
    "get_file",
    {
      title: "Get a file",
      description:
        "Read one file: its name, filename, URL and size, and every page, slot, record and menu whose published content or newest draft links to it.",
      inputSchema: z.object({ fileId: fileIdSchema }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ fileId }) =>
      guard("get_file", async () => {
        const file = await getFileById(fileId);
        if (!file) return noFile(fileId);
        return okResult({
          ...describeFile(file),
          usedBy: describeUsage(await getFileUsage(fileId)),
        });
      }),
  );

  server.registerTool(
    "replace_file",
    {
      title: "Replace a file",
      description:
        "Give a file new PDF bytes under the same fileId. Every link to it, published or draft, opens the new version within about a second, with nothing to publish; the file gets a new URL so no cache serves the old one. Its name is kept (use rename_file to change it). The same bytes it already holds answer unchanged: true.",
      inputSchema: z.object({
        fileId: fileIdSchema,
        data: dataSchema,
        filename: filenameSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ fileId, data, filename }) =>
      guard("replace_file", async () => {
        const bytes = decodeBase64(data);
        if (!bytes) return notBase64();
        const result = await replaceFile(fileId, { bytes, filename, actorId });
        if (!result.ok) {
          return result.reason === "not-found"
            ? noFile(fileId)
            : invalid(result.issues);
        }
        return okResult({
          ok: true,
          ...describeFile(result.file),
          ...(result.unchanged ? { unchanged: true } : {}),
        });
      }),
  );

  server.registerTool(
    "rename_file",
    {
      title: "Rename a file",
      description:
        "Change a file's display name: what editors see, and what a link with no label reads as. Its URL and every link stay as they are.",
      inputSchema: z.object({
        fileId: fileIdSchema,
        name: z.string().min(1).max(MAX_FILE_NAME_LENGTH),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ fileId, name }) =>
      guard("rename_file", async () => {
        const result = await renameFile(fileId, name, actorId);
        if (!result.ok) {
          return result.reason === "not-found"
            ? noFile(fileId)
            : invalid(result.issues);
        }
        return okResult({ ok: true, ...describeFile(result.file) });
      }),
  );

  server.registerTool(
    "delete_file",
    {
      title: "Delete a file",
      description:
        "Delete a file and its PDF. Refused while any page, slot, record or menu (published or newest draft) links to it: the refusal lists them as usedBy. Show that list to the person; only with their go-ahead call again with force: true. Links left behind stay in the content and stop linking on the site. Cannot be undone.",
      inputSchema: z.object({
        fileId: fileIdSchema,
        force: z
          .boolean()
          .optional()
          .describe(
            "Delete even though content links to the file. Only after the person has seen usedBy and agreed.",
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ fileId, force }) =>
      guard("delete_file", async () => {
        const result = await deleteFile(fileId, { force: force === true });
        if (!result.ok) {
          if (result.reason === "not-found") return noFile(fileId);
          return errorResult(
            `The file is linked from ${result.usage.length} place${result.usage.length === 1 ? "" : "s"}, so it wasn't deleted. Show the person usedBy; call again with force: true only if they still want it gone.`,
            { reason: "in-use", usedBy: describeUsage(result.usage) },
          );
        }
        return okResult({ ok: true, deleted: result.file.id });
      }),
  );
};
