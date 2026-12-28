/**
 * `discard_draft`: go back to what is live.
 *
 * One tool for all four kinds of content, because the action is the same for
 * each: the draft is set aside, the live version becomes the newest revision,
 * and the site does not change. It names exactly one target.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  type DiscardDraftResult,
  discardMenuDraft,
  discardPageDraft,
  discardRecordDraft,
  discardSlotDraft,
  getCollectionByName,
  getMenuByName,
  getPageById,
  getPageByUrl,
  getRecordById,
  getSlotById,
  getSlotByName,
} from "../../services/content";
import type { McpActor } from "../auth";
import {
  errorResult,
  guard,
  issuesResult,
  okResult,
  UUID_PATTERN,
} from "../results";

const notFound = (what: string) =>
  errorResult(`No ${what}.`, { reason: "not-found" });

const removed = (what: string) =>
  errorResult(
    `${what} is no longer declared by the site, so it can't be edited.`,
    { reason: "invalid" },
  );

export const registerDiscardTools = (
  server: McpServer,
  actor: McpActor | null,
): void => {
  const actorId = actor?.id ?? null;

  server.registerTool(
    "discard_draft",
    {
      title: "Discard draft",
      description:
        "Discard the unpublished draft of one slot, menu, page or record, going back to the version that is live. The public site does not change. Name exactly one of slot, menu, pageId, pageUrl or recordId. The discarded revisions stay in the history (list_revisions), and the live content becomes the newest revision, so the next get_ call returns a new baseRevisionId. A page's title, SEO description, social image and page type go back with its content, and it loses a URL change that was waiting for its next publish. Refused when nothing is published yet (there is nothing to go back to) or there is no draft. Discard only when the person asked for it.",
      inputSchema: z.object({
        slot: z.string().min(1).optional().describe("Slot name."),
        menu: z.string().min(1).optional().describe("Menu name."),
        pageId: z.string().uuid().optional().describe("Page id."),
        pageUrl: z
          .string()
          .min(1)
          .optional()
          .describe("Page URL, e.g. /about."),
        recordId: z.string().uuid().optional().describe("Record id."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) =>
      guard("discard_draft", async () => {
        const named = Object.values(input).filter(
          (value) => value !== undefined,
        );
        if (named.length !== 1) {
          return errorResult(
            "Name exactly one of slot, menu, pageId, pageUrl or recordId.",
            { reason: "invalid" },
          );
        }

        let result: DiscardDraftResult;
        if (input.slot !== undefined) {
          const slot =
            (await getSlotByName(input.slot)) ??
            (UUID_PATTERN.test(input.slot)
              ? await getSlotById(input.slot)
              : null);
          if (!slot) return notFound(`slot named "${input.slot}"`);
          if (slot.removedAt) return removed(`Slot "${slot.name}"`);
          result = await discardSlotDraft({ slotId: slot.id, actorId });
        } else if (input.menu !== undefined) {
          const menu = await getMenuByName(input.menu);
          if (!menu) return notFound(`menu named "${input.menu}"`);
          if (menu.removedAt) return removed(`Menu "${menu.name}"`);
          result = await discardMenuDraft({ menuId: menu.id, actorId });
        } else if (input.recordId !== undefined) {
          const record = await getRecordById(input.recordId);
          if (!record) return notFound(`record with id ${input.recordId}`);
          const collection = await getCollectionByName(record.collection);
          if (!collection) {
            return notFound(`collection named "${record.collection}"`);
          }
          if (collection.removedAt) {
            return removed(`Collection "${collection.name}"`);
          }
          result = await discardRecordDraft({
            collection,
            recordId: record.id,
            actorId,
          });
        } else {
          const page = input.pageId
            ? await getPageById(input.pageId)
            : await getPageByUrl(input.pageUrl as string);
          if (!page) return notFound("such page");
          result = await discardPageDraft({ pageId: page.id, actorId });
        }

        if (result.ok) {
          return okResult({ ok: true, revisionId: result.revision.id });
        }
        return result.reason === "never-published"
          ? errorResult(
              "Nothing is published yet, so there is no live version to go back to.",
              { reason: "never-published" },
            )
          : issuesResult("There is no draft to discard.", "no-draft");
      }),
  );
};
