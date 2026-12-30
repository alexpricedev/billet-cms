import { join } from "node:path";
import type { MemoryStorage } from "@alexpricedev/billet-storage";
import {
  createVideo,
  type ReceivedVideo,
  receiveVideo,
  type VideoRecord,
} from "../services/videos";

/** The real clips the video tests use, made with ffmpeg; see `mp4.test.ts`. */
export type VideoFixture =
  | "h264-aac.mp4"
  | "h264-silent.mp4"
  | "hevc.mp4"
  | "h264-mp3.mp4"
  | "quicktime.mov";

export const videoFixture = (name: VideoFixture) =>
  Bun.file(join(import.meta.dir, "../services/videos/fixtures", name));

/** Hand a fixture to a service call the way the upload route does. */
export const withReceived = async <T>(
  source: VideoFixture | Blob,
  use: (file: ReceivedVideo) => Promise<T>,
): Promise<T> => {
  const blob = typeof source === "string" ? videoFixture(source) : source;
  const result = await receiveVideo(blob.stream(), use);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
};

/** A stored video, uploaded through the service. */
export const seedVideo = async (
  storage: MemoryStorage,
  name: VideoFixture = "h264-aac.mp4",
): Promise<VideoRecord> => {
  const result = await withReceived(name, (file) =>
    createVideo({ file, filename: "Demo film.mp4", actorId: null, storage }),
  );
  if (!result.ok) throw new Error(result.issues[0].message);
  return result.video;
};
