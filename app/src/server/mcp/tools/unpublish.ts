/**
 * `unpublish_page` and `unpublish_record`: take something off the live site.
 *
 * Both answer in two steps. Without `confirm` they change nothing and say what
 * the site would lose, so the person can be shown it. With `confirm` they need
 * the `publishedRevisionId` that answer gave, and are refused if another
 * revision has gone live since: what was agreed to is no longer what is there.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  type FieldIssue,
  getCollectionByName,
  getLatestRevision,
  getLivePageUsage,
  getPageById,
  getPageByUrl,
  getRecordById,
  getRecordUsage,
  pageRepublishIssues,
  recordRepublishIssues,
  type UnpublishResult,
  unpublishPage,
  unpublishRecord,
} from "../../services/content";
import { siteOrigin } from "../../services/sign-in";
import { errorResult, guard, issuesResult, okResult } from "../results";

const confirmFields = {
  confirm: z
    .boolean()
    .default(false)
    .describe(
      "Leave false to see what would be affected, changing nothing. Set true only once the person has seen that and agreed.",
    ),
  publishedRevisionId: z
    .string()
    .uuid()
    .optional()
    .describe(
      "The live revision, from the answer to the call without confirm. Required with confirm; refused if another revision is live now.",
    ),
};

const annotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

const HOW =
  "Use this only when the person has asked for the item to come off the live site; never to tidy up or as a step towards something else. First call it without confirm: nothing changes, and the answer lists what would be affected. Show the person that list, then call again with confirm: true and the publishedRevisionId it returned.";

interface Target {
  /** The key the item is returned under. */
  kind: "page" | "record";
  id: string;
  title: string;
  summary: Record<string, unknown>;
  publishedRevisionId: string | null;
  /** The address a page moves to when its newest draft is published. */
  draftUrl?: string | null;
  /** What the site would lose, and what that list can't include. */
  affected: () => Promise<{ affected: Record<string, unknown>; note: string }>;
  /** Why the live revision couldn't be published again as it is. */
  republishIssues: () => Promise<FieldIssue[]>;
  unpublish: (expectedRevisionId: string) => Promise<UnpublishResult>;
}

/** The two steps, which are the same for a page and a record. */
const unpublish = async (
  target: Target,
  input: { confirm: boolean; publishedRevisionId?: string },
) => {
  const { kind, publishedRevisionId: live, draftUrl } = target;
  const latest = await getLatestRevision(kind, target.id);
  const item = (published: string | null) => ({
    [kind]: {
      ...target.summary,
      state:
        published === null
          ? "unpublished"
          : latest && latest.id !== published
            ? "published, with a newer draft"
            : "published",
      publishedRevisionId: published,
      latestRevisionId: latest?.id ?? null,
      ...(draftUrl ? { draftUrl } : {}),
    },
  });
  // Publishing the newest revision also applies a waiting address change.
  const putBack =
    draftUrl && latest?.id === live
      ? `A move to ${draftUrl} was waiting, so publish_page now brings it back there. To bring it back at its old address, first call save_page with that address as settings.url, then publish_page.`
      : `To put back exactly what was live, call publish_${kind} with revisionId "${live}"; without a revisionId it publishes the newest draft.`;
  const stale = (publishedRevisionId: string) =>
    issuesResult(
      `Another version of this ${kind} is live now, so nothing was unpublished. Call unpublish_${kind} again without confirm, and check with the person before confirming.`,
      "stale",
      { publishedRevisionId },
    );
  const alreadyOff = () =>
    okResult({
      ok: true,
      changed: false,
      ...item(null),
      message: `"${target.title}" isn't published, so there was nothing to take off the site. Nothing changed.`,
    });

  if (live === null) return alreadyOff();
  if (input.confirm && !input.publishedRevisionId) {
    return errorResult(
      `Pass the publishedRevisionId that unpublish_${kind} returned without confirm. Nothing was unpublished.`,
      { reason: "invalid" },
    );
  }
  if (input.publishedRevisionId && input.publishedRevisionId !== live) {
    return stale(live);
  }

  if (!input.confirm || !input.publishedRevisionId) {
    const [{ affected, note }, republishIssues] = await Promise.all([
      target.affected(),
      target.republishIssues(),
    ]);
    return okResult({
      ok: true,
      changed: false,
      confirmationNeeded: true,
      ...item(live),
      affected,
      note,
      ...(republishIssues.length > 0
        ? {
            warning:
              "The site's code has changed since this went live, so the live version couldn't be published again without the edits below.",
            republishIssues,
          }
        : {}),
      message: `Nothing has changed. Show the person what is affected. If they agree, call unpublish_${kind} with confirm: true and publishedRevisionId "${live}".`,
    });
  }

  const result = await target.unpublish(input.publishedRevisionId);
  if (!result.ok) return stale(result.publishedRevisionId);
  if (!result.changed) return alreadyOff();
  return okResult({
    ok: true,
    changed: true,
    contentVersion: result.contentVersion,
    ...item(null),
    previousRevisionId: live,
    message: `"${target.title}" comes off the live site within seconds. Its drafts and history are kept. ${putBack}`,
  });
};

export const registerUnpublishTools = (server: McpServer): void => {
  server.registerTool(
    "unpublish_page",
    {
      title: "Unpublish page",
      description: `Take a page off the live site within seconds. Its URL stops working; the page, its drafts and its history are kept, and publish_page puts it back. ${HOW} Pass id or url.`,
      inputSchema: z.object({
        id: z.string().uuid().optional().describe("Page id."),
        url: z.string().optional().describe("Page URL, e.g. /about."),
        ...confirmFields,
      }),
      annotations,
    },
    async ({ id, url, ...input }) =>
      guard("unpublish_page", async () => {
        if (!id && !url) {
          return errorResult("Pass either id or url.", { reason: "invalid" });
        }
        const page = id
          ? await getPageById(id)
          : await getPageByUrl(url as string);
        if (!page) {
          return errorResult(`No page for ${id ?? url}.`, {
            reason: "not-found",
          });
        }
        return unpublish(
          {
            kind: "page",
            id: page.id,
            title: page.title,
            summary: { id: page.id, url: page.url, title: page.title },
            publishedRevisionId: page.publishedRevisionId,
            draftUrl: page.draftUrl,
            affected: async () => ({
              affected: {
                url: `${siteOrigin() ?? ""}${page.url}`,
                ...(await getLivePageUsage(page)),
              },
              note: "The url and any redirects stop working. Links that chose this page disappear with it, and in a menu so do the items under them. A link with typedLink: true was typed as an address, so it stays and leads to a missing page. Child pages stay live. Links written in the site's own code can't be seen from here.",
            }),
            republishIssues: () => pageRepublishIssues(page),
            unpublish: (expected) => unpublishPage(page.id, expected),
          },
          input,
        );
      }),
  );

  server.registerTool(
    "unpublish_record",
    {
      title: "Unpublish record",
      description: `Take a record (for example a FAQ, a person or a logo) off the live site within seconds, everywhere it appears. The record, its drafts and its history are kept, and publish_record puts it back. ${HOW}`,
      inputSchema: z.object({
        id: z.string().uuid().describe("Record id."),
        ...confirmFields,
      }),
      annotations,
    },
    async ({ id, ...input }) =>
      guard("unpublish_record", async () => {
        const record = await getRecordById(id);
        const collection = record
          ? await getCollectionByName(record.collection)
          : null;
        if (!record || !collection) {
          return errorResult(`No record with id "${id}".`, {
            reason: "not-found",
          });
        }
        return unpublish(
          {
            kind: "record",
            id: record.id,
            title: record.title,
            summary: {
              id: record.id,
              collection: record.collection,
              title: record.title,
            },
            publishedRevisionId: record.publishedRevisionId,
            affected: async () => {
              const uses = await getRecordUsage(record.id);
              return {
                affected: {
                  pages: uses.filter(({ kind }) => kind === "page"),
                  slots: uses.filter(({ kind }) => kind === "slot"),
                  records: uses.filter(({ kind }) => kind === "record"),
                },
                note: `These are the live places that chose this record; through names the record it is shown inside. A slot can appear on many pages. A page whose template lists the whole "${collection.label ?? collection.name}" collection also loses it, and can't be seen from here, so an empty list doesn't mean it isn't on the site.`,
              };
            },
            republishIssues: () => recordRepublishIssues(collection, record),
            unpublish: (expected) => unpublishRecord(record.id, expected),
          },
          input,
        );
      }),
  );
};
