import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  collection,
  number,
  ref,
  select,
  text,
} from "@alexpricedev/billet-cms/fields";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { seedCollection } from "../../test-utils/content";
import { testDatabase } from "../../test-utils/database";
import { cleanupTestData } from "../../test-utils/helpers";

const connection = testDatabase();

mock.module("../../services/database", () => ({
  get db() {
    return connection;
  },
}));

import { getRecordById } from "../../services/content";
import { db } from "../../services/database";
import { mcpHandler } from "../index";

const actor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "priya@example.com",
  role: "admin",
};

const authInfo: AuthInfo = {
  token: "test",
  clientId: "dev",
  scopes: ["content"],
  extra: { actor, grantId: "test-grant" },
};

const categories = collection("faq-categories", {
  fields: { name: text({ max: 60 }) },
});

const faqs = collection("faqs", {
  fields: {
    question: text({ max: 200 }),
    category: ref("faq-categories"),
    weight: number({ integer: true, required: false }),
    audience: select({ options: ["buyers", "sellers"], many: true }),
  },
});

type ToolResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};

/** Call one tool and return its result. */
const callTool = async (
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> => {
  const response = await mcpHandler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    { authInfo },
  );
  const body = await response.text();
  const payload = body
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice("data: ".length);
  const parsed = JSON.parse(payload ?? body) as { result?: ToolResult };
  if (!parsed.result) throw new Error(`${name} returned no result: ${body}`);
  return parsed.result;
};

const content = (result: ToolResult) =>
  result.structuredContent as Record<string, unknown>;

describe("the record tools", () => {
  beforeEach(async () => {
    await cleanupTestData(db);
    await seedCollection(db, categories);
    await seedCollection(db, faqs);
  });

  afterAll(async () => {
    await connection.end();
    mock.restore();
  });

  /** Create and publish a record through the tools, as a migration would. */
  const load = async (
    name: string,
    values: Record<string, unknown>,
  ): Promise<string> => {
    const saved = await callTool("save_record", {
      collection: name,
      content: values,
    });
    expect(saved.isError).toBeUndefined();
    const id = content(saved).id as string;
    const published = await callTool("publish_record", { id });
    expect(published.isError).toBeUndefined();
    return id;
  };

  test("a script creates, publishes and lists records", async () => {
    const buying = await load("faq-categories", { name: "Buying" });
    const first = await load("faqs", {
      question: "How do I buy units?",
      category: buying,
      audience: ["buyers"],
    });
    await load("faqs", {
      question: "How do I list a site?",
      category: buying,
      audience: ["sellers"],
    });

    const listed = content(
      await callTool("list_records", { collection: "faqs" }),
    );
    expect(listed.total).toBe(2);
    const records = listed.records as { id: string; state: string }[];
    expect(records.map((record) => record.state)).toEqual([
      "published",
      "published",
    ]);
    expect(records[0].id).toBe(first);

    const collections = content(await callTool("list_collections", {}));
    const counts = (
      collections.collections as { name: string; records: number }[]
    ).map(({ name, records }) => [name, records]);
    expect(counts).toEqual([
      ["faq-categories", 1],
      ["faqs", 2],
    ]);
  });

  test("get_record returns the draft, the published content and the base revision", async () => {
    const buying = await load("faq-categories", { name: "Buying" });
    const id = await load("faqs", {
      question: "Old?",
      category: buying,
      audience: ["buyers"],
    });
    const read = content(await callTool("get_record", { id }));
    const record = read.record as { baseRevisionId: string };

    const saved = await callTool("save_record", {
      collection: "faqs",
      id,
      baseRevisionId: record.baseRevisionId,
      content: { question: "New?", category: buying, audience: ["buyers"] },
    });
    expect(saved.isError).toBeUndefined();

    const reread = content(await callTool("get_record", { id }));
    expect((reread.draft as { question: string }).question).toBe("New?");
    expect((reread.published as { question: string }).question).toBe("Old?");
    expect((reread.record as { state: string }).state).toBe("changed");
  });

  test("refuses invalid content, a missing ref and a stale base", async () => {
    const invalid = await callTool("save_record", {
      collection: "faqs",
      content: {
        question: "Q?",
        category: "00000000-0000-4000-8000-000000000009",
        audience: ["everyone"],
        weight: 1.5,
      },
    });
    expect(invalid.isError).toBe(true);
    const paths = (content(invalid).issues as { path: string }[]).map(
      (issue) => issue.path,
    );
    expect(paths).toContain("audience.0");
    expect(paths).toContain("weight");

    const buying = await load("faq-categories", { name: "Buying" });
    const missingRef = await callTool("save_record", {
      collection: "faqs",
      content: {
        question: "Q?",
        category: "00000000-0000-4000-8000-000000000009",
        audience: ["buyers"],
      },
    });
    expect(content(missingRef).issues).toEqual([
      {
        path: "category",
        message: "That record doesn't exist. Choose another.",
      },
    ]);

    const id = await load("faqs", {
      question: "Q?",
      category: buying,
      audience: ["buyers"],
    });
    const stale = await callTool("save_record", {
      collection: "faqs",
      id,
      baseRevisionId: null,
      content: { question: "Again?", category: buying, audience: ["buyers"] },
    });
    expect(content(stale).reason).toBe("conflict");
    expect((await getRecordById(id))?.title).toBe("Q?");
  });

  test("names an unknown collection or record", async () => {
    const collectionMissing = await callTool("list_records", {
      collection: "nope",
    });
    expect(collectionMissing.isError).toBe(true);
    expect(content(collectionMissing).reason).toBe("not-found");

    const recordMissing = await callTool("publish_record", {
      id: "00000000-0000-4000-8000-000000000009",
    });
    expect(content(recordMissing).reason).toBe("not-found");
  });
});
