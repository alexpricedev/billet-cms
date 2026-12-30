import { narrowImagesSentence } from "@shared/image-guidance";
import type { BunRequest } from "bun";
import type { FieldError } from "../../components/cms/field-control";
import type { PickerImage } from "../../components/cms/image-picker";
import { getSessionContext, requireAuth } from "../../middleware/auth";
import { checkCsrf, isRecoverableCsrfFailure } from "../../middleware/csrf";
import {
  asPageContent,
  type BlockTypeRecord,
  buildPageTree,
  createPage,
  deletePage,
  type FieldIssue,
  findUnavailableBlocks,
  getLatestRevision,
  getPageById,
  getPageTypeByName,
  getPageUsage,
  getRevisionById,
  groupPages,
  listBlockTypes,
  listPageOptions,
  listPageRedirects,
  listPageStates,
  listPages,
  listPageTypes,
  listRedirects,
  listSections,
  loadRecordOptions,
  movePage,
  type PageContent,
  type PageRecord,
  type PageSettingsInput,
  type PageTypeRecord,
  type RevisionConflict,
  resolveWritablePageType,
  savePage,
  withDraftSettings,
} from "../../services/content";
import { blockStates } from "../../services/content/draft-changes";
import { createCsrfToken } from "../../services/csrf";
import { listFileOptions } from "../../services/files";
import { getMediaById, listPickerImages } from "../../services/media";
import type { SessionContext } from "../../services/sessions";
import { siteOrigin } from "../../services/sign-in";
import { pickerOptionJson } from "../../templates/cms/media";
import { PageDeleteConfirm } from "../../templates/cms/page-delete";
import {
  type EditorPanel,
  NewPageForm,
  PageForm,
  PageUnavailable,
} from "../../templates/cms/page-form";
import { PagesList, pagesHref, pagesView } from "../../templates/cms/pages";
import { render404 } from "../../utils/errors";
import { redirect, render } from "../../utils/response";
import {
  contentParseMessage,
  nonEmpty,
  parseContent,
  UUID_PATTERN,
  warningsFrom,
  warningsParam,
} from "./params";
import { previewRedirect } from "./preview";
import { loadVideoLibrary } from "./video-library";

/**
 * A one-line outcome shown above a page form after a save, publish or restore.
 * Redirects carry the state in the query so a refresh repeats the notice rather
 * than the action.
 */
export interface Notice {
  kind: "success" | "warning";
  message: string;
  /** A second line, e.g. how many empty blocks the save removed. */
  detail?: string;
}

/**
 * The notice for a page GET, with the redirect a Publish left behind when
 * `moved` names a path that really redirects to this page. Only a publish
 * applies an address change, so a save never carries the sentence. The param is
 * untrusted, so anything else is the plain notice.
 */
export const savedNotice = async (
  params: URLSearchParams,
  pageId: string,
): Promise<Notice | null> => {
  const notice = pageNotice(params);
  if (!notice) return notice;
  const moved = params.get("moved");
  const redirectsHere =
    moved &&
    /^\/[^/]/.test(moved) &&
    (await listPageRedirects(pageId)).includes(moved)
      ? moved
      : null;
  if (params.get("published") === "1" && redirectsHere) {
    return { ...notice, detail: `${redirectsHere} now redirects here.` };
  }
  // The removed-blocks sentence belongs to a save, not to any other notice.
  if (params.get("saved") !== "1") return notice;
  const dropped = droppedSentence(droppedBlocksFrom(params.get("dropped")));
  return dropped ? { ...notice, detail: dropped } : notice;
};

/** Which half of the editor a phone was showing, from the form or the URL. */
const panelFrom = (value: FormDataEntryValue | null): EditorPanel =>
  value === "settings" ? "settings" : "content";

const MAX_OPEN = 200;

/**
 * The blocks the editor had open, from a comma list. It makes the same trip as
 * the dropped blocks below, so both ends read it strictly. "none" means every
 * block was folded; no list at all leaves the choice to the template.
 */
const openBlocksFrom = (
  value: FormDataEntryValue | null,
): number[] | undefined =>
  typeof value === "string" && value !== ""
    ? value
        .split(",")
        .filter((index) => /^\d{1,4}$/.test(index))
        .slice(0, MAX_OPEN)
        .map(Number)
    : undefined;

const BLOCK_TYPE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DROPPED = 50;

/**
 * The types of empty blocks the client left out of a save, from a comma list.
 * It arrives in a form field and again in the redirect's query string, so both
 * ends read it strictly: bad entries are ignored and the count is capped.
 */
const droppedBlocksFrom = (value: FormDataEntryValue | null): string[] => {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .filter((type) => BLOCK_TYPE.test(type))
    .slice(0, MAX_DROPPED);
};

/** "2 empty blocks were removed.", naming the type when they all share one. */
const droppedSentence = (types: string[]): string | null => {
  if (types.length === 0) return null;
  const same = types.every((type) => type === types[0]);
  const noun = same ? `${types[0]} block` : "block";
  if (types.length === 1) return `1 empty ${noun} was removed.`;
  return `${types.length} empty ${noun}s were removed.`;
};

export const pageNotice = (params: URLSearchParams): Notice | null => {
  // As on a slot: a save or publish that carried a narrow-image warning says
  // both what happened and what wants the editor's eye (part 10).
  const narrow = warningsFrom(params);
  if (params.get("saved") === "1") {
    return narrow > 0
      ? {
          kind: "warning",
          message: `Draft saved. ${narrowImagesSentence(narrow)}`,
        }
      : { kind: "success", message: "Draft saved." };
  }
  if (params.get("published") === "1") {
    const message = "Page published.";
    return narrow > 0
      ? {
          kind: "warning",
          message: `${message} ${narrowImagesSentence(narrow)}`,
        }
      : { kind: "success", message };
  }
  if (params.get("discarded") === "1") {
    return {
      kind: "success",
      message: "Draft discarded. This is the version that is live.",
    };
  }
  if (params.get("discard") === "none") {
    return { kind: "warning", message: "There was no draft to discard." };
  }
  if (params.get("restored") === "1") {
    // Untrusted, like `moved`: only a path this app could have stored is named.
    const dropped = params.get("dropped");
    const droppedUrl = dropped && /^\/[^/]/.test(dropped) ? dropped : null;
    return {
      kind: "success",
      message: "Restored as a new draft. Publish to make it live.",
      ...(droppedUrl
        ? { detail: `The pending URL change to ${droppedUrl} was discarded.` }
        : {}),
    };
  }
  if (params.get("deleted") === "1") {
    return { kind: "success", message: "Page deleted." };
  }
  if (params.get("publish") === "empty") {
    return { kind: "warning", message: "There is no draft to publish yet." };
  }
  if (params.get("publish") === "stale") {
    return {
      kind: "warning",
      message:
        "Someone saved a newer draft while this page was open, so nothing was published. Reload the page to see and publish the newest version.",
    };
  }
  if (params.get("preview") === "failed") {
    return {
      kind: "warning",
      message:
        "Preview couldn't start: the CMS couldn't create a preview link. Try again.",
    };
  }
  return null;
};

const SETTINGS_FIELDS = new Set([
  "pageType",
  "url",
  "title",
  "seoDescription",
  "socialImageId",
]);

/**
 * The upload a picker's closed field shows.
 *
 * The page row carries only the media id, so the editor form reads the row back
 * for the alt and the dimensions and picks the same thumbnail rendition the
 * library grid uses. A deleted or unreadable id yields null, which the picker
 * draws as its placeholder rather than a broken image.
 */
const pickerImageFor = async (
  mediaId: string | null,
): Promise<PickerImage | null> => {
  if (!mediaId || !UUID_PATTERN.test(mediaId)) return null;
  const media = await getMediaById(mediaId);
  return media ? pickerOptionJson(media) : null;
};

/**
 * A page as its newest draft has it, with that draft: what the editor edits.
 *
 * A draft can name a page type a deploy has since removed, which has no editor.
 * The page keeps its live type then, so the draft can still be opened, saved
 * and discarded.
 */
export const getDraftPage = async (id: string) => {
  const page = await getPageById(id);
  if (!page) return null;
  const latest = await getLatestRevision("page", page.id);
  const draft = withDraftSettings(page, latest);
  const usable =
    draft.pageType === page.pageType ||
    (await resolveWritablePageType(draft.pageType)) !== null;
  return {
    page: usable ? draft : { ...draft, pageType: page.pageType },
    latest,
  };
};

/** The blocks' own name for a block, with the block-type label when one exists. */
const blockTypeMap = (
  blockTypes: BlockTypeRecord[],
): Map<string, BlockTypeRecord> =>
  new Map(blockTypes.map((blockType) => [blockType.name, blockType]));

/** Split content issues into a per-block map and a flat list for the summary. */
const blockErrors = (
  issues: FieldIssue[],
): {
  byBlock: Map<number, Map<string, FieldError[]>>;
  alerts: Map<number, string>;
  list: FieldIssue[];
} => {
  const byBlock = new Map<number, Map<string, FieldError[]>>();
  const alerts = new Map<number, string>();
  const list: FieldIssue[] = [];

  for (const issue of issues) {
    const whole = /^blocks\.(\d+)$/.exec(issue.path);
    if (whole) {
      // A whole-block issue (the hero-first rule, the rich-text nesting bound)
      // has no field to mark, so it goes on the block itself as an alert. The
      // banner still lists it, and links to the block (review round 2, #67 f11).
      alerts.set(Number(whole[1]), issue.message);
      list.push(issue);
      continue;
    }
    const match = /^blocks\.(\d+)\.(.+)$/.exec(issue.path);
    if (!match) {
      // A limit issue's path is just `blocks`; it belongs in the summary.
      list.push(issue);
      continue;
    }
    const index = Number(match[1]);
    const field = match[2];
    // A control is looked up by its own field name, so a nested issue
    // (`link.pageId`) is keyed under the top-level field (`link`) that owns the
    // control the message belongs beside (review round 1).
    const group = field.split(".")[0];
    const fields = byBlock.get(index) ?? new Map<string, FieldError[]>();
    const errors = fields.get(group) ?? [];
    errors.push({ path: field, message: issue.message });
    fields.set(group, errors);
    byBlock.set(index, fields);
    list.push(issue);
  }

  return { byBlock, alerts, list };
};

interface FormExtras {
  errors?: FieldIssue[];
  conflict?: RevisionConflict | null;
  notice?: Notice | null;
  /**
   * The settings the editor typed, when a save failed. Without it the form
   * re-renders the stored settings and silently discards their input (review
   * round 1).
   */
  settings?: PageSettingsInput & { pageType: string };
  /**
   * Flagged blocks the editor removed, so a re-render after a failed save keeps
   * the removal instead of resurrecting the block on the next save (review
   * round 2).
   */
  removed?: number[];
  /** The blocks the editor had open, so a save comes back to them. */
  openBlocks?: number[];
  /** The half of the editor a phone was showing. */
  panel?: EditorPanel;
  /** True when the errors came from a refused publish, not a save. */
  refusedPublish?: boolean;
}

/**
 * Render a page's editor.
 *
 * Shared by the GET and by every POST outcome that re-renders rather than
 * redirects, so a validation failure, a conflict and an expired page all show
 * the same controls around the same content and the same inline errors.
 *
 * `page` carries the draft's settings (`getDraftPage`), as the content does.
 */
export const renderPageForm = async (
  ctx: SessionContext,
  page: PageRecord,
  pageType: PageTypeRecord | null,
  pageContent: PageContent,
  baseRevisionId: string | null,
  extras: FormExtras = {},
): Promise<Response> => {
  const content = pageContent.blocks;
  const sessionId = ctx.sessionId as string;
  const user = ctx.user as NonNullable<SessionContext["user"]>;

  // A refused save re-renders the settings the editor typed (`extras.settings`);
  // the picker's closed field has to show that same choice, not the stored row,
  // or the thumbnail and the hidden input would disagree about the image.
  const socialImageId = extras.settings
    ? (extras.settings.socialImageId ?? null)
    : page.socialImageId;

  const [
    blockTypes,
    pageTypes,
    pages,
    files,
    pickerMedia,
    latest,
    socialImage,
  ] = await Promise.all([
    listBlockTypes(),
    listPageTypes(),
    listPageOptions(),
    listFileOptions(),
    listPickerImages(pageContent),
    getLatestRevision("page", page.id),
    pickerImageFor(socialImageId),
  ]);

  // Each image field draws its closed picker from the upload the stored content
  // names. A map rather than a per-field read: a gallery's rows share one read,
  // and an id whose upload is gone simply has no entry.
  const pickerImages = new Map(
    pickerMedia.map((media) => [media.id, pickerOptionJson(media)]),
  );

  // The status line says when the live revision was saved. A publish moves
  // `published_revision_id`, so the time has to be read from the revision.
  const published = page.publishedRevisionId
    ? await getRevisionById(page.publishedRevisionId)
    : null;

  const navCsrfToken = await createCsrfToken(sessionId, "POST", "/auth/logout");

  if (!pageType) {
    return render(
      <PageUnavailable user={user} page={page} navCsrfToken={navCsrfToken} />,
    );
  }

  const [
    formCsrfToken,
    publishCsrfToken,
    discardCsrfToken,
    previewCsrfToken,
    uploadCsrfToken,
  ] = await Promise.all([
    createCsrfToken(sessionId, "POST", `/cms/pages/${page.id}`),
    createCsrfToken(sessionId, "POST", `/cms/pages/${page.id}/publish`),
    createCsrfToken(sessionId, "POST", `/cms/pages/${page.id}/discard`),
    createCsrfToken(sessionId, "POST", `/cms/pages/${page.id}/preview`),
    // The picker's drop zone posts to the media upload route, which is a
    // different path from the save — a token for the page path would 403.
    createCsrfToken(sessionId, "POST", "/cms/media"),
  ]);

  const issues = extras.errors ?? [];
  const settingsIssues = issues.filter((issue) =>
    SETTINGS_FIELDS.has(issue.path),
  );
  const contentIssues = issues.filter(
    (issue) => !SETTINGS_FIELDS.has(issue.path),
  );
  const { byBlock, alerts, list } = blockErrors(contentIssues);

  // A page field's issue (`fields.price`) is marked beside its control in the
  // Details section, keyed by the top-level field that owns the control.
  const pageFieldErrors = new Map<string, FieldError[]>();
  for (const issue of contentIssues) {
    const match = /^fields\.(.+)$/.exec(issue.path);
    if (!match) continue;
    const name = match[1].split(".")[0];
    const errors = pageFieldErrors.get(name) ?? [];
    errors.push({ path: match[1], message: issue.message });
    pageFieldErrors.set(name, errors);
  }

  // The records every `ref` the form can show offers: the page's own fields
  // and every block type the page type allows, so a block added in the
  // browser has its options too.
  const allowed = new Set(pageType.allowedBlocks);
  const formFields = [
    ...pageType.fields,
    ...blockTypes
      .filter((blockType) => allowed.has(blockType.name))
      .flatMap((blockType) => blockType.fields),
  ];
  const [refOptions, videoLibrary] = await Promise.all([
    loadRecordOptions(formFields),
    loadVideoLibrary(sessionId, formFields),
  ]);

  const settingsErrors = new Map<string, FieldError[]>();
  for (const issue of settingsIssues) {
    const list = settingsErrors.get(issue.path) ?? [];
    list.push({ path: issue.path, message: issue.message });
    settingsErrors.set(issue.path, list);
  }

  // A phone shows one half at a time, so a refusal opens the half to fix.
  const refusedPanel: EditorPanel | undefined =
    contentIssues.length > 0
      ? "content"
      : settingsErrors.size > 0
        ? "settings"
        : undefined;

  return render(
    <PageForm
      user={user}
      formCsrfToken={formCsrfToken}
      publishCsrfToken={publishCsrfToken}
      discardCsrfToken={discardCsrfToken}
      previewCsrfToken={previewCsrfToken}
      navCsrfToken={navCsrfToken}
      page={page}
      pageTypes={pageTypes}
      pageType={pageType}
      blockTypes={blockTypes}
      content={content}
      pageFields={
        pageType.fields.length > 0 || pageContent.fields
          ? (pageContent.fields ?? {})
          : undefined
      }
      pageFieldErrors={pageFieldErrors}
      refOptions={refOptions}
      unavailable={findUnavailableBlocks(
        pageType,
        content,
        blockTypeMap(blockTypes),
      )}
      baseRevisionId={baseRevisionId}
      removed={extras.removed ?? []}
      latestRevisionId={latest?.id ?? null}
      latestRevisionAt={latest?.createdAt ?? null}
      publishedRevisionId={page.publishedRevisionId}
      publishedRevisionAt={published?.createdAt ?? null}
      pages={pages}
      files={files}
      pickerImages={pickerImages}
      videoLibrary={videoLibrary}
      socialImage={socialImage}
      uploadCsrfToken={uploadCsrfToken}
      settingsErrors={settingsErrors}
      blockErrors={byBlock}
      blockAlerts={alerts}
      contentIssues={list}
      conflict={extras.conflict ?? null}
      refusedPublish={extras.refusedPublish ?? false}
      notice={extras.notice ?? null}
      values={extras.settings}
      blockStates={
        published
          ? blockStates(asPageContent(published.content).blocks, content)
          : undefined
      }
      openBlocks={extras.openBlocks}
      panel={refusedPanel ?? extras.panel}
      siteHost={siteOrigin()?.replace(/^https?:\/\//, "")}
    />,
  );
};

/**
 * Render the create-a-page form.
 *
 * Shared by the GET and by both POST outcomes that re-render rather than
 * redirect — no page type chosen, and settings that didn't validate — so all
 * three mint fresh CSRF tokens around the same values and the same errors.
 * A blank page type defaults to the first published one, which is what the GET
 * preselects.
 */
const renderNewPageForm = async (
  ctx: SessionContext,
  values: PageSettingsInput & { pageType: string },
  errors?: readonly { path: string; message: string }[],
  parent: PageRecord | null = null,
): Promise<Response> => {
  const sessionId = ctx.sessionId as string;
  const user = ctx.user as NonNullable<SessionContext["user"]>;

  const allTypes = await listPageTypes();
  // Under a parent whose type names the types it takes, offer only those: the
  // save would refuse the rest. `placementIssue` is still what enforces it.
  const allowed =
    allTypes.find((type) => type.name === parent?.pageType)?.children
      ?.allowed ?? [];
  const pageTypes = allTypes.filter(
    (type) =>
      type.removedAt === null &&
      (allowed.length === 0 || allowed.includes(type.name)),
  );
  const [csrfToken, navCsrfToken, uploadCsrfToken, socialImage] =
    await Promise.all([
      createCsrfToken(sessionId, "POST", "/cms/pages/new"),
      createCsrfToken(sessionId, "POST", "/auth/logout"),
      createCsrfToken(sessionId, "POST", "/cms/media"),
      pickerImageFor(values.socialImageId ?? null),
    ]);

  return render(
    <NewPageForm
      user={user}
      csrfToken={csrfToken}
      navCsrfToken={navCsrfToken}
      pageTypes={pageTypes}
      values={{
        pageType: values.pageType || (pageTypes[0]?.name ?? ""),
        url: values.url,
        title: values.title,
        seoDescription: values.seoDescription ?? "",
        socialImageId: values.socialImageId ?? "",
      }}
      socialImage={socialImage}
      uploadCsrfToken={uploadCsrfToken}
      parent={parent}
      errors={errors?.map((issue) => ({
        path: issue.path,
        message: issue.message,
      }))}
    />,
  );
};

/** The page "Add page here" named, or `null` for a bad or missing id. */
const parentFrom = async (
  value: FormDataEntryValue | null,
): Promise<PageRecord | null> => {
  const id = nonEmpty(value);
  if (!id || !UUID_PATTERN.test(id)) return null;
  return await getPageById(id);
};

/** The content to show when a posted one can't be used: the revision they loaded. */
const baseContent = async (
  baseRevisionId: string | null,
  page: PageRecord,
): Promise<PageContent> => {
  if (!baseRevisionId) return { blocks: [] };
  const revision = await getRevisionById(baseRevisionId);
  if (!revision) return { blocks: [] };
  if (revision.targetType !== "page" || revision.targetId !== page.id)
    return { blocks: [] };
  return asPageContent(revision.content);
};

/** The settings fields, as the form sends them. */
const settingsFrom = (formData: FormData) => ({
  pageType: nonEmpty(formData.get("pageType")) ?? "",
  url: nonEmpty(formData.get("url")) ?? "",
  title: nonEmpty(formData.get("title")) ?? "",
  seoDescription: nonEmpty(formData.get("seoDescription")),
  socialImageId: nonEmpty(formData.get("socialImageId")),
});

/**
 * The flagged blocks the editor removed, by base-revision index.
 *
 * The client writes the indices into `removed_blocks` as each flagged block's
 * Remove control is pressed; a form the editor never touched sends an empty
 * value. Bad entries are dropped rather than failing the save.
 */
const removedBlocksFrom = (value: FormDataEntryValue | null): number[] => {
  if (typeof value !== "string" || value.trim() === "") return [];
  const indexes: number[] = [];
  for (const part of value.split(",")) {
    const index = Number.parseInt(part.trim(), 10);
    if (Number.isSafeInteger(index) && index >= 0) indexes.push(index);
  }
  return indexes;
};

export const pages = {
  /** The list of pages and the redirects URL changes have left. */
  async index(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const ctx = await getSessionContext(req);
    if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");

    const [pages, pageTypes, sections, redirects, pageStates] =
      await Promise.all([
        listPages(),
        listPageTypes(),
        listSections(),
        listRedirects(),
        listPageStates(),
      ]);

    const [navCsrfToken, moveCsrfToken] = await Promise.all([
      createCsrfToken(ctx.sessionId, "POST", "/auth/logout"),
      createCsrfToken(ctx.sessionId, "POST", "/cms/pages/move"),
    ]);

    const params = new URL(req.url).searchParams;
    const notice = params.get("deleted") === "1" ? "Page deleted." : null;

    return render(
      <PagesList
        user={ctx.user}
        navCsrfToken={navCsrfToken}
        pages={pages}
        groups={groupPages(pages, sections).map((group) => ({
          group,
          tree: buildPageTree(group.pages, pageTypes),
        }))}
        pageTypes={pageTypes}
        pageStates={pageStates}
        redirects={redirects}
        moveCsrfToken={moveCsrfToken}
        view={pagesView(params)}
        notice={notice}
      />,
    );
  },

  /** `POST /cms/pages/move`: one page up or down among its siblings. */
  async move(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: "/cms/pages/move",
    });
    if (!csrf.ok) return csrf.response;

    const formData = await req.formData();
    const pageId = nonEmpty(formData.get("page"));
    const direction = nonEmpty(formData.get("direction"));
    if (
      !pageId ||
      !UUID_PATTERN.test(pageId) ||
      (direction !== "up" && direction !== "down")
    ) {
      return redirect("/cms/pages");
    }
    await movePage(pageId, direction);
    // Back to the same row, still reordering.
    const reorder = nonEmpty(formData.get("reorder"));
    return redirect(`${pagesHref({ reorder })}#page-${pageId}`);
  },

  /** The create page: pick a page type and its starting settings. */
  async newPage(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const ctx = await getSessionContext(req);
    if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");

    const parent = await parentFrom(
      new URL(req.url).searchParams.get("parent"),
    );
    return renderNewPageForm(
      ctx,
      {
        pageType: "",
        url: parent ? `${parent.url === "/" ? "" : parent.url}/` : "",
        title: "",
        seoDescription: "",
        socialImageId: "",
      },
      undefined,
      parent,
    );
  },

  async create(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const ctx = await getSessionContext(req);
    if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: "/cms/pages/new",
    });
    if (!csrf.ok) return csrf.response;

    const formData = await req.formData();
    const settings = settingsFrom(formData);
    const parent = await parentFrom(formData.get("parent"));

    if (settings.pageType === "") {
      return renderNewPageForm(
        ctx,
        settings,
        [{ path: "pageType", message: "Choose a page type." }],
        parent,
      );
    }

    const result = await createPage(settings);
    if (!result.ok) {
      return renderNewPageForm(ctx, settings, result.issues, parent);
    }

    return redirect(`/cms/pages/${result.page.id}`);
  },

  /** One page's editor: settings, blocks, and publishing. */
  async form(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const ctx = await getSessionContext(req);
    if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");

    const pageId = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(pageId)) return render404();

    const draft = await getDraftPage(pageId);
    if (!draft) return render404();
    const { page, latest } = draft;

    const pageType = await getPageTypeByName(page.pageType);
    const content = latest ? asPageContent(latest.content) : { blocks: [] };
    const params = new URL(req.url).searchParams;

    return renderPageForm(
      ctx,
      page,
      pageType?.removedAt ? null : pageType,
      content,
      latest?.id ?? null,
      {
        notice: await savedNotice(params, page.id),
        openBlocks: openBlocksFrom(params.get("open")),
        panel: panelFrom(params.get("panel")),
      },
    );
  },

  /** Save the settings and the content together in one submit. */
  async save(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const ctx = await getSessionContext(req);
    if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");

    const pageId = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(pageId)) return render404();

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/pages/${pageId}`,
    });
    if (!csrf.ok && !isRecoverableCsrfFailure(csrf)) return csrf.response;

    const page = (await getDraftPage(pageId))?.page;
    if (!page) return render404();

    const pageType = await getPageTypeByName(page.pageType);
    if (!pageType || pageType.removedAt) {
      return renderPageForm(ctx, page, null, { blocks: [] }, null);
    }

    const formData = await req.formData();
    const baseRevisionId = nonEmpty(formData.get("base_revision"));
    const removedBlocks = removedBlocksFrom(formData.get("removed_blocks"));
    const submitted = parseContent(formData.get("content"));
    const view = {
      openBlocks: openBlocksFrom(formData.get("open_blocks")),
      panel: panelFrom(formData.get("panel")),
    };

    // The settings the editor typed, captured before any refusal so every
    // re-render below keeps them. Only the stored row names them otherwise, so
    // reading them here is the difference between "save again" and retyping the
    // whole settings half (review follow-up).
    const settings = settingsFrom(formData);
    const pageTypeName =
      settings.pageType === "" ? page.pageType : settings.pageType;
    const typed: PageSettingsInput & { pageType: string } = {
      pageType: pageTypeName,
      url: settings.url,
      title: settings.title,
      seoDescription: settings.seoDescription,
      socialImageId: settings.socialImageId,
    };

    // The page type the editor chose, resolved to one the CMS can render the
    // editor against. Every re-render below — an expired page, unreadable
    // content, or a refused save — builds the blocks from this, not the stored
    // type, so the form matches the type the editor picked (review round 1).
    const formType = (await resolveWritablePageType(pageTypeName)) ?? pageType;

    // The page expired while it was open. Re-render what they posted behind a
    // fresh token instead of a 403 that would lose it.
    if (!csrf.ok) {
      return renderPageForm(
        ctx,
        page,
        formType,
        submitted.ok
          ? asPageContent(submitted.value)
          : await baseContent(baseRevisionId, page),
        baseRevisionId,
        {
          ...view,
          removed: removedBlocks,
          settings: typed,
          errors: [
            {
              path: "(form)",
              message:
                "This page expired while it was open. Your content is shown below — save again to keep it.",
            },
          ],
        },
      );
    }

    if (!submitted.ok) {
      // Nothing usable was posted — a body over the byte cap, or malformed.
      // Fall back to the revision they loaded and say why, rather than
      // silently saving the stored content over their work (review round 2).
      return renderPageForm(
        ctx,
        page,
        formType,
        await baseContent(baseRevisionId, page),
        baseRevisionId,
        {
          ...view,
          removed: removedBlocks,
          settings: typed,
          errors: [
            {
              path: "(content)",
              message: contentParseMessage(submitted.reason),
            },
          ],
        },
      );
    }

    const content = asPageContent(submitted.value);

    // Settings and content are validated together and written in one
    // transaction: an invalid block must not leave the URL renamed or a 301
    // behind.
    const result = await savePage({
      pageId: page.id,
      page,
      settings: typed,
      content,
      baseRevisionId,
      removedBlockIndexes: removedBlocks,
      actorId: ctx.user.id,
    });

    if (!result.ok) {
      // The blocks were checked against the page type the editor chose; render
      // the editor against that type so their work stays in the right shape.
      if (result.reason === "conflict") {
        return renderPageForm(
          ctx,
          page,
          formType,
          content,
          result.newer.revisionId,
          {
            ...view,
            conflict: result.newer,
            settings: typed,
            removed: removedBlocks,
          },
        );
      }
      return renderPageForm(ctx, page, formType, content, baseRevisionId, {
        ...view,
        errors: result.issues,
        settings: typed,
        removed: removedBlocks,
      });
    }

    const dropped = droppedBlocksFrom(formData.get("dropped_blocks"));
    const droppedParam =
      dropped.length > 0
        ? `&dropped=${encodeURIComponent(dropped.join(","))}`
        : "";
    // The editor pressed Preview and was asked to save on the way, so finish
    // what they asked for rather than handing them a form to press it on
    // again. Same tab, not a new one: the save is a navigation, and a
    // `target="_blank"` submitted after one carries no user gesture, so the
    // browser blocks the tab it would open. The banner's "Back to the editor"
    // is the way back, and nothing is lost going there — the draft is saved.
    //
    // Preview opens the live address: a URL change saved with the draft waits
    // for Publish, and a never-published page's save has already made its new
    // address the live one. Dropped blocks are reported on the editor page,
    // which this skips past, so they keep the ordinary save path.
    if (nonEmpty(formData.get("after")) === "preview" && droppedParam === "") {
      return previewRedirect({
        subjectType: "page",
        subjectId: page.id,
        path: result.page.url,
        createdBy: ctx.user.id,
        returnTo: `/cms/pages/${page.id}`,
      });
    }

    const openParam = view.openBlocks
      ? `&open=${view.openBlocks.join(",") || "none"}`
      : "";
    const panelParam = view.panel === "settings" ? "&panel=settings" : "";
    return redirect(
      `/cms/pages/${page.id}?saved=1${droppedParam}${warningsParam(
        result.warnings.length,
      )}${openParam}${panelParam}`,
    );
  },

  /** The confirm step before a page is deleted. */
  async confirmDelete(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const ctx = await getSessionContext(req);
    if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");

    const pageId = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(pageId)) return render404();

    const page = await getPageById(pageId);
    if (!page) return render404();

    const [usage, csrfToken, navCsrfToken] = await Promise.all([
      getPageUsage(page.id),
      createCsrfToken(ctx.sessionId, "POST", `/cms/pages/${page.id}/delete`),
      createCsrfToken(ctx.sessionId, "POST", "/auth/logout"),
    ]);

    return render(
      <PageDeleteConfirm
        user={ctx.user}
        page={page}
        usage={usage}
        csrfToken={csrfToken}
        navCsrfToken={navCsrfToken}
      />,
    );
  },

  async destroy(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const ctx = await getSessionContext(req);
    if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");

    const pageId = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(pageId)) return render404();

    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/pages/${pageId}/delete`,
    });
    if (!csrf.ok) return csrf.response;

    await deletePage(pageId);
    return redirect("/cms/pages?deleted=1");
  },
};
