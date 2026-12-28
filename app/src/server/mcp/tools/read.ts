/**
 * The read half of the MCP tool suite.
 *
 * Every tool is a thin read over `services/content` or `services/media`; none
 * of them writes. The shapes are chosen for a model: one orientation call
 * (`get_context`), then a target call that returns both the current draft and
 * the schema it has to satisfy, so the model never has to guess a field name.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  asPageContent,
  buildPageTree,
  buildPreviewUrl,
  createPreviewToken,
  getBlockTypeByName,
  getLatestRevision,
  getMenuByName,
  getPageById,
  getPageByUrl,
  getPageTypeByName,
  getRevisionById,
  getSlotById,
  getSlotByName,
  listBlockTypes,
  listMenuHistory,
  listMenuStates,
  listMenus,
  listPageHistory,
  listPageStates,
  listPages,
  listPageTypes,
  listSlotHistory,
  listSlotStates,
  listSlots,
  type MenuRecord,
  type PageRecord,
  type PageTreeNode,
  type PageTypeRecord,
  type RevisionRecord,
  type SlotRecord,
  withDraftSettings,
} from "../../services/content";
import { listMedia } from "../../services/media";
import { SITE_NAME } from "../../services/seo";
import type { McpActor } from "../auth";
import { errorResult, iso, okResult, paginate, UUID_PATTERN } from "../results";

/**
 * Every page in the Pages screen's order: the Home, then each page followed by
 * the pages under it, siblings in their parent's child order. `parent` is the
 * URL of the page it sits under, null at the top.
 */
const pagesInTreeOrder = (
  pages: PageRecord[],
  pageTypes: PageTypeRecord[],
): { page: PageRecord; parent: string | null }[] => {
  const walk = (
    nodes: PageTreeNode[],
    parent: string | null,
  ): { page: PageRecord; parent: string | null }[] =>
    nodes.flatMap((node) => [
      { page: node.page, parent },
      ...walk(node.children, node.page.url),
    ]);
  return walk(buildPageTree(pages, pageTypes), null);
};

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

type TargetState = "live" | "draft" | "never";

const stateOf = (
  publishedRevisionId: string | null,
  latest: RevisionRecord | null,
): TargetState => {
  if (publishedRevisionId === null) return "never";
  if (latest && latest.id !== publishedRevisionId) return "draft";
  return "live";
};

const resolveTarget = async (
  target: "slot" | "page" | "menu",
  handle: string,
): Promise<SlotRecord | PageRecord | MenuRecord | null> => {
  if (target === "slot") return findSlot(handle);
  if (target === "menu") return getMenuByName(handle);
  // The one-handle form has to pick: a UUID is an id, anything else is a URL.
  // Passing it as both lets `findPage` prefer the id and miss every URL.
  return UUID_PATTERN.test(handle) ? getPageById(handle) : getPageByUrl(handle);
};

export const registerReadTools = (
  server: McpServer,
  actor: McpActor | null,
): void => {
  server.registerTool(
    "get_context",
    {
      title: "Get CMS context",
      description:
        "Start here. Returns the site, the user this connection acts as, and a bounded map of slots, menus, pages, page types and block types. Call this before any other tool.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      const [
        slots,
        slotStates,
        menus,
        menuStates,
        pages,
        pageStates,
        pageTypes,
        blockTypes,
      ] = await Promise.all([
        listSlots(),
        listSlotStates(),
        listMenus(),
        listMenuStates(),
        listPages(),
        listPageStates(),
        listPageTypes(),
        listBlockTypes(),
      ]);

      const slotPage = paginate(slots, 50, 0);
      const pagePage = paginate(pagesInTreeOrder(pages, pageTypes), 25, 0);

      return okResult({
        site: {
          name: SITE_NAME,
          url: process.env.SITE_APP_URL ?? null,
        },
        identity: actor ? { email: actor.email, role: actor.role } : null,
        slots: slotPage.items.map((slot) => ({
          name: slot.name,
          label: slot.label,
          blockType: slot.blockName,
          state: slotStates.get(slot.id)?.kind ?? "never",
          removed: slot.removedAt !== null,
        })),
        slotCount: slotPage.total,
        // Every menu the site declares, in its order. A menu has no preview.
        menus: menus.map((menu) => ({
          name: menu.name,
          label: menu.label,
          depth: menu.depth,
          max: menu.maxItems,
          descriptions: menu.descriptions,
          state: menuStates.get(menu.id)?.kind ?? "never",
          removed: menu.removedAt !== null,
        })),
        // In the Pages screen's order; `parent` is the URL a page sits under.
        pages: pagePage.items.map(({ page, parent }) => ({
          id: page.id,
          url: page.url,
          title: page.title,
          pageType: page.pageType,
          parent,
          state: pageStates.get(page.id)?.kind ?? "never",
        })),
        pageCount: pagePage.total,
        pageTypes: pageTypes.map((pageType) => ({
          name: pageType.name,
          label: pageType.label,
          allowedBlocks: pageType.allowedBlocks,
          requiredBlocks: pageType.requiredBlocks,
          // Which page types may sit under it, and their order; null when
          // any may.
          children: pageType.children,
        })),
        blockTypes: blockTypes.map((blockType) => blockType.name),
      });
    },
  );

  server.registerTool(
    "get_profile",
    {
      title: "Get profile",
      description:
        "Return the CMS user this connection acts as. Used by clients to label and de-duplicate connections.",
      inputSchema: z.object({}),
      outputSchema: z
        .object({
          id: z.string().min(1),
          name: z.string().optional(),
          email: z.string().optional(),
          nickname: z.string().optional(),
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      _meta: { "openai/profile": true },
    },
    async () => {
      if (!actor) {
        return errorResult(
          "This connection has no identity. Set MCP_DEV_IDENTITY_EMAIL to a cms_identities email.",
        );
      }
      return okResult({
        id: actor.id,
        email: actor.email,
        nickname: actor.email,
      });
    },
  );

  server.registerTool(
    "list_slots",
    {
      title: "List slots",
      description:
        "List the slots (shared content) the site declared, in its order, with whether each is live, has a draft, or was never published. A slot belongs to no page: the site may show it anywhere, or use it outside a page (an email, an error message).",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(50),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ limit, offset }) => {
      const [slots, states] = await Promise.all([
        listSlots(),
        listSlotStates(),
      ]);
      const result = paginate(slots, limit, offset);

      return okResult({
        slots: result.items.map((slot) => ({
          id: slot.id,
          name: slot.name,
          label: slot.label,
          blockType: slot.blockName,
          state: states.get(slot.id)?.kind ?? "never",
          removed: slot.removedAt !== null,
        })),
        total: result.total,
      });
    },
  );

  server.registerTool(
    "get_slot",
    {
      title: "Get slot",
      description:
        "Read one slot: its current draft, the block's field tree, the revision the draft is based on, and the published content. Use the returned baseRevisionId when saving.",
      inputSchema: z.object({
        slot: z
          .string()
          .min(1)
          .describe("Slot name, e.g. home.hero, or its id."),
        includeSchema: z
          .boolean()
          .default(false)
          .describe(
            "Include the block's published JSON Schema. Usually unnecessary: fields describes every control.",
          ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ slot: handle, includeSchema }) => {
      const slot = await findSlot(handle);
      if (!slot) {
        return errorResult(`No slot named "${handle}".`, {
          reason: "not-found",
        });
      }

      const blockType = await getBlockTypeByName(slot.blockName);
      if (!blockType) {
        return errorResult(
          `Slot "${slot.name}" uses block "${slot.blockName}", which the site has not published.`,
          { reason: "not-found" },
        );
      }

      const latest = await getLatestRevision("slot", slot.id);
      const published =
        slot.publishedRevisionId && slot.publishedRevisionId !== latest?.id
          ? await getRevisionById(slot.publishedRevisionId)
          : latest;

      return okResult({
        slot: {
          id: slot.id,
          name: slot.name,
          label: slot.label,
          help: slot.help,
          blockType: slot.blockName,
          state: stateOf(slot.publishedRevisionId, latest),
          baseRevisionId: latest?.id ?? null,
          publishedRevisionId: slot.publishedRevisionId,
          lastSavedAt: iso(latest?.createdAt),
          removed: slot.removedAt !== null,
        },
        fields: blockType.fields,
        draft: latest?.content ?? null,
        published: published?.content ?? null,
        ...(includeSchema ? { jsonSchema: blockType.jsonSchema } : {}),
      });
    },
  );

  server.registerTool(
    "list_menus",
    {
      title: "List menus",
      description:
        "List the menus the site declared (its header, its footer, and so on), in its order: each one's name, label, how many levels deep it may go (depth), the most items it may hold across every level (max, null for no cap), and whether it is live, has a draft, or was never published. Menus have no preview.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      const [menus, states] = await Promise.all([
        listMenus(),
        listMenuStates(),
      ]);
      return okResult({
        menus: menus.map((menu) => ({
          id: menu.id,
          name: menu.name,
          label: menu.label,
          depth: menu.depth,
          max: menu.maxItems,
          descriptions: menu.descriptions,
          state: states.get(menu.id)?.kind ?? "never",
          removed: menu.removedAt !== null,
        })),
      });
    },
  );

  server.registerTool(
    "get_menu",
    {
      title: "Get menu",
      description:
        'Read one menu by name: its definition (depth, max and descriptions), the draft items, the published items, and the baseRevisionId to save with. Items are a tree: {label?, description?, link?, children?}. A link is {type: "page", pageId, newTab?}, {type: "file", fileId, newTab?} (a PDF from list_files) or {type: "url", url, newTab?}; a page link without a label shows the page\'s title on the site and a file link the file\'s name, a URL link needs a label, and an item without a link is a label-only heading over its children. On a menu whose definition has descriptions: true, an item may also carry description: a short line the site shows with the item\'s label. Menus have no preview.',
      inputSchema: z.object({
        menu: z.string().min(1).describe("Menu name, e.g. header."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ menu: name }) => {
      const menu = await getMenuByName(name);
      if (!menu) {
        return errorResult(`No menu named "${name}".`, {
          reason: "not-found",
        });
      }

      const latest = await getLatestRevision("menu", menu.id);
      const published =
        menu.publishedRevisionId && menu.publishedRevisionId !== latest?.id
          ? await getRevisionById(menu.publishedRevisionId)
          : latest;

      return okResult({
        menu: {
          id: menu.id,
          name: menu.name,
          label: menu.label,
          help: menu.help,
          depth: menu.depth,
          max: menu.maxItems,
          descriptions: menu.descriptions,
          state: stateOf(menu.publishedRevisionId, latest),
          baseRevisionId: latest?.id ?? null,
          publishedRevisionId: menu.publishedRevisionId,
          lastSavedAt: iso(latest?.createdAt),
          removed: menu.removedAt !== null,
        },
        draft: latest ? (latest.content.items ?? []) : null,
        published:
          menu.publishedRevisionId && published
            ? (published.content.items ?? [])
            : null,
      });
    },
  );

  server.registerTool(
    "list_pages",
    {
      title: "List pages",
      description:
        "List the pages editors created in the CMS, in the Pages screen's order: each page followed by the pages under it. A page sits under the nearest page its URL starts with (`parent`), and `position` is its place in a manual order (null until it has been moved). Each has its URL and whether it is live or has an unpublished draft.",
      inputSchema: z.object({
        pageType: z.string().optional(),
        under: z
          .string()
          .optional()
          .describe("Only the pages below this URL, at any depth, e.g. /blog."),
        limit: z.number().int().min(1).max(100).default(25),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ pageType, under, limit, offset }) => {
      const [pages, states, pageTypes] = await Promise.all([
        listPages(),
        listPageStates(),
        listPageTypes(),
      ]);
      const prefix = under ? `${under.replace(/\/+$/, "")}/` : null;
      const filtered = pagesInTreeOrder(pages, pageTypes).filter(
        ({ page }) =>
          (!pageType || page.pageType === pageType) &&
          (!prefix || page.url.startsWith(prefix)),
      );
      const result = paginate(filtered, limit, offset);

      return okResult({
        pages: result.items.map(({ page, parent }) => ({
          id: page.id,
          url: page.url,
          title: page.title,
          pageType: page.pageType,
          parent,
          position: page.position,
          state: states.get(page.id)?.kind ?? "never",
        })),
        total: result.total,
      });
    },
  );

  server.registerTool(
    "get_page",
    {
      title: "Get page",
      description:
        "Read one page: its draft settings (and, under `live`, the ones the site shows now), its page type's rules, the field tree of every block it contains, the draft blocks, and the published blocks. Use the returned baseRevisionId when saving.",
      inputSchema: z.object({
        id: z.string().optional().describe("Page id."),
        url: z.string().optional().describe("Page URL, e.g. /pricing."),
        includeSchema: z
          .boolean()
          .default(false)
          .describe("Include each block's published JSON Schema."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ id, url, includeSchema }) => {
      if (!id && !url) {
        return errorResult("Pass either id or url.", { reason: "invalid" });
      }
      const page = await findPage({ id, url });
      if (!page) {
        return errorResult(`No page for ${id ?? url}.`, {
          reason: "not-found",
        });
      }

      const latest = await getLatestRevision("page", page.id);
      const draftPage = withDraftSettings(page, latest);
      const pageType = await getPageTypeByName(draftPage.pageType);
      if (!pageType) {
        return errorResult(
          `Page "${page.url}" uses page type "${draftPage.pageType}", which the site has not published.`,
          { reason: "not-found" },
        );
      }

      const published =
        page.publishedRevisionId && page.publishedRevisionId !== latest?.id
          ? await getRevisionById(page.publishedRevisionId)
          : latest;

      const draft = latest ? asPageContent(latest.content) : { blocks: [] };
      const types = new Set(draft.blocks.map((block) => block.type));
      for (const block of published
        ? asPageContent(published.content).blocks
        : []) {
        types.add(block.type);
      }

      const blocks = await Promise.all(
        [...types].map(async (type) => {
          const blockType = await getBlockTypeByName(type);
          if (!blockType) return { type, missing: true };
          return {
            type,
            fields: blockType.fields,
            removed: blockType.removedAt !== null,
            ...(includeSchema ? { jsonSchema: blockType.jsonSchema } : {}),
          };
        }),
      );

      return okResult({
        page: {
          id: page.id,
          url: page.url,
          /** An address change saved for Publish; `url` is still live. */
          draftUrl: page.draftUrl,
          title: draftPage.title,
          pageType: draftPage.pageType,
          seoDescription: draftPage.seoDescription,
          socialImageId: draftPage.socialImageId,
          /** What the site shows now; the settings above wait for Publish. */
          live: page.publishedRevisionId
            ? {
                title: page.title,
                pageType: page.pageType,
                seoDescription: page.seoDescription,
                socialImageId: page.socialImageId,
              }
            : null,
          state: stateOf(page.publishedRevisionId, latest),
          baseRevisionId: latest?.id ?? null,
          publishedRevisionId: page.publishedRevisionId,
          lastSavedAt: iso(latest?.createdAt),
        },
        pageType: {
          name: pageType.name,
          label: pageType.label,
          help: pageType.help,
          allowedBlocks: pageType.allowedBlocks,
          requiredBlocks: pageType.requiredBlocks,
          limits: pageType.limits,
          // Which page types may be created under this page, and their order.
          children: pageType.children,
          // The page's own typed fields, saved under `fields` with save_page.
          fields: pageType.fields,
        },
        blocks,
        draft: latest?.content ?? null,
        published: published?.content ?? null,
      });
    },
  );

  server.registerTool(
    "list_revisions",
    {
      title: "List revisions",
      description:
        "List a page's, slot's or menu's saved revisions, newest first, with author and whether each is live. Use the id with publish_page/publish_slot/publish_menu to publish an older revision.",
      inputSchema: z.object({
        target: z.enum(["slot", "page", "menu"]),
        handle: z
          .string()
          .min(1)
          .describe("Slot name/id, a page id or URL, or a menu name."),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ target, handle, limit }) => {
      const subject = await resolveTarget(target, handle);
      if (!subject) {
        return errorResult(`No ${target} for "${handle}".`, {
          reason: "not-found",
        });
      }

      const history =
        target === "slot"
          ? await listSlotHistory(subject as SlotRecord)
          : target === "menu"
            ? await listMenuHistory(subject as MenuRecord)
            : await listPageHistory(subject as PageRecord);
      const shown = history.revisions.slice(0, limit);

      return okResult({
        revisions: shown.map((revision) => ({
          id: revision.id,
          createdAt: iso(revision.createdAt),
          authorEmail: revision.authorEmail,
          isPublished: revision.isPublished,
          isLatest: revision.isLatest,
        })),
        hasOlder: history.hasOlder || history.revisions.length > limit,
      });
    },
  );

  server.registerTool(
    "get_revision",
    {
      title: "Get revision",
      description:
        "Read one revision's stored content by id, for inspecting an older draft before publishing it.",
      inputSchema: z.object({ revisionId: z.string().uuid() }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ revisionId }) => {
      const revision = await getRevisionById(revisionId);
      if (!revision) {
        return errorResult(`No revision ${revisionId}.`, {
          reason: "not-found",
        });
      }
      return okResult({
        id: revision.id,
        targetType: revision.targetType,
        targetId: revision.targetId,
        createdAt: iso(revision.createdAt),
        content: revision.content,
      });
    },
  );

  server.registerTool(
    "list_media",
    {
      title: "List media",
      description:
        "List the image library, newest first. Use an image's id in an image field as {mediaId, alt?}.",
      inputSchema: z.object({
        query: z.string().optional().describe("Filter by alt text."),
        limit: z.number().int().min(1).max(100).default(25),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ query, limit, offset }) => {
      const all = await listMedia();
      const needle = query?.trim().toLowerCase();
      const filtered = needle
        ? all.filter((item) => item.alt.toLowerCase().includes(needle))
        : all;
      const result = paginate(filtered, limit, offset);

      return okResult({
        media: result.items.map((item) => {
          const widest = [...item.variants].sort(
            (a, b) => b.width - a.width,
          )[0];
          return {
            id: item.id,
            alt: item.alt,
            width: item.width,
            height: item.height,
            createdAt: iso(item.createdAt),
            url: widest?.webpUrl ?? null,
          };
        }),
        total: result.total,
      });
    },
  );

  server.registerTool(
    "get_preview_url",
    {
      title: "Get preview URL",
      description:
        "Mint a 30-minute preview link that renders the current draft of a page on the real site. Show it to the person instead of publishing. Slots (shared content), menus and records have no preview: none of them belongs to one page, so the site may show them anywhere.",
      inputSchema: z.object({
        target: z.enum(["slot", "page"]),
        handle: z
          .string()
          .min(1)
          .describe("Slot name/id, or a page id or URL."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ target, handle }) => {
      if (target === "slot") {
        return errorResult(
          "Slots have no preview: shared content belongs to no page, so there is no one place to show its draft. Publish it, or check it where the site shows it.",
          { reason: "invalid" },
        );
      }
      const subject = await resolveTarget(target, handle);
      if (!subject) {
        return errorResult(`No ${target} for "${handle}".`, {
          reason: "not-found",
        });
      }

      const path = (subject as PageRecord).url;
      const token = await createPreviewToken({
        subjectType: target,
        subjectId: subject.id,
        createdBy: actor?.id ?? null,
      });
      const url = buildPreviewUrl({
        baseUrl: process.env.SITE_APP_URL,
        path,
        rawToken: token.rawToken,
      });

      if (!url) {
        return errorResult(
          "Could not build a preview URL: SITE_APP_URL is not a valid http(s) origin.",
          { reason: "invalid" },
        );
      }

      return okResult({
        url,
        path,
        subjectType: target,
        expiresAt: iso(token.expiresAt),
      });
    },
  );
};
