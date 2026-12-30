import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DAMAGED,
  NOT_MP4,
  readMp4,
  WRONG_AUDIO,
  WRONG_COLOUR,
  WRONG_FORMAT,
  writeFastStart,
} from "./mp4";

const fixture = (name: string): string =>
  join(import.meta.dir, "fixtures", name);

let directory = "";
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "mp4-test-"));
});
afterAll(() => rm(directory, { recursive: true, force: true }));

/** Write changed bytes to a file and read them as a video. */
const readBytes = async (bytes: Uint8Array) => {
  const path = join(directory, `${crypto.randomUUID()}.mp4`);
  await Bun.write(path, bytes);
  return readMp4(path);
};

const bytesOf = (name: string): Promise<Uint8Array> =>
  Bun.file(fixture(name)).bytes();

const indexOf = (bytes: Uint8Array, type: string): number =>
  Buffer.from(bytes).indexOf(type, 0, "latin1");

describe("readMp4", () => {
  test("reads the size and length of H.264 with AAC", async () => {
    const video = await readMp4(fixture("h264-aac.mp4"));
    expect(video.ok && video.info.width).toBe(64);
    expect(video.ok && video.info.height).toBe(48);
    expect(video.ok && video.info.durationSeconds).toBeCloseTo(1, 1);
    expect(video.ok && video.fastStart).toBe(false);
  });

  test("takes H.264 with no sound, and sees an index already at the front", async () => {
    const video = await readMp4(fixture("h264-silent.mp4"));
    expect(video.ok && video.fastStart).toBe(true);
  });

  test("swaps the sides of a video filmed upright", async () => {
    const bytes = await bytesOf("h264-silent.mp4");
    // Turn the picture: a, b, c, d of the matrix become 0, 1, -1, 0.
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const matrix = indexOf(bytes, "tkhd") + 4 + 40;
    view.setInt32(matrix, 0);
    view.setInt32(matrix + 4, 0x10000);
    view.setInt32(matrix + 12, -0x10000);
    view.setInt32(matrix + 16, 0);
    const video = await readBytes(bytes);
    expect(video.ok && [video.info.width, video.info.height]).toEqual([48, 64]);
  });

  test("refuses what some browsers can't play, saying what to do", async () => {
    for (const [name, message] of [
      ["hevc.mp4", WRONG_FORMAT],
      ["fragmented.mp4", WRONG_FORMAT],
      ["h264-10bit.mp4", WRONG_COLOUR],
      ["h264-mp3.mp4", WRONG_AUDIO],
      ["quicktime.mov", NOT_MP4],
    ]) {
      expect(await readMp4(fixture(name)), name).toEqual({
        ok: false,
        message,
      });
    }
  });

  test("refuses anything that isn't an MP4, whatever it is called", async () => {
    const text = new TextEncoder();
    for (const bytes of [
      new Uint8Array(),
      text.encode("ftyp"),
      text.encode("%PDF-1.7\nnot a video, however it is named\n"),
      text.encode("<html><script>alert(1)</script></html>"),
    ]) {
      expect(await readBytes(bytes)).toEqual({ ok: false, message: NOT_MP4 });
    }
  });

  test("calls a cut-off file damaged", async () => {
    const bytes = await bytesOf("h264-aac.mp4");
    for (const length of [40, 1000, bytes.length - 50]) {
      expect(await readBytes(bytes.subarray(0, length))).toEqual({
        ok: false,
        message: DAMAGED,
      });
    }
  });

  // Every byte of the index is attacker-controlled, so whatever one says, the
  // answer is a result and never an exception or a hang.
  test("never throws on a corrupted index", async () => {
    const original = await bytesOf("h264-silent.mp4");
    const start = indexOf(original, "moov") - 4;
    const end = indexOf(original, "mdat");
    for (let at = start; at < end; at += 3) {
      const bytes = original.slice();
      bytes[at] = 0xff;
      expect(typeof (await readBytes(bytes)).ok).toBe("boolean");
    }
  });
});

describe("writeFastStart", () => {
  test("moves the index to the front and corrects every position in it", async () => {
    const from = fixture("h264-aac.mp4");
    const video = await readMp4(from);
    if (!video.ok) throw new Error(video.message);
    const to = join(directory, "fast.mp4");
    await writeFastStart(from, to, video);

    const before = await Bun.file(from).bytes();
    const after = await Bun.file(to).bytes();
    expect(after.length).toBe(before.length);
    expect(indexOf(after, "moov")).toBeLessThan(indexOf(after, "mdat"));
    const moved = await readMp4(to);
    expect(moved).toMatchObject({
      ok: true,
      fastStart: true,
      info: video.info,
    });

    // Each table entry has to point at the same data as it did before.
    const positions = (bytes: Uint8Array): number[] => {
      const view = new DataView(bytes.buffer, bytes.byteOffset);
      const found: number[] = [];
      for (
        let at = indexOf(bytes, "stco");
        at !== -1;
        at = Buffer.from(bytes).indexOf("stco", at + 4, "latin1")
      ) {
        const count = view.getUint32(at + 8);
        for (let i = 0; i < count; i += 1) {
          found.push(view.getUint32(at + 12 + i * 4));
        }
      }
      return found;
    };
    const old = positions(before);
    const now = positions(after);
    expect(old.length).toBeGreaterThan(1);
    expect(now.length).toBe(old.length);
    for (const [i, position] of now.entries()) {
      expect(after.slice(position, position + 16)).toEqual(
        before.slice(old[i], old[i] + 16),
      );
    }
  });
});
