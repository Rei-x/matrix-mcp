import { findMembers } from "@/matrix/client";
import { callTool, toMcpTool } from "@/mcp/tool";
import { ALL_TOOLS } from "@/tools";

import { FixtureMatrixClient } from "../../evals/fixture/client";
import type { Fixture } from "../../evals/fixture/types";

const ME = "@me:example.com";
const ANNA_A = "@net_1:example.com";
const ANNA_B = "@net_2:example.com";
const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2025, 0, 1);

const chat = (
  id: string,
  name: string,
  other: string,
  count: number
): Fixture["rooms"][number] => ({
  messages: Array.from({ length: count }, (_, i) => ({
    body: `${id} message ${i}`,
    event_id: `$${id}-${i}`,
    msgtype: i % 10 === 0 ? "m.notice" : "m.text",
    origin_server_ts: START + i * DAY,
    sender: i % 2 === 0 ? other : ME,
  })),
  name,
  room_id: `!${id}:example.com`,
  topic: null,
});

const client = new FixtureMatrixClient({
  rooms: [
    chat("a", "Anna Żółć", ANNA_A, 300),
    chat("b", "Anna Example", ANNA_B, 5),
    chat("c", "Team", ANNA_A, 7),
  ],
  user_id: ME,
});

const run = async (
  name: (typeof ALL_TOOLS)[number]["name"],
  args: Record<string, unknown>
): Promise<{ isError?: boolean; text: string }> => {
  const tool = ALL_TOOLS.find((t) => t.name === name);
  if (tool === undefined) {
    throw new Error(`no tool ${name}`);
  }
  const result = await callTool(tool, args, { client });
  expect(result.structuredContent).toBeUndefined();
  expect(result.content).toHaveLength(1);
  const [block] = result.content;
  if (block?.type !== "text") {
    throw new Error("expected text");
  }
  return { isError: result.isError, text: block.text };
};

interface Page {
  messages: { message_id: string; sender: string; type: string }[];
  next_cursor?: string;
}

const readAll = async (args: Record<string, unknown>): Promise<Page[]> => {
  const pages: Page[] = [];
  let cursor: string | undefined;
  do {
    // eslint-disable-next-line no-await-in-loop -- each page needs the previous cursor
    const { text } = await run("read_conversation", {
      conversation_id: "!a:example.com",
      ...args,
      ...(cursor === undefined ? {} : { cursor }),
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- shape is checked by the tool's outputSchema
    const page = JSON.parse(text) as Page;
    pages.push(page);
    cursor = page.next_cursor;
  } while (cursor !== undefined && pages.length < 100);
  return pages;
};

describe("tool catalog", () => {
  it("marks exactly the reading tools as read-only", () => {
    const hints = Object.fromEntries(
      ALL_TOOLS.map(toMcpTool).map((t) => [t.name, t.annotations?.readOnlyHint])
    );
    expect(hints).toStrictEqual({
      list_conversations: true,
      read_conversation: true,
      read_media: true,
      search_messages: true,
      send_message: false,
      whoami: true,
    });
  });

  it("keeps the established parameters", () => {
    const params = Object.fromEntries(
      ALL_TOOLS.map(toMcpTool).map((t) => [
        t.name,
        Object.keys(t.inputSchema.properties ?? {}),
      ])
    );
    expect(params.list_conversations).toStrictEqual(
      expect.arrayContaining(["after", "offset", "query"])
    );
    expect(params.read_conversation).toStrictEqual(
      expect.arrayContaining([
        "after",
        "before",
        "conversation_id",
        "cursor",
        "limit",
      ])
    );
    expect(params.search_messages).toStrictEqual(
      expect.arrayContaining([
        "after",
        "before",
        "conversation_id",
        "limit",
        "query",
        "sender",
      ])
    );
    expect(params.read_media).toStrictEqual(
      expect.arrayContaining(["conversation_id", "message_id", "variant"])
    );
    expect(params.send_message).toStrictEqual(
      expect.arrayContaining(["body", "conversation_id", "reply_to_message_id"])
    );
  });
});

describe("finding people by sender", () => {
  const people = [
    { name: "Rei", user_id: "@rei:example.com" },
    { name: "Andrei", user_id: "@net_3:example.com" },
    { name: "Łucja Próbna", user_id: "@net_4:example.com" },
  ];
  const find = (text: string): string[] =>
    findMembers(people, text, "@rei:example.com").map((m) => m.name);

  it("prefers an exact match over partial ones", () => {
    expect(find("rei")).toStrictEqual(["Rei"]);
    expect(find("@rei:example.com")).toStrictEqual(["Rei"]);
    expect(find("net_3")).toStrictEqual(["Andrei"]);
    expect(find("me")).toStrictEqual(["Rei"]);
  });

  it("falls back to partial matches, but not on the server name", () => {
    expect(find("lucja")).toStrictEqual(["Łucja Próbna"]);
    expect(find("net_")).toStrictEqual(["Andrei", "Łucja Próbna"]);
    expect(find("example")).toStrictEqual([]);
  });
});

describe("list_conversations", () => {
  it("ignores accents and word order, and puts title matches first", async () => {
    const { text } = await run("list_conversations", { query: "zolc anna" });
    expect(text).toContain("!a:example.com");
    expect(text).not.toContain("!b:example.com");
  });

  it("describes chats well enough to tell them apart", async () => {
    const { text } = await run("list_conversations", {
      format: "compact",
      query: "anna",
    });
    expect(text).toContain("Anna Żółć | Matrix direct | with net_1 | ");
    expect(text).toContain("Anna Example | Matrix direct | with net_2 | ");
  });
});

describe("read_conversation", () => {
  it("pages through everything once, within max_chars", async () => {
    const pages = await readAll({ limit: 500, max_chars: 5000 });
    for (const page of pages) {
      expect(JSON.stringify(page.messages).length).toBeLessThan(5100);
    }
    const ids = pages.toReversed().flatMap((p) => p.messages);
    expect(ids.map((m) => m.message_id)).toStrictEqual(
      Array.from({ length: 300 }, (_, i) => `$a-${i}`)
    );
  });

  it("filters the whole history by sender, type and dates", async () => {
    const pages = await readAll({
      after: "2025-02-01",
      before: "2025-03-01",
      limit: 5,
      sender: "net_1",
      types: ["text"],
    });
    const messages = pages.toReversed().flatMap((p) => p.messages);
    expect(messages.map((m) => m.message_id)).toStrictEqual(
      Array.from({ length: 28 }, (_, i) => i + 31)
        .filter((i) => i % 2 === 0 && i % 10 !== 0)
        .map((i) => `$a-${i}`)
    );
  });

  it("returns compact text without ids", async () => {
    const { text } = await run("read_conversation", {
      conversation_id: "!b:example.com",
      format: "compact",
      sender: "me",
    });
    expect(text).toContain("## 2025-01-02\n00:00 me: b message 1");
    expect(text).not.toContain("$b-");
  });

  it("says who is in the chat when the sender is unknown", async () => {
    const { text } = await run("read_conversation", {
      conversation_id: "!b:example.com",
      sender: "nobody",
    });
    expect(text).toContain("People here: net_2, me.");
  });

  it("rejects invalid dates instead of ignoring them", async () => {
    const result = await run("read_conversation", {
      after: "yesterday-ish",
      conversation_id: "!b:example.com",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("after: Not a valid ISO date");
  });
});
