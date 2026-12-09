import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  boolean,
  collection,
  ref,
  select,
  text,
} from "@alexpricedev/billet-cms/fields";
import { seedCollection } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData, seedIdentity } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import {
  getCollectionByName,
  getLatestRevision,
  getRecordById,
  listCollectionRecords,
} from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { db } from "../../services/database";
import { createAuthenticatedSession } from "../../services/sessions";
import { createBunRequest } from "../../test-utils/bun-request";
import { collections, records } from "./records";

const ORIGIN = process.env.APP_URL as string;

const people = collection("people", {
  label: "People",
  fields: {
    name: text({ max: 80, label: "Name" }),
    onTeam: boolean({ label: "On the team" }),
    kind: select({ options: ["staff", "guest"] }),
  },
});
const events = collection("events", {
  fields: { title: text(), speaker: ref("people", { required: false }) },
});

let sessionId: string;

beforeEach(async () => {
  await cleanupTestData(db);
  await seedCollection(db, people);
  await seedCollection(db, events);
  const editor = await seedIdentity(db, "editor@example.com");
  sessionId = await createAuthenticatedSession(editor.id);
});

afterAll(async () => {
  await connection.end();
  mock.restore();
});

const get = (
  path: string,
  params: Record<string, string>,
  session = sessionId,
) =>
  createBunRequest(
    `${ORIGIN}${path}`,
    {
      method: "GET",
      ...(session ? { headers: { cookie: `cms_session=${session}` } } : {}),
    },
    params,
  );

const post = async (
  path: string,
  params: Record<string, string>,
  fields: Record<string, string>,
) => {
  const formData = new FormData();
  formData.append("_csrf", await createCsrfToken(sessionId, "POST", path));
  for (const [key, value] of Object.entries(fields))
    formData.append(key, value);
  return createBunRequest(
    `${ORIGIN}${path}`,
    {
      method: "POST",
      headers: { Origin: ORIGIN, cookie: `cms_session=${sessionId}` },
      body: formData,
    },
    params,
  );
};

const createPerson = async (name: string): Promise<string> => {
  const res = await collections.create(
    await post(
      "/cms/collections/people/new",
      { name: "people" },
      {
        content: JSON.stringify({ name, onTeam: true, kind: "staff" }),
        base_revision: "",
      },
    ),
  );
  expect(res.status).toBe(303);
  const location = res.headers.get("location") ?? "";
  expect(location).toMatch(/^\/cms\/records\/[0-9a-f-]+\?saved=1$/);
  return location.split("/")[3].split("?")[0];
};

describe("collections", () => {
  test("a signed-out visitor is sent to sign in", async () => {
    const res = await collections.index(get("/cms/collections", {}, ""));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/sign-in");
  });

  test("lists every collection with its record count", async () => {
    await createPerson("Ada");
    const html = await (
      await collections.index(get("/cms/collections", {}))
    ).text();
    expect(html).toContain('href="/cms/collections/people"');
    expect(html).toContain("1 record");
    expect(html).toContain("0 records");
  });

  test("an unknown collection is a 404", async () => {
    const res = await collections.records(
      get("/cms/collections/nope", { name: "nope" }),
    );
    expect(res.status).toBe(404);
  });
});

describe("a record's life", () => {
  test("create, edit, publish, search, move, unpublish and delete", async () => {
    const ada = await createPerson("Ada");
    const bo = await createPerson("Bo");

    const form = await (
      await records.form(get(`/cms/records/${ada}?saved=1`, { id: ada }))
    ).text();
    expect(form).toContain("Draft saved.");
    expect(form).toContain("On the team");
    expect(form).toContain(`action="/cms/records/${ada}/publish"`);

    const latest = await getLatestRevision("record", ada);
    const saved = await records.save(
      await post(
        `/cms/records/${ada}`,
        { id: ada },
        {
          content: JSON.stringify({
            name: "Ada Lovelace",
            onTeam: false,
            kind: "guest",
          }),
          base_revision: latest?.id ?? "",
        },
      ),
    );
    expect(saved.status).toBe(303);
    expect((await getRecordById(ada))?.title).toBe("Ada Lovelace");

    const published = await records.publish(
      await post(`/cms/records/${ada}/publish`, { id: ada }, {}),
    );
    expect(published.headers.get("location")).toBe(
      `/cms/records/${ada}?published=1`,
    );
    expect((await getRecordById(ada))?.state).toBe("published");

    const searched = await (
      await collections.records(
        get("/cms/collections/people?q=love", { name: "people" }),
      )
    ).text();
    expect(searched).toContain("Ada Lovelace");
    expect(searched).not.toContain(">Bo<");

    await collections.move(
      await post(
        "/cms/collections/people/move",
        { name: "people" },
        { record: bo, direction: "up" },
      ),
    );
    const collection = await getCollectionByName("people");
    if (!collection) throw new Error("no collection");
    expect(
      (await listCollectionRecords(collection)).map(({ id }) => id),
    ).toEqual([bo, ada]);

    const unpublished = await records.unpublish(
      await post(`/cms/records/${ada}/unpublish`, { id: ada }, {}),
    );
    expect(unpublished.headers.get("location")).toBe(
      `/cms/records/${ada}?unpublished=1`,
    );
    expect((await getRecordById(ada))?.state).toBe("draft");

    const deleted = await records.remove(
      await post(`/cms/records/${ada}/delete`, { id: ada }, {}),
    );
    expect(deleted.headers.get("location")).toBe(
      "/cms/collections/people?deleted=1",
    );
    expect(await getRecordById(ada)).toBeNull();
  });

  test("a refused new record re-renders with the field named and creates nothing", async () => {
    const res = await collections.create(
      await post(
        "/cms/collections/people/new",
        { name: "people" },
        {
          content: JSON.stringify({ name: "", onTeam: true, kind: "alien" }),
          base_revision: "",
        },
      ),
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Couldn't save draft.");
    expect(html).toContain("Choose one of the options.");
    const collection = await getCollectionByName("people");
    if (!collection) throw new Error("no collection");
    expect(await listCollectionRecords(collection)).toEqual([]);
  });

  test("a ref picker lists the other collection's records", async () => {
    const ada = await createPerson("Ada");
    const html = await (
      await collections.newRecord(
        get("/cms/collections/events/new", { name: "events" }),
      )
    ).text();
    expect(html).toContain(`value="${ada}"`);
    expect(html).toContain("Ada (not published)");
  });

  test("a forged token is refused", async () => {
    const formData = new FormData();
    formData.append("_csrf", "forged");
    formData.append("content", "{}");
    const res = await collections.create(
      createBunRequest(
        `${ORIGIN}/cms/collections/people/new`,
        {
          method: "POST",
          headers: { Origin: ORIGIN, cookie: `cms_session=${sessionId}` },
          body: formData,
        },
        { name: "people" },
      ),
    );
    expect(res.status).toBe(403);
  });
});

describe("duplicating a record", () => {
  test("a record's page offers Duplicate; a new record's doesn't", async () => {
    const id = await createPerson("Ada");
    const html = await (
      await records.form(get(`/cms/records/${id}`, { id }))
    ).text();
    expect(html).toContain(`action="/cms/records/${id}/duplicate"`);
    expect(html).toContain(`data-confirm-title="Duplicate 'Ada'?"`);

    const blank = await (
      await collections.newRecord(
        get("/cms/collections/people/new", { name: "people" }),
      )
    ).text();
    expect(blank).not.toContain("/duplicate");
  });

  test("makes an unpublished copy and opens it, saying what it is", async () => {
    const id = await createPerson("Ada");
    const res = await records.duplicate(
      await post(`/cms/records/${id}/duplicate`, { id }, {}),
    );
    expect(res.status).toBe(303);
    const location = res.headers.get("location") ?? "";
    expect(location).toMatch(/^\/cms\/records\/[0-9a-f-]+\?duplicated=1$/);
    const copyId = location.split("/")[3].split("?")[0];
    expect(copyId).not.toBe(id);

    const copy = await getRecordById(copyId);
    expect(copy).toMatchObject({ title: "Ada (copy)", state: "draft" });
    expect((await getLatestRevision("record", copyId))?.content).toEqual({
      name: "Ada (copy)",
      onTeam: true,
      kind: "staff",
    });

    const html = await (
      await records.form(
        get(`/cms/records/${copyId}?duplicated=1`, { id: copyId }),
      )
    ).text();
    expect(html).toContain(
      "Duplicated. This is the copy, an unpublished draft",
    );
  });

  test("refuses a post without its own CSRF token", async () => {
    const id = await createPerson("Ada");
    const formData = new FormData();
    formData.append(
      "_csrf",
      await createCsrfToken(sessionId, "POST", `/cms/records/${id}/delete`),
    );
    const res = await records.duplicate(
      createBunRequest(
        `${ORIGIN}/cms/records/${id}/duplicate`,
        {
          method: "POST",
          headers: { Origin: ORIGIN, cookie: `cms_session=${sessionId}` },
          body: formData,
        },
        { id },
      ),
    );
    expect(res.status).toBe(403);
    expect(await listCollectionRecords(await peopleRecord())).toHaveLength(1);
  });
});

const peopleRecord = async () => {
  const found = await getCollectionByName("people");
  if (!found) throw new Error("no people collection");
  return found;
};
