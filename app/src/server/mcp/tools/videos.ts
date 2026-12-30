/**
 * The MCP tools for the video library: finding a video to put in a field.
 *
 * There is no upload. A call carries its bytes as base64 inside JSON, which
 * would hold a whole video in memory a third larger than it is; a person uploads
 * one in the CMS, where it goes straight to the disk. Setting one on a field is
 * an ordinary save, checked against the library like an editor's.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { ContentUsage } from "../../services/content/usage";
import {
  getVideoById,
  getVideoUsage,
  listVideos,
  type VideoRecord,
} from "../../services/videos";
import { errorResult, guard, iso, okResult, paginate } from "../results";

const describeVideo = (video: VideoRecord) => ({
  id: video.id,
  name: video.name,
  filename: video.filename,
  url: video.url,
  width: video.width,
  height: video.height,
  durationSeconds: video.durationSeconds,
  byteSize: video.byteSize,
  captions: video.captions
    ? { language: video.captions.language, label: video.captions.label }
    : null,
  updatedAt: iso(video.updatedAt),
});

const describeUsage = (usage: ContentUsage[]) =>
  usage.map(({ kind, id, label, detail, published, draft }) => ({
    kind,
    id,
    label,
    detail,
    published,
    draft,
  }));

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
};

export const registerVideoTools = (server: McpServer): void => {
  server.registerTool(
    "list_videos",
    {
      title: "List videos",
      description:
        'List the video library, newest first. Use one in a video field whose definition says upload: true, as {provider: "upload", id, title}; the title is required and describes the video for screen readers. A person uploads videos in the CMS; there is no tool for it.',
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .describe("Filter by name or filename, case ignored."),
        limit: z.number().int().min(1).max(100).default(25),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: READ_ONLY,
    },
    async ({ query, limit, offset }) =>
      guard("list_videos", async () => {
        const result = paginate(
          await listVideos({ search: query }),
          limit,
          offset,
        );
        return okResult({
          videos: result.items.map(describeVideo),
          total: result.total,
        });
      }),
  );

  server.registerTool(
    "get_video",
    {
      title: "Get a video",
      description:
        "Read one uploaded video: its name, length, size and captions, and every page, slot and record whose published content or newest draft uses it.",
      inputSchema: z.object({
        id: z.uuid().describe("The video's id, from list_videos."),
      }),
      annotations: READ_ONLY,
    },
    async ({ id }) =>
      guard("get_video", async () => {
        const video = await getVideoById(id);
        if (!video) {
          return errorResult(
            `No video with id ${id}. Use list_videos to see the videos.`,
            { reason: "not-found" },
          );
        }
        return okResult({
          ...describeVideo(video),
          usedBy: describeUsage(await getVideoUsage(id)),
        });
      }),
  );
};
