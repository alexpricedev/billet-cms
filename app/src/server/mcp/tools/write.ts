/**
 * The write half of the MCP tool suite.
 *
 * Every tool delegates to the same write layer the CMS forms use
 * (`saveSlotDraft`, `savePage`, `saveMenuDraft`, `publishSlot`,
 * `publishPage`, `publishMenu`). That is what
 * makes an agent's save subject to the same schema, image guidance, row lock,
 * stale-revision check and `content_version` bump as an editor's — and why a
 * refusal reads the same to both.
 *
 * Nothing here is destructive beyond publishing: a bad publish is undone by
 * publishing an older revision, and a draft never reaches the site.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  asPageContent,
  type BlockTypeRecord,
  blockContentIssues,
  checkMenuContent,
  createPage,
  type FieldIssue,
  getBlockTypeByName,
  getLatestRevision,
  getMenuByName,
  getPageById,
  getPageByUrl,
  getPageTypeByName,
  getSlotById,
  getSlotByName,
  listBlockTypes,
  movePage,
  normaliseBlockContent,
  type PageBlock,
  type PageRecord,
  publishMenu,
  publishPage,
  publishSlot,
  type SlotRecord,
  saveMenuDraft,
  savePage,
  saveSlotDraft,
  unpublishedPageLiveEffect,
  validatePageContent,
  withDraftSettings,
} from "../../services/content";
import {
  checkImageGuidance,
  getMediaById,
  type ImageGuidance,
} from "../../services/media";
import type { McpActor } from "../auth";
import {
  errorResult,
  guard,
  issuesResult,
  okResult,
  UUID_PATTERN,
} from "../results";

const findSlot = async (handle: string): Promise<SlotRecord | null> =>
  (await getSlotByName(handle)) ??
  (UUID_PATTERN.test(handle) ? await getSlotById(handle) : null);

const findPage = async (input: {
  id?: string;
  url?: string;
}): Promise<PageRecord | null> => {
  if (input.id) return getPageById(input.id);
  if (input.url) return getPageByUrl(input.url);
  return null;
};

const blockTypesByName = async (): Promise<Map<string, BlockTypeRecord>> =>
  new Map((await listBlockTypes()).map((block) => [block.name, block]));

/**
 * The field-level findings a page's image references have, by block index.
 *
 * The two are kept apart for the same reason the write layer keeps them apart:
 * an `aspect` mismatch refuses the save, a narrow image only warns, so a
 * validate result can say which is which rather than making the model choose
 * another picture for a save that would have gone through.
 */
const pageImageGuidance = async (
  blockTypes: Map<string, BlockTypeRecord>,
  blocks: PageBlock[],
): Promise<ImageGuidance> => {
  const issues: FieldIssue[] = [];
  const warnings: FieldIssue[] = [];
  for (const [index, block] of blocks.entries()) {
    const blockType = blockTypes.get(block.type);
    if (!blockType) continue;
    const { type: _type, ...fields } = block;
    const guidance = await checkImageGuidance(blockType.fields, fields);
    for (const issue of guidance.issues) {
      issues.push({
        path: `blocks.${index}.${issue.path}`,
        message: issue.message,
      });
    }
    for (const warning of guidance.warnings) {
      warnings.push({
        path: `blocks.${index}.${warning.path}`,
        message: warning.message,
      });
    }
  }
  return { issues, warnings };
};

/** The page a tool names, with its newest draft's settings. */
const findDraftPage = async (input: { id?: string; url?: string }) => {
  const page = await findPage(input);
  return page
    ? withDraftSettings(page, await getLatestRevision("page", page.id))
    : null;
};

/** A page revision without its settings, to compare with submitted content. */
const contentOnly = ({
  settings: _settings,
  ...content
}: Record<string, unknown>) => content;

const summarizePage = (page: PageRecord) => ({
  id: page.id,
  url: page.url,
  /** An address change waiting for Publish, when one is saved. */
  draftUrl: page.draftUrl,
  title: page.title,
  pageType: page.pageType,
});

/**
 * The largest serialised content one write may carry.
 *
 * The request body cap is 20 MB because a media upload shares it; content is
 * text and a megabyte is already far past any real block. Checking here keeps a
 * single call from writing an unreadable revision, and keeps the audit table's
 * target fields meaningful.
 */
const MAX_CONTENT_BYTES = 1024 * 1024;
const TOO_LARGE_MESSAGE =
  "This content is larger than 1 MB. Shorten it and try again.";

const tooLarge = (value: unknown): boolean =>
  Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_CONTENT_BYTES;

const tooLargeResult = () =>
  issuesResult(TOO_LARGE_MESSAGE, "invalid", {
    issues: [{ path: "(content)", message: TOO_LARGE_MESSAGE }],
  });

/** A drafts-only connection's save that would have reached the live site. */
const liveEffectResult = (effect: string) =>
  errorResult(
    `Not saved: this connection can only save drafts. ${effect} Choose another address or page type, or ask a person to do it in the CMS.`,
    { reason: "scope" },
  );

/**
 * A successful write's payload, with any warnings beside it.
 *
 * A narrow image does not refuse a save or a publish (see
 * `services/media/guidance`), so the only place a caller hears about it is
 * here, on the result that went through — the same way the editor's banner
 * names it after the redirect.
 */
const written = (
  value: Record<string, unknown>,
  warnings: readonly FieldIssue[],
): Record<string, unknown> =>
  warnings.length > 0 ? { ...value, warnings } : value;

export const registerWriteTools = (
  server: McpServer,
  actor: McpActor | null,
  { draftsOnly }: { draftsOnly: boolean },
): void => {
  const actorId = actor?.id ?? null;

  server.registerTool(
    "validate_slot",
    {
      title: "Validate slot content",
      description:
        "Check slot content against the block's schema and image guidance without saving a revision. Use it while iterating, then save_slot once.",
      inputSchema: z.object({
        slot: z.string().min(1).describe("Slot name, e.g. home.hero."),
        content: z.record(z.string(), z.unknown()),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ slot: handle, content }) =>
      guard("validate_slot", async () => {
        if (tooLarge(content)) return tooLargeResult();
        const slot = await findSlot(handle);
        if (!slot) {
          return errorResult(`No slot named "${handle}".`, {
            reason: "not-found",
          });
        }
        const blockType = await getBlockTypeByName(slot.blockName);
        if (!blockType) {
          return errorResult(`Block "${slot.blockName}" is not published.`, {
            reason: "not-found",
          });
        }

        // A video arrives as `{url, title}` from a caller replaying what the
        // editor typed, and is stored as `{provider, id, title}`. Parse it
        // before the schema sees it; a link naming neither service is reported
        // on its own box, not as a malformed value.
        const videos = normaliseBlockContent(blockType, content);
        if (videos.issues.length > 0) {
          return issuesResult(
            `The content does not validate: ${videos.issues.length} issue(s).`,
            "invalid",
            { issues: videos.issues },
          );
        }

        // Button text is an editor rule, not a schema one; the shared helper
        // runs both so validate_slot cannot say the content is fine and
        // save_slot then refuse it.
        const issues = blockContentIssues(blockType, videos.content);
        if (issues.length > 0) {
          return issuesResult(
            `The content does not validate: ${issues.length} issue(s).`,
            "invalid",
            { issues },
          );
        }

        const guidance = await checkImageGuidance(
          blockType.fields,
          videos.content,
        );
        if (guidance.issues.length > 0) {
          return issuesResult(
            `The images do not meet the block's guidance: ${guidance.issues.length} issue(s).`,
            "invalid",
            { issues: guidance.issues },
          );
        }

        return okResult({
          ok: true,
          slot: slot.name,
          ...(guidance.warnings.length > 0
            ? { warnings: guidance.warnings }
            : {}),
        });
      }),
  );

  server.registerTool(
    "validate_page",
    {
      title: "Validate page blocks",
      description:
        "Check a page's blocks against its page type and every block schema without saving a revision.",
      inputSchema: z.object({
        id: z.string().optional(),
        url: z.string().optional(),
        blocks: z.array(z.looseObject({ type: z.string() })),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ id, url, blocks }) =>
      guard("validate_page", async () => {
        if (tooLarge({ blocks })) return tooLargeResult();
        if (!id && !url) {
          return errorResult("Pass either id or url.", { reason: "invalid" });
        }
        const page = await findDraftPage({ id, url });
        if (!page) {
          return errorResult(`No page for ${id ?? url}.`, {
            reason: "not-found",
          });
        }
        const pageType = await getPageTypeByName(page.pageType);
        if (!pageType) {
          return errorResult(`Page type "${page.pageType}" is not published.`, {
            reason: "not-found",
          });
        }

        const blockTypes = await blockTypesByName();
        const validation = validatePageContent(
          pageType,
          blockTypes,
          { blocks: blocks as PageBlock[] },
          { allowUnavailableBlocks: true, allowNotAllowedBlocks: false },
        );
        if (!validation.ok) {
          return issuesResult(
            `The blocks do not validate: ${validation.issues.length} issue(s).`,
            "invalid",
            { issues: validation.issues },
          );
        }

        const guidance = await pageImageGuidance(
          blockTypes,
          blocks as PageBlock[],
        );
        if (guidance.issues.length > 0) {
          return issuesResult(
            `The images do not meet their guidance: ${guidance.issues.length} issue(s).`,
            "invalid",
            { issues: guidance.issues },
          );
        }

        return okResult({
          ok: true,
          page: summarizePage(page),
          ...(guidance.warnings.length > 0
            ? { warnings: guidance.warnings }
            : {}),
        });
      }),
  );

  server.registerTool(
    "save_slot",
    {
      title: "Save slot draft",
      description:
        "Save a draft revision of one slot. This does NOT publish: the site keeps rendering the published revision until publish_slot. Pass the baseRevisionId get_slot returned; a stale one is refused rather than overwriting someone else's work.",
      inputSchema: z.object({
        slot: z.string().min(1).describe("Slot name, e.g. home.hero."),
        baseRevisionId: z
          .string()
          .uuid()
          .nullable()
          .describe(
            "The revision get_slot returned, or null when the slot has none.",
          ),
        content: z
          .record(z.string(), z.unknown())
          .describe("The block's field values, keyed by field name."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ slot: handle, baseRevisionId, content }) =>
      guard("save_slot", async () => {
        if (tooLarge(content)) return tooLargeResult();
        const slot = await findSlot(handle);
        if (!slot) {
          return errorResult(`No slot named "${handle}".`, {
            reason: "not-found",
          });
        }

        // Normalise first so the retry comparison below is against what a save
        // stores: a video posted as `{url, title}` would otherwise never equal
        // the `{provider, id, title}` in the newest revision.
        const blockType = await getBlockTypeByName(slot.blockName);
        const normalised = blockType
          ? normaliseBlockContent(blockType, content).content
          : content;

        // A retried request after a dropped response should not append a
        // second identical revision or report a conflict with itself.
        const latest = await getLatestRevision("slot", slot.id);
        if (
          latest &&
          baseRevisionId === latest.id &&
          Bun.deepEquals(latest.content, normalised)
        ) {
          return okResult({
            ok: true,
            revisionId: latest.id,
            unchanged: true,
            message:
              "The content is identical to the newest revision; nothing was written.",
          });
        }

        const result = await saveSlotDraft({
          slotId: slot.id,
          slot,
          blockType: blockType ?? undefined,
          content: normalised,
          baseRevisionId,
          actorId,
        });

        if (result.ok) {
          return okResult(
            written(
              {
                ok: true,
                revisionId: result.revision.id,
                unchanged: false,
                createdAt: result.revision.createdAt.toISOString(),
              },
              result.warnings,
            ),
          );
        }

        if (result.reason === "invalid") {
          return issuesResult(
            `The draft was not saved: ${result.issues.length} field issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }

        return issuesResult(
          "A newer draft exists. Call get_slot again, reapply your change, and save with the new baseRevisionId.",
          "conflict",
          { newer: result.newer },
        );
      }),
  );

  server.registerTool(
    "create_page",
    {
      title: "Create page",
      description:
        "Create an empty page of a published page type at a new URL. It has no draft and is not live: call save_page with baseRevisionId null to give it blocks, then publish_page. The URL places it: it sits under the nearest page its URL starts with, and a page type that lists its `children` takes only those types under it.",
      inputSchema: z.object({
        pageType: z.string().min(1).describe("Page type, by name."),
        url: z.string().min(1).describe("The page's URL, e.g. /about."),
        title: z.string().min(1),
        seoDescription: z.string().nullable().optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ pageType, url, title, seoDescription }) =>
      guard("create_page", async () => {
        // The form only offers published page types; an MCP caller can name
        // any, so a type the site never published is refused by name here
        // rather than as a settings issue.
        if (!(await getPageTypeByName(pageType))) {
          return errorResult(`Page type "${pageType}" is not published.`, {
            reason: "not-found",
          });
        }
        const liveEffect = draftsOnly
          ? await unpublishedPageLiveEffect({ url, pageType })
          : null;
        if (liveEffect) return liveEffectResult(liveEffect);
        const result = await createPage({
          pageType,
          url,
          title,
          seoDescription: seoDescription ?? null,
        });
        if (!result.ok) {
          return issuesResult(
            `The page was not created: ${result.issues.length} issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }
        return okResult({ ok: true, page: summarizePage(result.page) });
      }),
  );

  server.registerTool(
    "move_page",
    {
      title: "Move page",
      description:
        "Move a page one place up or down among the pages beside it in the Pages tree, as the arrows on the Pages screen do. Only where its parent orders its children by hand: a parent ordered by title or date, or a page already first or last, is refused. Live at once, with no publish.",
      inputSchema: z.object({
        id: z.string().optional().describe("Page id."),
        url: z.string().optional().describe("Page URL, e.g. /about."),
        direction: z.enum(["up", "down"]),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id, url, direction }) =>
      guard("move_page", async () => {
        const page = await findPage({ id, url });
        if (!page) {
          return errorResult("No page with that id or URL.", {
            reason: "not-found",
          });
        }
        if (!(await movePage(page.id, direction))) {
          return errorResult(
            `${page.title} can't move ${direction}: it is already ${direction === "up" ? "first" : "last"}, or the page above it orders its pages by title or date.`,
            { reason: "invalid" },
          );
        }
        return okResult({ ok: true, page: summarizePage(page) });
      }),
  );

  server.registerTool(
    "save_page",
    {
      title: "Save page draft",
      description:
        "Save a page's settings, blocks and typed fields as a new draft revision. This does NOT publish: on a published page the site keeps its current title, SEO description, social image, page type and URL until publish_page. Pass the baseRevisionId get_page returned. Settings you omit keep their current values; blocks replace the draft's blocks; fields replace the draft's fields. Blocks the page type doesn't offer (after changing `settings.pageType`, or a block type the site removed) are kept even if you leave them out, and they go live when you publish; to drop one, list its index in `get_page`'s draft blocks in `removedBlockIndexes`. `publish_page` refuses only when a carried block breaks a limit rule, such as a hero that must be first.",
      inputSchema: z.object({
        id: z.string().optional(),
        url: z.string().optional(),
        baseRevisionId: z
          .string()
          .uuid()
          .nullable()
          .describe(
            "The revision get_page returned, or null when the page has none.",
          ),
        settings: z
          .object({
            pageType: z.string().optional(),
            url: z.string().optional(),
            title: z.string().optional(),
            seoDescription: z.string().nullable().optional(),
            socialImageId: z.string().nullable().optional(),
          })
          .optional(),
        blocks: z
          .array(z.looseObject({ type: z.string() }))
          .optional()
          .describe(
            "The page's blocks, replacing the draft's. Omit to keep the current draft's blocks (for a settings-only change).",
          ),
        fields: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            "The page type's own typed fields (get_page_type lists them), replacing the draft's. Omit to keep the current draft's fields.",
          ),
        removedBlockIndexes: z
          .array(z.number().int().min(0))
          .optional()
          .describe(
            "Indexes into the base revision's blocks (get_page's draft blocks, counted from 0) of blocks the page type doesn't allow, or whose type was removed, that should not be carried back. Only applies alongside `blocks`; pass the blocks to keep. Any other index is ignored.",
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({
      id,
      url,
      baseRevisionId,
      settings,
      blocks,
      fields,
      removedBlockIndexes,
    }) =>
      guard("save_page", async () => {
        if (!id && !url) {
          return errorResult("Pass either id or url.", { reason: "invalid" });
        }
        const page = await findDraftPage({ id, url });
        if (!page) {
          return errorResult(`No page for ${id ?? url}.`, {
            reason: "not-found",
          });
        }

        // A social image is a media id now, not a URL. The service re-checks
        // this before writing, but naming the missing upload here is the
        // difference between "no media for that id" and a field issue on a save
        // that never needed the rest of its settings validated.
        const socialImageId = settings?.socialImageId?.trim();
        if (socialImageId) {
          if (
            !UUID_PATTERN.test(socialImageId) ||
            (await getMediaById(socialImageId)) === null
          ) {
            return errorResult(
              `No media for "${socialImageId}". Use list_media to get an image id.`,
              { reason: "not-found" },
            );
          }
        }

        if (
          blocks === undefined &&
          removedBlockIndexes &&
          removedBlockIndexes.length > 0
        ) {
          return issuesResult(
            "removedBlockIndexes only applies with blocks: pass the blocks to keep, leaving out the ones whose indexes you name.",
            "invalid",
          );
        }

        const latest = await getLatestRevision("page", page.id);
        const resolvedBlocks =
          blocks ?? (latest ? asPageContent(latest.content).blocks : null);
        if (!resolvedBlocks) {
          return issuesResult(
            "This page has no draft yet, so there are no blocks to keep. Pass blocks.",
            "no-draft",
          );
        }
        const resolvedFields =
          fields ?? (latest ? asPageContent(latest.content).fields : undefined);
        const content = {
          blocks: resolvedBlocks as PageBlock[],
          ...(resolvedFields ? { fields: resolvedFields } : {}),
        };
        if (tooLarge(content)) return tooLargeResult();

        // The form can only offer the blocks a page type allows, so the save
        // path tolerates a not-allowed block to keep an existing page editable
        // after a page-type change. An MCP caller has no form: it can add any
        // block it likes, so the tool checks the rule the form would have
        // enforced. Removed block types stay tolerated (the save path carries
        // them) — rejecting those would make an old page unsaveable.
        const targetPageType = await getPageTypeByName(
          settings?.pageType ?? page.pageType,
        );
        if (!targetPageType) {
          return errorResult(
            `Page type "${settings?.pageType ?? page.pageType}" is not published.`,
            { reason: "not-found" },
          );
        }
        const ruleCheck = validatePageContent(
          targetPageType,
          await blockTypesByName(),
          content,
          { allowUnavailableBlocks: true, allowNotAllowedBlocks: false },
        );
        if (!ruleCheck.ok) {
          return issuesResult(
            `The page was not saved: ${ruleCheck.issues.length} block rule issue(s).`,
            "invalid",
            { issues: ruleCheck.issues },
          );
        }

        // The validation returns the blocks in their stored shape (a pasted
        // video becomes `{provider, id, title}`), so the retry comparison and
        // the write below both use it rather than the raw input.
        const normalised = ruleCheck.content;

        if (
          settings === undefined &&
          latest &&
          baseRevisionId === latest.id &&
          Bun.deepEquals(contentOnly(latest.content), normalised)
        ) {
          return okResult({
            ok: true,
            revisionId: latest.id,
            unchanged: true,
            page: summarizePage(page),
            message:
              "The content is identical to the newest revision; nothing was written.",
          });
        }

        // The saved draft address is what the editor shows, and passing the
        // live one back would read as "revert the move" and clear it.
        const nextUrl = settings?.url ?? page.draftUrl ?? page.url;
        const stored = draftsOnly ? await getPageById(page.id) : null;
        const liveEffect =
          stored && stored.publishedRevisionId === null
            ? await unpublishedPageLiveEffect(
                { url: nextUrl, pageType: targetPageType.name },
                stored,
              )
            : null;
        if (liveEffect) return liveEffectResult(liveEffect);

        const result = await savePage({
          pageId: page.id,
          page,
          settings: {
            pageType: settings?.pageType ?? page.pageType,
            url: nextUrl,
            title: settings?.title ?? page.title,
            seoDescription:
              settings?.seoDescription !== undefined
                ? settings.seoDescription
                : page.seoDescription,
            socialImageId:
              settings?.socialImageId !== undefined
                ? settings.socialImageId
                : page.socialImageId,
          },
          content: normalised,
          baseRevisionId,
          removedBlockIndexes,
          actorId,
        });

        if (result.ok) {
          return okResult(
            written(
              {
                ok: true,
                revisionId: result.revision.id,
                unchanged: false,
                createdAt: result.revision.createdAt.toISOString(),
                page: summarizePage(result.page),
              },
              result.warnings,
            ),
          );
        }

        if (result.reason === "settings") {
          return issuesResult(
            `The page settings were not saved: ${result.issues.length} issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }
        if (result.reason === "invalid") {
          return issuesResult(
            `The page was not saved: ${result.issues.length} issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }

        return issuesResult(
          "A newer draft exists. Call get_page again, reapply your change, and save with the new baseRevisionId.",
          "conflict",
          { newer: result.newer },
        );
      }),
  );

  server.registerTool(
    "publish_slot",
    {
      title: "Publish slot",
      description:
        "Make a slot revision live. The site picks it up within about a second. This is the step that changes the public site; publish only when the person asked for it. With no revisionId it publishes the newest draft; an explicit revisionId publishes exactly that revision, which is how an older good version is put back live (newer drafts are kept).",
      inputSchema: z.object({
        slot: z.string().min(1).describe("Slot name, e.g. home.hero."),
        revisionId: z
          .string()
          .uuid()
          .optional()
          .describe("Publish this revision. Omit to publish the newest draft."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ slot: handle, revisionId }) =>
      guard("publish_slot", async () => {
        const slot = await findSlot(handle);
        if (!slot) {
          return errorResult(`No slot named "${handle}".`, {
            reason: "not-found",
          });
        }

        // An explicit revision is a deliberate choice — "put this one live",
        // including rolling back to a good older version. Publishing it cannot
        // lose the newer drafts (revisions are immutable), so it is not the
        // stale-write case a save guards against. Omitting the id means "the
        // newest draft".
        const result = await publishSlot({
          slotId: slot.id,
          slot,
          revisionId,
        });

        if (result.ok) {
          return okResult(
            written(
              {
                ok: true,
                revisionId: result.revisionId,
                contentVersion: result.contentVersion,
                changed: result.changed,
              },
              result.warnings,
            ),
          );
        }
        if (result.reason === "no-draft") {
          return issuesResult("There is no draft to publish.", "no-draft");
        }
        if (result.reason === "invalid") {
          return issuesResult(
            `The draft was not published: ${result.issues.length} field issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }
        return issuesResult(
          "A newer draft arrived while this one was being published, so nothing went live. Call get_slot, review the newer draft, and publish it.",
          "stale",
          { latestRevisionId: result.latestRevisionId },
        );
      }),
  );

  server.registerTool(
    "save_menu",
    {
      title: "Save menu draft",
      description:
        'Save a draft of one menu\'s items. This does NOT publish: the site keeps showing the published menu until publish_menu. Menus have no preview. Pass the baseRevisionId get_menu returned; a stale one is refused rather than overwriting someone else\'s work. items replaces the whole tree: each item is {label?, description?, link?, children?}, a link is {type: "page", pageId, newTab?}, {type: "file", fileId, newTab?} (a PDF from list_files) or {type: "url", url, newTab?}. A page link without a label shows the page\'s title and a file link the file\'s name; a URL link and an item without a link (a heading over its children) need a label. description is a short line the site shows with the item, allowed only when get_menu says the menu has descriptions: true. The tree may go no deeper than the menu\'s depth and hold no more than its max items, counting every level.',
      inputSchema: z.object({
        menu: z.string().min(1).describe("Menu name, e.g. header."),
        baseRevisionId: z
          .string()
          .uuid()
          .nullable()
          .describe(
            "The revision get_menu returned, or null when the menu has none.",
          ),
        items: z
          .array(z.record(z.string(), z.unknown()))
          .describe("The menu's top-level items, each with its children."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ menu: name, baseRevisionId, items }) =>
      guard("save_menu", async () => {
        if (tooLarge({ items })) return tooLargeResult();
        const menu = await getMenuByName(name);
        if (!menu) {
          return errorResult(`No menu named "${name}".`, {
            reason: "not-found",
          });
        }
        if (menu.removedAt) {
          return errorResult(
            `Menu "${menu.name}" is no longer declared by the site, so it can't be edited.`,
            { reason: "invalid" },
          );
        }

        // A retried request after a dropped response should not append a
        // second identical revision or report a conflict with itself. The
        // comparison is with what a save stores: labels trimmed, blank ones
        // dropped.
        const checked = checkMenuContent(menu, { items });
        const latest = await getLatestRevision("menu", menu.id);
        if (
          checked.ok &&
          latest &&
          baseRevisionId === latest.id &&
          Bun.deepEquals(latest.content, checked.content)
        ) {
          return okResult({
            ok: true,
            revisionId: latest.id,
            unchanged: true,
            message:
              "The items are identical to the newest revision; nothing was written.",
          });
        }

        const result = await saveMenuDraft({
          menuId: menu.id,
          menu,
          content: { items },
          baseRevisionId,
          actorId,
        });

        if (result.ok) {
          return okResult({
            ok: true,
            revisionId: result.revision.id,
            unchanged: false,
            createdAt: result.revision.createdAt.toISOString(),
          });
        }
        if (result.reason === "invalid") {
          return issuesResult(
            `The draft was not saved: ${result.issues.length} issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }
        return issuesResult(
          "A newer draft exists. Call get_menu again, reapply your change, and save with the new baseRevisionId.",
          "conflict",
          { newer: result.newer },
        );
      }),
  );

  server.registerTool(
    "publish_menu",
    {
      title: "Publish menu",
      description:
        "Make a menu revision live. The site picks it up within about a second, on every page that shows the menu. This is the step that changes the public site; publish only when the person asked for it. Menus have no preview. With no revisionId it publishes the newest draft; an explicit revisionId publishes exactly that revision (newer drafts are kept).",
      inputSchema: z.object({
        menu: z.string().min(1).describe("Menu name, e.g. header."),
        revisionId: z
          .string()
          .uuid()
          .optional()
          .describe("Publish this revision. Omit to publish the newest draft."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ menu: name, revisionId }) =>
      guard("publish_menu", async () => {
        const menu = await getMenuByName(name);
        if (!menu) {
          return errorResult(`No menu named "${name}".`, {
            reason: "not-found",
          });
        }
        if (menu.removedAt) {
          return errorResult(
            `Menu "${menu.name}" is no longer declared by the site, so it can't be published.`,
            { reason: "invalid" },
          );
        }

        const result = await publishMenu({ menuId: menu.id, menu, revisionId });

        if (result.ok) {
          return okResult({
            ok: true,
            revisionId: result.revisionId,
            contentVersion: result.contentVersion,
            changed: result.changed,
          });
        }
        if (result.reason === "no-draft") {
          return issuesResult("There is no draft to publish.", "no-draft");
        }
        if (result.reason === "invalid") {
          return issuesResult(
            `The draft was not published: ${result.issues.length} issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }
        return issuesResult(
          "A newer draft arrived while this one was being published, so nothing went live. Call get_menu, review the newer draft, and publish it.",
          "stale",
          { latestRevisionId: result.latestRevisionId },
        );
      }),
  );

  server.registerTool(
    "publish_page",
    {
      title: "Publish page",
      description:
        "Make a page revision live at its URL. The site picks it up within about a second. This is the step that changes the public site; publish only when the person asked for it. With no revisionId it publishes the newest draft; an explicit revisionId publishes exactly that revision, which is how an older good version is put back live (newer drafts are kept).",
      inputSchema: z.object({
        id: z.string().optional(),
        url: z.string().optional(),
        revisionId: z
          .string()
          .uuid()
          .optional()
          .describe("Publish this revision. Omit to publish the newest draft."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id, url, revisionId }) =>
      guard("publish_page", async () => {
        if (!id && !url) {
          return errorResult("Pass either id or url.", { reason: "invalid" });
        }
        const page = await findPage({ id, url });
        if (!page) {
          return errorResult(`No page for ${id ?? url}.`, {
            reason: "not-found",
          });
        }

        // Same rule as publish_slot: an explicit revision is a deliberate
        // choice, so an older good version can be put back live while the
        // newer draft stays in history.
        const result = await publishPage({
          pageId: page.id,
          page,
          revisionId,
        });

        if (result.ok) {
          return okResult(
            written(
              {
                ok: true,
                revisionId: result.revisionId,
                contentVersion: result.contentVersion,
                changed: result.changed,
                page: summarizePage((await getPageById(page.id)) ?? page),
              },
              result.warnings,
            ),
          );
        }
        if (result.reason === "no-draft") {
          return issuesResult("There is no draft to publish.", "no-draft");
        }
        if (result.reason === "invalid") {
          return issuesResult(
            `The page was not published: ${result.issues.length} issue(s).`,
            "invalid",
            { issues: result.issues },
          );
        }
        if (result.reason === "duplicate") {
          return issuesResult(result.issue.message, "invalid", {
            issues: [result.issue],
          });
        }
        return issuesResult(
          "A newer draft arrived while this one was being published, so nothing went live. Call get_page, review the newer draft, and publish it.",
          "stale",
          { latestRevisionId: result.latestRevisionId },
        );
      }),
  );
};
