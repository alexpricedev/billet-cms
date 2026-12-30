import type { BunRequest } from "bun";
import { getSessionContext, requireAuth } from "../../middleware/auth";
import { checkCsrf, isRecoverableCsrfFailure } from "../../middleware/csrf";
import {
  type CollectionRecord,
  deleteRecord,
  discardRecordDraft,
  duplicateRecord,
  type FieldIssue,
  findRemovedFields,
  getCollectionByName,
  getLatestRevision,
  getRecordById,
  getRevisionById,
  listCollectionRecords,
  listCollections,
  loadRecordOptions,
  moveRecord,
  publishRecord,
  type RecordSummary,
  type RevisionConflict,
  saveRecordDraft,
  unpublishRecord,
} from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { listFileOptions } from "../../services/files";
import { listPickerImages } from "../../services/media";
import type { SessionContext } from "../../services/sessions";
import { CollectionsList, RecordsList } from "../../templates/cms/collections";
import { pickerOptionJson } from "../../templates/cms/media";
import { RecordForm } from "../../templates/cms/record-form";
import { render404 } from "../../utils/errors";
import { redirect, render } from "../../utils/response";
import {
  contentParseMessage,
  nonEmpty,
  parseContent,
  UUID_PATTERN,
  warningsParam,
} from "./params";
import { formNotice, type Notice } from "./slot";
import { loadVideoLibrary } from "./video-library";

type SignedIn = SessionContext & {
  user: NonNullable<SessionContext["user"]>;
  sessionId: string;
};

/** The signed-in context, or the redirect that gets there. */
const signedIn = async (req: BunRequest): Promise<SignedIn | Response> => {
  const authRedirect = await requireAuth(req);
  if (authRedirect) return authRedirect;
  const ctx = await getSessionContext(req);
  if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");
  return ctx as SignedIn;
};

const navToken = (ctx: SignedIn): Promise<string> =>
  createCsrfToken(ctx.sessionId, "POST", "/auth/logout");

const listNotice = (params: URLSearchParams): string | null => {
  if (params.get("deleted") === "1") return "Record deleted.";
  return null;
};

const recordNotice = (params: URLSearchParams): Notice | null => {
  if (params.get("duplicated") === "1") {
    return {
      kind: "success",
      message:
        "Duplicated. This is the copy, an unpublished draft: edit it, then publish it when it's ready.",
    };
  }
  if (params.get("unpublished") === "1") {
    return {
      kind: "success",
      message:
        "Unpublished. The site stops showing it within seconds; its drafts are kept.",
    };
  }
  return formNotice(params);
};

interface FormExtras {
  errors?: FieldIssue[];
  conflict?: RevisionConflict | null;
  refusedPublish?: boolean;
  notice?: Notice | null;
}

/** Render a record's form (or a new record's, with `record` null). */
const renderRecordForm = async (
  ctx: SignedIn,
  collection: CollectionRecord,
  record: RecordSummary | null,
  content: Record<string, unknown>,
  baseRevisionId: string | null,
  extras: FormExtras = {},
): Promise<Response> => {
  const latest = record ? await getLatestRevision("record", record.id) : null;
  const published = record?.publishedRevisionId
    ? await getRevisionById(record.publishedRevisionId)
    : null;
  const base =
    baseRevisionId && baseRevisionId !== latest?.id
      ? await getRevisionById(baseRevisionId)
      : latest;
  const baseContent =
    base &&
    record &&
    base.targetType === "record" &&
    base.targetId === record.id
      ? base.content
      : {};
  const removed = findRemovedFields(
    { ...baseContent, ...content },
    collection.fields,
  );
  const declared = new Set(collection.fields.map((field) => field.name));
  const declaredContent = Object.fromEntries(
    Object.entries(content).filter(([key]) => declared.has(key)),
  );

  const path = record
    ? `/cms/records/${record.id}`
    : `/cms/collections/${collection.name}/new`;
  const token = (suffix: string) =>
    createCsrfToken(ctx.sessionId, "POST", `${path}${suffix}`);
  const [save, publish, discard, unpublish, duplicate, del, upload, nav] =
    await Promise.all([
      token(""),
      record ? token("/publish") : undefined,
      record ? token("/discard") : undefined,
      record ? token("/unpublish") : undefined,
      record ? token("/duplicate") : undefined,
      record ? token("/delete") : undefined,
      createCsrfToken(ctx.sessionId, "POST", "/cms/media"),
      navToken(ctx),
    ]);
  const [pickerMedia, refOptions, files, videoLibrary] = await Promise.all([
    listPickerImages(declaredContent),
    loadRecordOptions(collection.fields),
    listFileOptions(),
    loadVideoLibrary(ctx.sessionId, collection.fields),
  ]);

  return render(
    <RecordForm
      user={ctx.user}
      navCsrfToken={nav}
      collection={collection}
      record={record ? { id: record.id, title: record.title } : null}
      tokens={{
        save,
        publish,
        discard,
        unpublish,
        duplicate,
        delete: del,
        upload,
      }}
      content={declaredContent}
      baseRevisionId={baseRevisionId}
      latestRevisionId={latest?.id ?? null}
      latestRevisionAt={latest?.createdAt ?? null}
      publishedRevisionId={record?.publishedRevisionId ?? null}
      publishedRevisionAt={published?.createdAt ?? null}
      removedFieldNames={removed.names}
      pickerImages={
        new Map(pickerMedia.map((media) => [media.id, pickerOptionJson(media)]))
      }
      videoLibrary={videoLibrary}
      refOptions={refOptions}
      files={files}
      errors={extras.errors}
      conflict={extras.conflict ?? null}
      refusedPublish={extras.refusedPublish ?? false}
      notice={extras.notice ?? null}
    />,
  );
};

/** The collection a route names, if it is published and still declared. */
const liveCollection = async (
  name: string,
): Promise<CollectionRecord | null> => {
  const collection = await getCollectionByName(name);
  return collection && !collection.removedAt ? collection : null;
};

/** A record and its collection, from a `/cms/records/:id` route. */
const loadRecord = async (
  req: BunRequest,
): Promise<{ record: RecordSummary; collection: CollectionRecord } | null> => {
  const id = (req.params as { id: string }).id;
  if (!UUID_PATTERN.test(id)) return null;
  const record = await getRecordById(id);
  if (!record) return null;
  const collection = await getCollectionByName(record.collection);
  return collection ? { record, collection } : null;
};

/**
 * Save a posted form: the shared tail of a new record's create and an
 * existing record's save, from the CSRF recovery to the redirect.
 */
const handleSave = async (
  req: BunRequest,
  ctx: SignedIn,
  collection: CollectionRecord,
  record: RecordSummary | null,
  csrfPath: string,
): Promise<Response> => {
  const csrf = await checkCsrf(req, { method: "POST", path: csrfPath });
  if (!csrf.ok && !isRecoverableCsrfFailure(csrf)) return csrf.response;

  const formData = await req.formData();
  const baseRevisionId = nonEmpty(formData.get("base_revision"));
  if (baseRevisionId && !UUID_PATTERN.test(baseRevisionId)) {
    return render404();
  }
  const parsed = parseContent(formData.get("content"));
  const fallback = async () =>
    baseRevisionId
      ? ((await getRevisionById(baseRevisionId))?.content ?? {})
      : {};

  if (!csrf.ok) {
    return renderRecordForm(
      ctx,
      collection,
      record,
      parsed.ok ? parsed.value : await fallback(),
      baseRevisionId,
      {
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
  if (!parsed.ok) {
    return renderRecordForm(
      ctx,
      collection,
      record,
      await fallback(),
      baseRevisionId,
      {
        errors: [
          { path: "(content)", message: contentParseMessage(parsed.reason) },
        ],
      },
    );
  }

  const result = await saveRecordDraft({
    collection,
    recordId: record?.id ?? null,
    content: parsed.value,
    baseRevisionId,
    actorId: ctx.user.id,
  });
  if (!result.ok && result.reason === "invalid") {
    return renderRecordForm(
      ctx,
      collection,
      record,
      parsed.value,
      baseRevisionId,
      { errors: result.issues },
    );
  }
  if (!result.ok) {
    return renderRecordForm(
      ctx,
      collection,
      record,
      parsed.value,
      result.newer.revisionId,
      { conflict: result.newer },
    );
  }

  return redirect(
    `/cms/records/${result.recordId}?saved=1${warningsParam(result.warnings.length)}`,
  );
};

export const collections = {
  /** `/cms/collections`: every collection, with its record count. */
  async index(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const all = await listCollections();
    const counts = new Map<string, number>();
    for (const collection of all) {
      counts.set(
        collection.name,
        (await listCollectionRecords(collection)).length,
      );
    }
    return render(
      <CollectionsList
        user={ctx.user}
        navCsrfToken={await navToken(ctx)}
        collections={all}
        counts={counts}
      />,
    );
  },

  /** `/cms/collections/:name`: one collection's records, searchable. */
  async records(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const name = (req.params as { name: string }).name;
    const collection = await getCollectionByName(name);
    if (!collection) return render404();

    const params = new URL(req.url).searchParams;
    const search = (params.get("q") ?? "").trim().slice(0, 200);
    const [records, moveCsrfToken, nav] = await Promise.all([
      listCollectionRecords(collection, { search }),
      createCsrfToken(
        ctx.sessionId,
        "POST",
        `/cms/collections/${collection.name}/move`,
      ),
      navToken(ctx),
    ]);
    return render(
      <RecordsList
        user={ctx.user}
        navCsrfToken={nav}
        collection={collection}
        records={records}
        search={search}
        moveCsrfToken={moveCsrfToken}
        notice={listNotice(params)}
      />,
    );
  },

  /** `POST /cms/collections/:name/move`: one record up or down. */
  async move(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const name = (req.params as { name: string }).name;
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/collections/${name}/move`,
    });
    if (!csrf.ok) return csrf.response;
    const collection = await liveCollection(name);
    if (!collection) return render404();

    const formData = await req.formData();
    const recordId = nonEmpty(formData.get("record"));
    const direction = nonEmpty(formData.get("direction"));
    if (
      !recordId ||
      !UUID_PATTERN.test(recordId) ||
      (direction !== "up" && direction !== "down")
    ) {
      return redirect(`/cms/collections/${collection.name}`);
    }
    await moveRecord(collection, recordId, direction);
    return redirect(`/cms/collections/${collection.name}`);
  },

  /** `/cms/collections/:name/new`: an empty form; its save creates the record. */
  async newRecord(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const collection = await liveCollection(
      (req.params as { name: string }).name,
    );
    if (!collection) return render404();
    return renderRecordForm(ctx, collection, null, {}, null);
  },

  async create(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const name = (req.params as { name: string }).name;
    const collection = await liveCollection(name);
    if (!collection) return render404();
    return handleSave(
      req,
      ctx,
      collection,
      null,
      `/cms/collections/${collection.name}/new`,
    );
  },
};

export const records = {
  async form(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const loaded = await loadRecord(req);
    if (!loaded) return render404();
    const { record, collection } = loaded;
    if (collection.removedAt) {
      return redirect(`/cms/collections/${collection.name}`);
    }
    const latest = await getLatestRevision("record", record.id);
    return renderRecordForm(
      ctx,
      collection,
      record,
      latest?.content ?? {},
      latest?.id ?? null,
      { notice: recordNotice(new URL(req.url).searchParams) },
    );
  },

  async save(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const loaded = await loadRecord(req);
    if (!loaded || loaded.collection.removedAt) return render404();
    return handleSave(
      req,
      ctx,
      loaded.collection,
      loaded.record,
      `/cms/records/${loaded.record.id}`,
    );
  },

  async publish(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const id = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(id)) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/records/${id}/publish`,
    });
    if (!csrf.ok) return csrf.response;
    const loaded = await loadRecord(req);
    if (!loaded || loaded.collection.removedAt) return render404();
    const { record, collection } = loaded;

    const formData = await req.formData();
    const revisionId = nonEmpty(formData.get("revision"));
    if (revisionId && !UUID_PATTERN.test(revisionId)) {
      return redirect(`/cms/records/${id}?publish=stale`);
    }
    const result = await publishRecord({
      collection,
      recordId: record.id,
      ...(revisionId ? { revisionId, requireLatest: true } : {}),
    });
    if (!result.ok) {
      if (result.reason === "stale") {
        return redirect(`/cms/records/${id}?publish=stale`);
      }
      if (result.reason === "invalid") {
        const revision = revisionId
          ? await getRevisionById(revisionId)
          : await getLatestRevision("record", id);
        return renderRecordForm(
          ctx,
          collection,
          record,
          revision?.content ?? {},
          revision?.id ?? null,
          { errors: result.issues, refusedPublish: true },
        );
      }
      return redirect(`/cms/records/${id}?publish=empty`);
    }
    return redirect(
      `/cms/records/${id}?published=1${warningsParam(result.warnings.length)}`,
    );
  },

  async unpublish(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const id = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(id)) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/records/${id}/unpublish`,
    });
    if (!csrf.ok) return csrf.response;
    const loaded = await loadRecord(req);
    if (!loaded) return render404();
    await unpublishRecord(loaded.record.id);
    return redirect(`/cms/records/${id}?unpublished=1`);
  },

  /** Go back to the live revision, the title the list shows with it. */
  async discard(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const id = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(id)) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/records/${id}/discard`,
    });
    if (!csrf.ok) return csrf.response;
    const loaded = await loadRecord(req);
    if (!loaded) return render404();
    const result = await discardRecordDraft({
      collection: loaded.collection,
      recordId: loaded.record.id,
      actorId: ctx.user.id,
    });
    return redirect(
      `/cms/records/${id}?${result.ok ? "discarded=1" : "discard=none"}`,
    );
  },

  /**
   * Copy the record into a new unpublished one and open the copy. It copies
   * the last saved draft: the button posts the id, not the form, which the
   * confirm step says. A draft that no longer saves cleanly (the collection's
   * fields changed under it) comes back on its own form with the reasons.
   */
  async duplicate(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const id = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(id)) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/records/${id}/duplicate`,
    });
    if (!csrf.ok) return csrf.response;
    const loaded = await loadRecord(req);
    if (!loaded) return render404();
    const result = await duplicateRecord({
      collection: loaded.collection,
      recordId: loaded.record.id,
      actorId: ctx.user.id,
    });
    if (!result.ok) {
      const latest = await getLatestRevision("record", loaded.record.id);
      return renderRecordForm(
        ctx,
        loaded.collection,
        loaded.record,
        latest?.content ?? {},
        latest?.id ?? null,
        {
          errors: [
            {
              path: "(form)",
              message:
                "This record can't be duplicated until its draft saves cleanly. Fix the fields below and save, then duplicate it.",
            },
            ...(result.reason === "invalid" ? result.issues : []),
          ],
        },
      );
    }
    return redirect(`/cms/records/${result.recordId}?duplicated=1`);
  },

  async remove(req: BunRequest): Promise<Response> {
    const ctx = await signedIn(req);
    if (ctx instanceof Response) return ctx;
    const id = (req.params as { id: string }).id;
    if (!UUID_PATTERN.test(id)) return render404();
    const csrf = await checkCsrf(req, {
      method: "POST",
      path: `/cms/records/${id}/delete`,
    });
    if (!csrf.ok) return csrf.response;
    const loaded = await loadRecord(req);
    if (!loaded) return render404();
    await deleteRecord(loaded.collection, loaded.record.id);
    return redirect(`/cms/collections/${loaded.collection.name}?deleted=1`);
  },
};
