/**
 * The media half of the MCP tool suite: adding an image and editing its alt
 * text and focal point.
 *
 * `upload_media` goes through `createMedia`, the function the CMS's own upload
 * route calls, so an agent's upload is sniffed, capped, rotated, stripped and
 * rendered at `MEDIA_WIDTHS` exactly as an editor's is, and refused with the
 * same words.
 *
 * The bytes arrive base64-encoded inside the JSON-RPC call. That is the one
 * transport that needs no second route, no second credential and no fetch on
 * the CMS's side: an upload URL would need its own single-use token table and
 * an unauthenticated PUT route beside `/mcp`, and a URL the CMS fetches would
 * make the server an SSRF probe for whoever holds a grant. The cost is size —
 * a file at the 20 MB cap is about 27 MB as base64 — so the MCP SDK's body cap
 * and the server's are raised to fit exactly that (`utils/request-body.ts`).
 * The callers this is for are loader scripts; a model pasting megabytes of
 * base64 into a call is not.
 *
 * Re-runs are safe: the same bytes answer with the upload that already exists
 * and `unchanged: true`, keyed on `cms_media.content_sha256`. Nothing here
 * deletes; removing an image stays in the web UI.
 */
import { MAX_UPLOAD_BYTES } from "@alexpricedev/billet-cms/contract";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  createMedia,
  type MediaRecord,
  updateMedia,
} from "../../services/media";
import type { McpActor } from "../auth";
import { errorResult, guard, okResult, UUID_PATTERN } from "../results";

const focalSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
  })
  .describe(
    "The point to keep in frame when the image is cropped, as fractions of its width and height from the top left. The centre is {x: 0.5, y: 0.5}.",
  );

/** A data URL's prefix, which a script reading a file may well leave on. */
const DATA_URL_PREFIX = /^data:[^,]*;base64,/i;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Decode the call's base64, or `null` when it isn't base64.
 *
 * `Buffer.from(…, "base64")` skips characters it doesn't recognise rather than
 * failing, so a truncated or URL-safe string would decode to some other bytes
 * and reach the sniffer as a corrupt image. Checking first means the refusal
 * names the encoding, not the picture. Whitespace is allowed because a
 * line-wrapped encoder (`base64` on the command line) adds it.
 */
export const decodeBase64 = (value: string): Uint8Array | null => {
  const compact = value.replace(DATA_URL_PREFIX, "").replace(/\s+/g, "");
  if (compact.length % 4 !== 0 || !BASE64.test(compact)) return null;
  return new Uint8Array(Buffer.from(compact, "base64"));
};

/** The type a filename claims, used only to word a refusal. */
const declaredTypeOf = (filename: string): string | null => {
  const extension = filename.toLowerCase().split(".").pop();
  if (extension === "svg") return "image/svg+xml";
  if (extension === "gif") return "image/gif";
  return null;
};

const describeMedia = (media: MediaRecord) => {
  const widest = [...media.variants].sort((a, b) => b.width - a.width)[0];
  return {
    mediaId: media.id,
    alt: media.alt,
    width: media.width,
    height: media.height,
    contentType: media.contentType,
    byteSize: media.byteSize,
    focal: { x: media.focalX, y: media.focalY },
    url: widest?.webpUrl ?? null,
  };
};

export const registerMediaTools = (
  server: McpServer,
  actor: McpActor | null,
): void => {
  const actorId = actor?.id ?? null;

  server.registerTool(
    "upload_media",
    {
      title: "Upload an image",
      description: `Add a JPEG, PNG or WebP image to the library and get its mediaId, for an image field's {mediaId, alt?}. Send the file's bytes base64-encoded in data (at most ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB before encoding). SVG, GIF and animated images are refused. Uploading byte-identical content again returns the existing mediaId with unchanged: true and writes nothing — its stored alt text and focal point are kept, so use update_media to change them. Meant for scripts loading files; nothing on the site changes until content that uses the image is published.`,
      inputSchema: z.object({
        data: z
          .string()
          .min(1)
          .describe("The file's bytes, base64-encoded (standard alphabet)."),
        filename: z
          .string()
          .min(1)
          .max(255)
          .describe(
            "The file's name, for the audit log and error messages. The type is read from the bytes, not from this.",
          ),
        alt: z
          .string()
          .min(1)
          .describe(
            "Alt text describing the image. Required; a field can override it per use.",
          ),
        focal: focalSchema.optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ data, filename, alt, focal }) =>
      guard("upload_media", async () => {
        const bytes = decodeBase64(data);
        if (!bytes) {
          return errorResult(
            "data isn't valid base64. Encode the file's bytes with the standard alphabet (A-Z, a-z, 0-9, + and /).",
            {
              reason: "invalid",
              issues: [{ path: "data", message: "Not valid base64." }],
            },
          );
        }

        const result = await createMedia({
          bytes,
          declaredType: declaredTypeOf(filename),
          alt,
          focal,
          actorId,
          reuseIdentical: true,
        });
        if (!result.ok) {
          const fields = { file: "data", alt: "alt" } as const;
          return errorResult(
            result.issues.map((issue) => issue.message).join(" "),
            {
              reason: "invalid",
              issues: result.issues.map((issue) => ({
                path: fields[issue.field],
                message: issue.message,
              })),
            },
          );
        }

        return okResult({
          ok: true,
          ...describeMedia(result.media),
          ...(result.reused ? { unchanged: true } : {}),
        });
      }),
  );

  server.registerTool(
    "update_media",
    {
      title: "Update an image",
      description:
        "Change an uploaded image's alt text, its focal point, or both. Takes effect on the site within about a second wherever the image is shown, without a publish.",
      inputSchema: z.object({
        mediaId: z.string().describe("The image's id, from list_media."),
        alt: z.string().min(1).optional(),
        focal: focalSchema.optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ mediaId, alt, focal }) =>
      guard("update_media", async () => {
        if (alt === undefined && focal === undefined) {
          return errorResult("Pass alt, focal or both.", {
            reason: "invalid",
          });
        }
        if (!UUID_PATTERN.test(mediaId)) {
          return errorResult(`No image with id ${mediaId}.`, {
            reason: "not-found",
          });
        }

        const result = await updateMedia(mediaId, { alt, focal });
        if (!result.ok) {
          if (result.reason === "not-found") {
            return errorResult(`No image with id ${mediaId}.`, {
              reason: "not-found",
            });
          }
          return errorResult(result.message, {
            reason: "invalid",
            issues: [{ path: "alt", message: result.message }],
          });
        }
        return okResult({ ok: true, ...describeMedia(result.media) });
      }),
  );
};
