/**
 * Taking a video off the wire and onto the disk.
 *
 * A video can be 100 MB, so it is never held in memory: each chunk is hashed and
 * written to a temporary file as it arrives, and the sender waits while the disk
 * catches up. The rest of the service works from that file.
 *
 * The file is always removed: `receiveVideo` hands it to a callback and cleans up
 * when that finishes, however it finishes, so no caller can forget.
 */
import { createHash } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_VIDEO_UPLOAD_BYTES } from "@alexpricedev/billet-cms/contract";

/** A video on the disk, waiting to be checked. */
export interface ReceivedVideo {
  path: string;
  size: number;
  /** SHA-256 of the bytes as they were sent, hex. */
  sha256: string;
  /** Another path in the same temporary directory, for a rewritten copy. */
  scratchPath: string;
}

/**
 * How many videos may be on the disk at once. Each takes up to twice the cap
 * while its index is moved, and a container's disk is small.
 */
const MAX_AT_ONCE = 3;

let receiving = 0;

export type ReceiveRefusal = "empty" | "too-large" | "busy" | "interrupted";

export const RECEIVE_MESSAGES: Record<ReceiveRefusal, string> = {
  empty: "Choose a video to upload.",
  "too-large": `That video is larger than ${MAX_VIDEO_UPLOAD_BYTES / (1024 * 1024)} MB. Export a smaller version and try again.`,
  busy: "Too many videos are uploading right now. Wait a moment and try again.",
  interrupted: "The upload was interrupted. Try again.",
};

export type ReceiveResult<T> =
  { ok: true; value: T } | { ok: false; reason: ReceiveRefusal };

/** Write the stream to `path`, or say why it was refused. */
const saveStream = async (
  body: ReadableStream<Uint8Array>,
  path: string,
  limit: number,
): Promise<{ size: number; sha256: string } | ReceiveRefusal> => {
  const hash = createHash("sha256");
  const file = await open(path, "w");
  let size = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch {
        // The browser went away part-way through.
        return "interrupted";
      }
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        return "too-large";
      }
      hash.update(chunk.value);
      await file.writeFile(chunk.value);
    }
  } finally {
    await file.close();
  }
  return size === 0 ? "empty" : { size, sha256: hash.digest("hex") };
};

/**
 * Receive a request's body as a video and pass it to `use`.
 *
 * `limit` is the largest body taken; it is enforced on the bytes that arrive,
 * because `Content-Length` is only what the sender says.
 */
export const receiveVideo = async <T>(
  body: ReadableStream<Uint8Array> | null,
  use: (video: ReceivedVideo) => Promise<T>,
  limit = MAX_VIDEO_UPLOAD_BYTES,
): Promise<ReceiveResult<T>> => {
  if (!body) return { ok: false, reason: "empty" };
  if (receiving >= MAX_AT_ONCE) return { ok: false, reason: "busy" };
  receiving += 1;
  let directory: string | null = null;
  try {
    directory = await mkdtemp(join(tmpdir(), "cms-video-"));
    const path = join(directory, "upload.mp4");
    const saved = await saveStream(body, path, limit);
    if (typeof saved === "string") return { ok: false, reason: saved };
    const scratchPath = join(directory, "fast-start.mp4");
    return { ok: true, value: await use({ path, scratchPath, ...saved }) };
  } finally {
    receiving -= 1;
    if (directory) await rm(directory, { recursive: true, force: true });
  }
};
