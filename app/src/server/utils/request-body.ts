import {
  MAX_FILE_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  MAX_VIDEO_UPLOAD_BYTES,
} from "@alexpricedev/billet-cms/contract";

/**
 * The largest single upload either library takes: an image
 * (`MAX_UPLOAD_BYTES`) or a PDF (`MAX_FILE_UPLOAD_BYTES`). The body caps below
 * are sized from this, so neither upload is refused for its framing.
 */
const LARGEST_UPLOAD_BYTES = Math.max(MAX_UPLOAD_BYTES, MAX_FILE_UPLOAD_BYTES);

/**
 * Multipart framing around the file: the boundary, each part's headers and the
 * form's other fields. It is small and fixed, so a generous constant leaves
 * every legitimate upload under the server-wide ceiling.
 */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/**
 * The JSON-RPC envelope around an MCP `upload_media` or `upload_file` call's
 * base64 data: the method, the filename, the alt text and the focal point. Alt text is capped
 * far below this, so the constant is generous for the same reason as above.
 */
const JSON_RPC_OVERHEAD_BYTES = 64 * 1024;

/** The base64 length of `bytes` bytes: four characters per three bytes, padded. */
export const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4;

/**
 * The largest MCP request body: an `upload_media` or `upload_file` call
 * carrying a file at its cap, base64-encoded. Passed to the MCP SDK, whose own
 * default (4 MiB) would refuse any file over about 3 MB.
 */
export const MAX_MCP_REQUEST_BODY_BYTES =
  base64Length(LARGEST_UPLOAD_BYTES) + JSON_RPC_OVERHEAD_BYTES;

/**
 * The largest request body any route but the video upload will read, applied by
 * `limitBodies` (`./body-limit`).
 *
 * Without it one request could buffer several
 * times the upload cap before `services/media` or `services/files` ever sees
 * the file. The upload caps (`MAX_UPLOAD_BYTES`, `MAX_FILE_UPLOAD_BYTES`) stay
 * the limits the editor is told about; this is
 * the backstop a little above what carrying a file at that cap costs — a
 * multipart form from the web, or base64 in JSON from the MCP tool, which is a
 * third larger — so a legitimate upload is never refused here for its framing,
 * and an oversized body is rejected with a 413 rather than buffered.
 */
export const MAX_REQUEST_BODY_BYTES = Math.max(
  LARGEST_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES,
  MAX_MCP_REQUEST_BODY_BYTES,
);

/**
 * The largest request body the server accepts at all, set as `Bun.serve`'s
 * `maxRequestBodySize`: a video at its cap.
 *
 * Only the video upload routes are let near it. They check who is asking before
 * they read anything and write the body to the disk as it arrives, so it is never
 * held in memory. A little over the cap is let through so that a video just past
 * it is refused by the route, in words, rather than by a bare 413.
 */
export const MAX_SERVER_BODY_BYTES = Math.max(
  MAX_VIDEO_UPLOAD_BYTES + 1024 * 1024,
  MAX_REQUEST_BODY_BYTES,
);
