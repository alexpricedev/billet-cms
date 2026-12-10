/**
 * The MCP tools for tags: the one set of labels every collection shares.
 *
 * A record's `tag` fields hold tag ids, so an agent tagging records reads the
 * ids here (`list_tags`) or makes the tag first (`save_tag`). `save_tag` is
 * keyed by slug, so a loader re-run finds the tag it made last time instead of
 * adding a second; a write that changes nothing writes nothing.
 *
 * Unlike a record, a tag has no draft: a rename or delete reaches the site
 * within about a second, because the site filters records by a tag's slug.
 * Every write goes through `services/content/tags`, the Tags screen's own.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  createTag,
  deleteTag,
  getTagById,
  getTagBySlug,
  listTags,
  type TagRecord,
  updateTag,
} from "../../services/content";
import type { McpActor } from "../auth";
import { errorResult, guard, iso, okResult } from "../results";

const describeTag = (tag: TagRecord) => ({
  id: tag.id,
  slug: tag.slug,
  label: tag.label,
  updatedAt: iso(tag.updatedAt),
});

const noTag = (id: string) =>
  errorResult(`No tag with id "${id}". Use list_tags to see the tags.`, {
    reason: "not-found",
  });

export const registerTagTools = (
  server: McpServer,
  _actor: McpActor | null,
): void => {
  server.registerTool(
    "list_tags",
    {
      title: "List tags",
      description:
        "List the CMS's tags, each with its id, slug and label. Tags are one set every collection shares; a record's tag fields store tag ids, so read the ids here before saving a record with tags.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => okResult({ tags: (await listTags()).map(describeTag) }),
  );

  server.registerTool(
    "save_tag",
    {
      title: "Save tag",
      description:
        "Add a tag, or rename one. With an id it renames that tag (label, slug or both). Without one it finds the tag by slug and sets its label, or adds it when there is none, so running it twice is safe. Tags have no draft: a change is live on the site within about a second, and a page filtering by an old slug stops matching it.",
      inputSchema: z.object({
        id: z.string().uuid().optional().describe("The tag to rename."),
        slug: z
          .string()
          .describe(
            "Lower-case words joined by hyphens, e.g. planning-policy. Sites filter by it.",
          ),
        label: z.string().min(1).describe("The name editors see."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id, slug, label }) =>
      guard("save_tag", async () => {
        const existing = id ? await getTagById(id) : await getTagBySlug(slug);
        if (id && !existing) return noTag(id);
        if (
          existing &&
          existing.slug === slug.trim() &&
          existing.label === label.trim()
        ) {
          return okResult({
            ok: true,
            tag: describeTag(existing),
            created: false,
            changed: false,
          });
        }

        const result = existing
          ? await updateTag(existing.id, { slug, label })
          : await createTag({ slug, label });
        if (result.ok) {
          return okResult({
            ok: true,
            tag: describeTag(result.tag),
            created: !existing,
            changed: true,
          });
        }
        if (result.reason === "not-found") return noTag(existing?.id ?? "");
        return errorResult(
          result.issues.map((issue) => issue.message).join(" "),
          {
            reason: "invalid",
            issues: result.issues.map(({ field, message }) => ({
              path: field,
              message,
            })),
          },
        );
      }),
  );

  server.registerTool(
    "delete_tag",
    {
      title: "Delete tag",
      description:
        "Delete a tag. Records keep their other tags; pages showing this tag show nothing for it, within about a second. Only do this when the person asked for it.",
      inputSchema: z.object({
        id: z.string().uuid().describe("Tag id."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      guard("delete_tag", async () =>
        (await deleteTag(id)) ? okResult({ ok: true, id }) : noTag(id),
      ),
  );
};
