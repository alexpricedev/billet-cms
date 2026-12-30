/**
 * Reading an uploaded MP4: is it one every browser can play, how big is it, how
 * long does it run, and is its index at the front.
 *
 * An MP4 is a list of boxes, each a size, a four-letter type and a body. `ftyp`
 * comes first and says what the file is; `moov` is the index (tracks, codecs,
 * size, length, where each piece of data sits); `mdat` is the pictures and
 * sound. Only `ftyp` and `moov` are ever read into memory, so checking a 100 MB
 * video costs what its index does.
 *
 * Nothing here trusts the file. Every size is checked against what holds it, and
 * a box that lies about its size is a damaged file, never an exception.
 *
 * What is accepted is what Chrome, Firefox and Safari all play: H.264 in 8-bit
 * 4:2:0, with AAC audio or none. HEVC is the common refusal, because iPhones
 * record it. Nothing is converted.
 */
import { type FileHandle, open } from "node:fs/promises";

/** What the library keeps about a video, read from the file. */
export interface Mp4Info {
  /** As it is shown, so a phone video filmed upright is taller than wide. */
  width: number;
  height: number;
  durationSeconds: number;
}

/** One top-level box: where it starts in the file, and how long it is. */
interface Box {
  type: string;
  start: number;
  size: number;
}

export type Mp4Result =
  | {
      ok: true;
      info: Mp4Info;
      /** The index already sits before the data, so playback starts at once. */
      fastStart: boolean;
      boxes: Box[];
      moov: Uint8Array;
    }
  | { ok: false; message: string };

export const NOT_MP4 =
  "That file isn't an MP4. Export the video as an H.264 MP4 and try again.";
export const WRONG_FORMAT =
  "This video's format won't play in every browser. Export it as an H.264 MP4 and try again.";
export const WRONG_AUDIO =
  "This video's sound won't play in every browser. Export it as an H.264 MP4 with AAC audio and try again.";
export const WRONG_COLOUR =
  "This video's colour format won't play in every browser. Export it as an H.264 MP4 in 8-bit 4:2:0 and try again.";
export const DAMAGED =
  "That video looks damaged or incomplete. Export it again and try again.";

/**
 * The largest index the CMS will read. A minute of video needs a few hundred
 * KB and an hour about 2 MB, so past this the size is a mistake or an attack.
 */
const MAX_MOOV_BYTES = 16 * 1024 * 1024;

/** More top-level boxes than any whole video has: a fragmented or hostile file. */
const MAX_TOP_LEVEL_BOXES = 1000;

const COPY_CHUNK_BYTES = 1024 * 1024;

/** H.264 profiles every browser decodes: baseline, main, extended and high. */
const PLAYABLE_PROFILES = new Set([66, 77, 88, 100]);

/** AAC, as an MP4's audio description names it (MPEG-4, then MPEG-2). */
const AAC_OBJECT_TYPES = new Set([0x40, 0x66, 0x67, 0x68]);

/** Thrown by the reader for a file that contradicts itself. */
class DamagedFile extends Error {}

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const typeAt = (bytes: Uint8Array, offset: number): string =>
  String.fromCharCode(...bytes.subarray(offset, offset + 4));

const readAt = async (
  file: FileHandle,
  start: number,
  length: number,
): Promise<Uint8Array> => {
  const bytes = new Uint8Array(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await file.read(
      bytes,
      filled,
      length - filled,
      start + filled,
    );
    if (bytesRead === 0) throw new DamagedFile();
    filled += bytesRead;
  }
  return bytes;
};

/** The size in a box header at `offset`, and how long the header itself is. */
const boxSize = (
  view: DataView,
  offset: number,
  available: number,
): { size: number; header: number } => {
  const size = view.getUint32(offset);
  // 0 means "to the end of the file"; 1 means a 64-bit size follows the type.
  if (size === 0) return { size: available, header: 8 };
  if (size !== 1) return { size, header: 8 };
  if (available < 16) throw new DamagedFile();
  return { size: Number(view.getBigUint64(offset + 8)), header: 16 };
};

/** The file's top-level boxes, in order. */
const topLevelBoxes = async (
  file: FileHandle,
  fileSize: number,
): Promise<Box[]> => {
  const boxes: Box[] = [];
  let start = 0;
  while (start < fileSize) {
    const available = fileSize - start;
    // Some exporters leave a few stray bytes at the end; players ignore them.
    if (available < 8) break;
    if (boxes.length >= MAX_TOP_LEVEL_BOXES) throw new DamagedFile();
    const head = await readAt(file, start, Math.min(16, available));
    const { size, header } = boxSize(viewOf(head), 0, available);
    if (size < header || size > available) throw new DamagedFile();
    boxes.push({ type: typeAt(head, 4), start, size });
    start += size;
  }
  return boxes;
};

/** The boxes inside `bytes`, as their type and the range of their body. */
const childBoxes = (
  bytes: Uint8Array,
  from = 0,
): { type: string; body: Uint8Array; offset: number }[] => {
  const view = viewOf(bytes);
  const children: { type: string; body: Uint8Array; offset: number }[] = [];
  let start = from;
  while (bytes.length - start >= 8) {
    const available = bytes.length - start;
    const { size, header } = boxSize(view, start, available);
    if (size < header || size > available) throw new DamagedFile();
    children.push({
      type: typeAt(bytes, start + 4),
      body: bytes.subarray(start + header, start + size),
      offset: start + header,
    });
    start += size;
  }
  return children;
};

/** The body at the end of a path of box types, or `null` when one is missing. */
const boxAt = (bytes: Uint8Array, path: string[]): Uint8Array | null => {
  let body: Uint8Array | null = bytes;
  for (const type of path) {
    body = childBoxes(body).find((child) => child.type === type)?.body ?? null;
    if (!body) return null;
  }
  return body;
};

const need = (bytes: Uint8Array | null, length: number): Uint8Array => {
  if (!bytes || bytes.length < length) throw new DamagedFile();
  return bytes;
};

/** The whole video's length, from `mvhd`. */
const readDuration = (moov: Uint8Array): number => {
  const mvhd = need(boxAt(moov, ["mvhd"]), 20);
  const view = viewOf(mvhd);
  let scale: number;
  let duration: number;
  if (mvhd[0] === 1) {
    need(mvhd, 32);
    scale = view.getUint32(20);
    duration = Number(view.getBigUint64(24));
  } else {
    scale = view.getUint32(12);
    duration = view.getUint32(16);
    // All ones is how a file says it doesn't know.
    if (duration === 0xffffffff) duration = 0;
  }
  const seconds = scale > 0 ? duration / scale : 0;
  // A day is past anything 100 MB holds; a longer claim is a broken header.
  if (!(seconds > 0) || seconds > 86_400) throw new DamagedFile();
  return seconds;
};

/**
 * The size a track is shown at, from `tkhd`: its width and height, swapped when
 * the matrix turns the picture on its side, as a phone held upright records it.
 */
const readSize = (trak: Uint8Array): { width: number; height: number } => {
  const tkhd = need(boxAt(trak, ["tkhd"]), 84);
  const matrix = tkhd[0] === 1 ? 52 : 40;
  need(tkhd, matrix + 44);
  const view = viewOf(tkhd);
  const fixed = (offset: number) => Math.round(view.getUint32(offset) / 65536);
  const width = fixed(matrix + 36);
  const height = fixed(matrix + 40);
  if (width === 0 || height === 0) throw new DamagedFile();
  const sideways =
    view.getInt32(matrix) === 0 && view.getInt32(matrix + 16) === 0;
  return sideways ? { width: height, height: width } : { width, height };
};

/** The refusal for a video track, or `null` when every browser plays it. */
const checkPicture = (type: string, entry: Uint8Array): string | null => {
  if (type !== "avc1") return WRONG_FORMAT;
  // A video sample entry's own fields are 78 bytes; its boxes follow.
  const avcC = childBoxes(need(entry, 78), 78).find(
    (child) => child.type === "avcC",
  );
  const profile = need(avcC?.body ?? null, 4)[1];
  return PLAYABLE_PROFILES.has(profile) ? null : WRONG_COLOUR;
};

/**
 * The audio type an `esds` box names, or `null`. The box is nested tagged
 * records: an ES descriptor (3) holding a decoder description (4), whose first
 * byte is the type.
 */
const audioObjectType = (esds: Uint8Array): number | null => {
  let at = 4;
  const record = (tag: number): boolean => {
    if (esds[at] !== tag) return false;
    at += 1;
    // A length of up to four bytes, seven bits each; its value isn't needed.
    for (let i = 0; i < 4; i += 1) {
      const more = (esds[at] ?? 0) & 0x80;
      at += 1;
      if (!more) return true;
    }
    return true;
  };
  if (!record(3)) return null;
  const flags = esds[at + 2] ?? 0;
  at += 3;
  if (flags & 0x80) at += 2;
  if (flags & 0x40) at += 1 + (esds[at] ?? 0);
  if (flags & 0x20) at += 2;
  if (!record(4)) return null;
  return esds[at] ?? null;
};

/** The refusal for an audio track, or `null` when it is AAC. */
const checkSound = (type: string, entry: Uint8Array): string | null => {
  if (type !== "mp4a") return WRONG_AUDIO;
  need(entry, 28);
  // QuickTime's later versions of this record carry more fields before its boxes.
  const version = viewOf(entry).getUint16(8);
  const from = 28 + (version === 1 ? 16 : version === 2 ? 36 : 0);
  const boxes = childBoxes(entry, Math.min(from, entry.length));
  const wave = boxes.find((child) => child.type === "wave");
  const esds = [...boxes, ...(wave ? childBoxes(wave.body) : [])].find(
    (child) => child.type === "esds",
  );
  const objectType = esds ? audioObjectType(esds.body) : null;
  return objectType !== null && AAC_OBJECT_TYPES.has(objectType)
    ? null
    : WRONG_AUDIO;
};

/** The formats a track's data is in: `stsd`'s entries. */
const sampleEntries = (trak: Uint8Array) =>
  childBoxes(need(boxAt(trak, ["mdia", "minf", "stbl", "stsd"]), 8), 8);

const checkTracks = (
  moov: Uint8Array,
):
  | { ok: true; size: { width: number; height: number } }
  | { ok: false; message: string } => {
  let size: { width: number; height: number } | null = null;
  for (const { type, body: trak } of childBoxes(moov)) {
    if (type !== "trak") continue;
    const handler = typeAt(need(boxAt(trak, ["mdia", "hdlr"]), 12), 8);
    const check =
      handler === "vide"
        ? checkPicture
        : handler === "soun"
          ? checkSound
          : null;
    // Timecodes and other data tracks are never played, so they don't matter.
    if (!check) continue;
    const entries = sampleEntries(trak);
    if (entries.length === 0) throw new DamagedFile();
    for (const entry of entries) {
      const message = check(entry.type, entry.body);
      if (message) return { ok: false, message };
    }
    if (handler === "vide") size ??= readSize(trak);
  }
  return size ? { ok: true, size } : { ok: false, message: WRONG_FORMAT };
};

/** Read and check the MP4 at `path`. */
export const readMp4 = async (path: string): Promise<Mp4Result> => {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    // The first box says whether this is an MP4 at all, before anything else in
    // the file is believed.
    if (size < 16) return { ok: false, message: NOT_MP4 };
    const head = await readAt(file, 0, 12);
    if (typeAt(head, 4) !== "ftyp") return { ok: false, message: NOT_MP4 };
    // A QuickTime movie starts the same way. Its name for itself is "qt  ".
    if (typeAt(head, 8) === "qt  ") return { ok: false, message: NOT_MP4 };

    const boxes = await topLevelBoxes(file, size);
    const index = boxes.filter((box) => box.type === "moov");
    const data = boxes.findIndex((box) => box.type === "mdat");
    if (index.length !== 1 || data === -1) throw new DamagedFile();
    if (index[0].size > MAX_MOOV_BYTES) throw new DamagedFile();

    const moov = await readAt(file, index[0].start, index[0].size);
    const { header } = boxSize(viewOf(moov), 0, moov.length);
    const body = moov.subarray(header);
    // Split into pieces for live streaming: Safari won't play one as a file.
    if (boxAt(body, ["mvex"])) return { ok: false, message: WRONG_FORMAT };

    const tracks = checkTracks(body);
    if (!tracks.ok) return tracks;
    return {
      ok: true,
      info: { ...tracks.size, durationSeconds: readDuration(body) },
      fastStart: boxes.indexOf(index[0]) < data,
      boxes,
      moov,
    };
  } catch (error) {
    // `RangeError` is a DataView read past the end of a box.
    if (error instanceof DamagedFile || error instanceof RangeError) {
      return { ok: false, message: DAMAGED };
    }
    throw error;
  } finally {
    await file.close();
  }
};

/** Every `stco`/`co64` table in the index: where each piece of data starts. */
const eachOffsetTable = (
  bytes: Uint8Array,
  visit: (table: Uint8Array, wide: boolean) => void,
): void => {
  for (const { type, body } of childBoxes(bytes)) {
    if (type === "stco" || type === "co64") visit(body, type === "co64");
    else if (["trak", "mdia", "minf", "stbl"].includes(type)) {
      eachOffsetTable(body, visit);
    }
  }
};

/**
 * Write a copy of the MP4 at `from` to `to` with its index before its data, so
 * a browser can start playing before the whole file has arrived.
 *
 * The index moves to just after `ftyp`, and everything it jumped over moves
 * back by its size, so every position it records is corrected to match. The
 * data itself is copied in chunks and never held in memory.
 */
export const writeFastStart = async (
  from: string,
  to: string,
  video: Extract<Mp4Result, { ok: true }>,
): Promise<void> => {
  const moovBox = video.boxes.find((box) => box.type === "moov");
  if (!moovBox) throw new Error("writeFastStart: the video has no index");
  const moov = video.moov.slice();
  // A size of 0 means "to the end of the file", which it no longer reaches.
  if (viewOf(moov).getUint32(0) === 0) viewOf(moov).setUint32(0, moov.length);
  const { header } = boxSize(viewOf(moov), 0, moov.length);

  eachOffsetTable(moov.subarray(header), (table, wide) => {
    const view = viewOf(table);
    const count = view.getUint32(4);
    for (let i = 0; i < count; i += 1) {
      const at = 8 + i * (wide ? 8 : 4);
      const position = wide
        ? Number(view.getBigUint64(at))
        : view.getUint32(at);
      // Data after the index stays where it was: what moved past it in one
      // direction moved back in the other.
      if (position > moovBox.start) continue;
      const moved = position + moov.length;
      if (wide) view.setBigUint64(at, BigInt(moved));
      else view.setUint32(at, moved);
    }
  });

  const [ftyp, ...rest] = video.boxes;
  const source = await open(from, "r");
  const target = await open(to, "w");
  try {
    const chunk = new Uint8Array(COPY_CHUNK_BYTES);
    const copy = async (box: Box): Promise<void> => {
      let done = 0;
      while (done < box.size) {
        const { bytesRead } = await source.read(
          chunk,
          0,
          Math.min(chunk.length, box.size - done),
          box.start + done,
        );
        if (bytesRead === 0) throw new Error("the video changed while copying");
        await target.writeFile(chunk.subarray(0, bytesRead));
        done += bytesRead;
      }
    };
    await copy(ftyp);
    await target.writeFile(moov);
    for (const box of rest) {
      if (box !== moovBox) await copy(box);
    }
  } finally {
    await source.close();
    await target.close();
  }
};
