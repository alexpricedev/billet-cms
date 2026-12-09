import { MAX_UPLOAD_BYTES } from "@alexpricedev/billet-cms/contract";

/**
 * Multipart framing around the file: the boundary, each part's headers and the
 * form's other fields. It is small and fixed, so a generous constant leaves
 * every legitimate upload under the server-wide ceiling.
 */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/**
 * The JSON-RPC envelope around an MCP `upload_media` call's base64 data: the
 * method, the filename, the alt text and the focal point. Alt text is capped
 * far below this, so the constant is generous for the same reason as above.
 */
const JSON_RPC_OVERHEAD_BYTES = 64 * 1024;

/** The base64 length of `bytes` bytes: four characters per three bytes, padded. */
export const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4;

/**
 * The largest MCP request body: an `upload_media` call carrying a file at the
 * upload cap, base64-encoded. Passed to the MCP SDK, whose own default (4 MiB)
 * would refuse any image over about 3 MB.
 */
export const MAX_MCP_REQUEST_BODY_BYTES =
  base64Length(MAX_UPLOAD_BYTES) + JSON_RPC_OVERHEAD_BYTES;

/**
 * The largest request body the server will read, set as `Bun.serve`'s
 * `maxRequestBodySize`.
 *
 * Bun's default is 128 MB, so without this one request could buffer several
 * times the upload cap before `services/media` ever sees the file. The upload
 * cap (`MAX_UPLOAD_BYTES`) stays the limit the editor is told about; this is
 * the backstop a little above what carrying a file at that cap costs — a
 * multipart form from the web, or base64 in JSON from the MCP tool, which is a
 * third larger — so a legitimate upload is never refused here for its framing,
 * and an oversized body is rejected with a 413 rather than buffered.
 */
export const MAX_REQUEST_BODY_BYTES = Math.max(
  MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES,
  MAX_MCP_REQUEST_BODY_BYTES,
);
