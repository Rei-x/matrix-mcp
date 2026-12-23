import { z } from "zod";

import { foldText, memberMatches } from "@/matrix/client";
import type {
  MatrixToolClient,
  MessageEvent,
  RoomMember,
  RoomSummary,
} from "@/matrix/client";
import { defineTool } from "@/mcp/tool";

import { readHistory } from "./history";

const LIST_PAGE_SIZE = 20;
const MAX_LIST_LIMIT = 100;
const LIST_MEMBER_LIMIT = 5;
const SEARCHABLE_MEMBER_LIMIT = 50;
const SNIPPET_CHARS = 100;
const COMPACT_BODY_CHARS = 2000;
// Clients cut off long tool results, which leaves broken JSON behind.
const DEFAULT_MAX_CHARS = 16_000;
const MAX_MAX_CHARS = 200_000;
const DEFAULT_READ_LIMIT = 50;
const MAX_READ_LIMIT = 500;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LIMIT = 500;

const conversationTitle = (name: string | null): string => {
  const trimmed = name?.trim();
  return trimmed !== undefined && trimmed !== "" ? trimmed : "Unnamed chat";
};

const lastActivityOf = (room: RoomSummary): number | null =>
  room.last_message?.ts ?? room.last_message_ts;

/** 2 when every word is in the title, 1 when elsewhere too, 0 for no match. */
const queryScore = (room: RoomSummary, words: string[]): number => {
  const title = foldText(room.name ?? "");
  if (words.every((word) => title.includes(word))) {
    return 2;
  }
  const people =
    room.members.length <= SEARCHABLE_MEMBER_LIMIT
      ? room.members.flatMap((m) => [m.name, m.user_id])
      : [];
  const hay = foldText(
    [
      room.room_id,
      room.name ?? "",
      room.topic ?? "",
      room.network ?? "",
      ...people,
    ].join("\n")
  );
  return words.every((word) => hay.includes(word)) ? 1 : 0;
};

const byRecency = (a: RoomSummary, b: RoomSummary): number =>
  (lastActivityOf(b) ?? 0) - (lastActivityOf(a) ?? 0);

const senderLocalpart = (mxid: string): string => {
  const m = /^@([^:]+):/.exec(mxid);
  return m?.[1] ?? mxid;
};

const MSGTYPE_LABELS: Record<string, string> = {
  encrypted: "encrypted",
  "m.audio": "audio",
  "m.emote": "emote",
  "m.file": "file",
  "m.image": "image",
  "m.location": "location",
  "m.notice": "notice",
  "m.text": "text",
  "m.video": "video",
  sticker: "sticker",
};

const MESSAGE_TYPES = [
  "text",
  "image",
  "file",
  "video",
  "audio",
  "emote",
  "notice",
  "location",
  "sticker",
  "encrypted",
] as const;

const messageType = (msgtype: string): string =>
  MSGTYPE_LABELS[msgtype] ?? msgtype;

const attachmentSchema = z.object({
  dimensions: z
    .object({ height: z.number(), width: z.number() })
    .optional()
    .describe("pixel dimensions (m.image / m.video only)"),
  duration_ms: z
    .number()
    .optional()
    .describe("playback length in milliseconds (m.audio / m.video only)"),
  encrypted: z
    .boolean()
    .describe(
      "true if the file is end-to-end encrypted; this build cannot fetch encrypted attachments"
    ),
  filename: z.string().optional(),
  mimetype: z.string(),
  size_bytes: z.number().optional(),
});

const toTranscriptMessage = (event: MessageEvent) => ({
  ...(event.attachment === undefined ? {} : { attachment: event.attachment }),
  body: event.body,
  ...(event.edits_event_id === undefined
    ? {}
    : { edits: event.edits_event_id }),
  message_id: event.event_id,
  ...(event.reply_to_event_id === undefined
    ? {}
    : { reply_to: event.reply_to_event_id }),
  sender: senderLocalpart(event.sender),
  ...(event.sender_name === undefined
    ? {}
    : { sender_name: event.sender_name }),
  timestamp: new Date(event.origin_server_ts).toISOString(),
  type: messageType(event.msgtype),
});

const conversationSummarySchema = z.object({
  conversation_id: z.string(),
  kind: z.enum(["direct", "group"]),
  last_activity: z
    .string()
    .nullable()
    .describe(
      "time of the newest message; if none is loaded, of the newest event of any kind"
    ),
  last_message: z.object({ sender: z.string(), text: z.string() }).optional(),
  last_sender_is_me: z
    .boolean()
    .describe(
      "true if the most recent message in this chat was sent by you (useful for spotting threads awaiting a reply from the other side)"
    ),
  member_count: z.number().describe("people in the chat besides you"),
  members: z
    .array(z.string())
    .describe(`names of up to ${LIST_MEMBER_LIMIT} other people in the chat`),
  network: z
    .string()
    .optional()
    .describe("bridged network, e.g. WhatsApp; absent for native Matrix chats"),
  recent_messages: z
    .number()
    .describe("number of messages in the last 7 days (from in-memory state)"),
  title: z.string(),
});

type ConversationSummary = z.infer<typeof conversationSummarySchema>;

const shorten = (text: string, max: number): string =>
  text.length <= max
    ? text
    : `${text.slice(0, max)}… [+${text.length - max} chars]`;

const oneLine = (text: string): string => text.replaceAll(/\s+/gu, " ").trim();

const toConversationSummary = (room: RoomSummary): ConversationSummary => {
  const activity = lastActivityOf(room);
  return {
    conversation_id: room.room_id,
    kind: room.is_direct ? "direct" : "group",
    last_activity: activity === null ? null : new Date(activity).toISOString(),
    ...(room.last_message === null
      ? {}
      : {
          last_message: {
            sender: room.last_message.sender_name,
            text: shorten(oneLine(room.last_message.body), SNIPPET_CHARS),
          },
        }),
    last_sender_is_me: room.last_sender_is_me,
    member_count: room.members.length,
    members: room.members.slice(0, LIST_MEMBER_LIMIT).map((m) => m.name),
    ...(room.network === null ? {} : { network: room.network }),
    recent_messages: room.recent_message_count,
    title: conversationTitle(room.name),
  };
};

const formatParam = z
  .enum(["full", "compact"])
  .optional()
  .describe(
    "full (default): JSON with every field. compact: short plain text, much cheaper for reading"
  );

const dateParam = (description: string) =>
  z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), {
      message: "Not a valid ISO date, use e.g. 2025-03-01",
    })
    .optional()
    .describe(`${description}. A date without a time means midnight UTC`);

const textResult = (lines: string[]) => ({
  content: [{ text: lines.join("\n"), type: "text" as const }],
});

const dayOf = (iso: string): string => iso.slice(0, 10);
const timeOf = (iso: string): string => iso.slice(11, 16);

interface CompactMessage {
  body: string;
  id: string;
  sender: string;
  timestamp: string;
  type: string;
}

const compactLine = (message: CompactMessage): string => {
  // read_media needs the id; plain text doesn't.
  const tag = ["image", "file", "video", "audio"].includes(message.type)
    ? `[${message.type} ${message.id}] `
    : "";
  return `${timeOf(message.timestamp)} ${message.sender}: ${tag}${shorten(message.body, COMPACT_BODY_CHARS)}`;
};

const compactLines = (messages: CompactMessage[]): string[] =>
  messages.flatMap((message, i) => {
    const day = dayOf(message.timestamp);
    const previous = messages[i - 1];
    const line = compactLine(message);
    return previous !== undefined && dayOf(previous.timestamp) === day
      ? [line]
      : [`## ${day}`, line];
  });

const toCompactMessage = (event: MessageEvent): CompactMessage => ({
  body: event.body,
  id: event.event_id,
  sender: event.sender_name ?? senderLocalpart(event.sender),
  timestamp: new Date(event.origin_server_ts).toISOString(),
  type: messageType(event.msgtype),
});

const membersMatching = (
  client: MatrixToolClient,
  conversationId: string,
  sender: string
): RoomMember[] =>
  client
    .listRoomMembers(conversationId)
    .filter((m) =>
      memberMatches(m, foldText(sender.trim()), client.whoAmI().user_id)
    );

const parseDate = (value: string | undefined): number | undefined =>
  value === undefined ? undefined : Date.parse(value);

const clampLimit = (
  value: number | undefined,
  defaultValue: number,
  max: number
): number => Math.min(Math.max(1, value ?? defaultValue), max);

const enrichError = (err: unknown, hint: string): Error => {
  const msg = err instanceof Error ? err.message : String(err);
  return new Error(`${msg} — ${hint}`);
};

export const list_conversations = defineTool({
  annotations: {
    idempotentHint: true,
    readOnlyHint: true,
  },
  description: [
    "Lists your Matrix chats sorted by most recent activity.",
    "To find the chat with a person, pass their name as `query`: it matches the title, people in the chat, topic, network (e.g. WhatsApp) and id, ignoring accents and word order. Title matches come first.",
    "If several chats have similar names, tell them apart by `network`, `kind`, `members` and `last_message`.",
    "Use `search_messages` to find chats by message content.",
    "Paginate with `offset`. Set `after` to ignore conversations older than a given date.",
  ].join(" "),
  // eslint-disable-next-line require-await -- defineTool's execute must return a Promise even when the underlying read is synchronous
  execute: async (args, { client }) => {
    const offset = Math.max(0, args.offset ?? 0);
    const allRooms = client.listJoinedRooms();
    const q = foldText(args.query?.trim() ?? "");
    const words = q.split(/\s+/u).filter((word) => word !== "");
    const afterTs = parseDate(args.after);
    const sorted = allRooms
      .map((room) => ({ room, score: queryScore(room, words) }))
      .filter(
        ({ room, score }) =>
          score > 0 &&
          (afterTs === undefined || (lastActivityOf(room) ?? 0) >= afterTs)
      )
      .toSorted((a, b) => b.score - a.score || byRecency(a.room, b.room))
      .map(({ room }) => room);
    const pageSize = clampLimit(args.limit, LIST_PAGE_SIZE, MAX_LIST_LIMIT);
    const page = sorted.slice(offset, offset + pageSize);
    let hint: string;
    if (page.length === 0 && q !== "" && afterTs !== undefined) {
      hint = `No conversations match '${args.query ?? ""}' with activity at or after ${args.after ?? ""}. Try a broader query, widen \`after\`, or use search_messages to find a chat by message content.`;
    } else if (page.length === 0 && q !== "") {
      hint = `No conversations match '${args.query ?? ""}'. Try a broader query, or use search_messages to find a chat by message content.`;
    } else if (page.length === 0 && afterTs !== undefined) {
      hint = `No conversations have activity at or after ${args.after ?? ""}. Try widening \`after\` or removing it.`;
    } else {
      hint =
        "Use read_conversation with a conversation_id to read messages, or search_messages to find a chat by something someone said.";
    }
    const hasMore = offset + pageSize < sorted.length;
    if (args.format === "compact") {
      return textResult([
        `${sorted.length} conversations, showing ${page.length} from offset ${offset}. Times are UTC.`,
        ...page
          .map(toConversationSummary)
          .map((c) =>
            [
              c.title,
              `${c.network ?? "Matrix"} ${c.kind}`,
              `with ${c.members.join(", ")}${c.member_count > c.members.length ? ` +${c.member_count - c.members.length}` : ""}`,
              `${c.last_activity?.slice(0, 16).replace("T", " ") ?? "no activity"}${c.last_message === undefined ? "" : ` ${c.last_message.sender}: ${c.last_message.text}`}`,
              c.conversation_id,
            ].join(" | ")
          ),
        ...(hasMore ? [`More: offset ${offset + pageSize}`] : []),
        ...(page.length === 0 ? [hint] : []),
      ]);
    }
    return {
      conversations: page.map(toConversationSummary),
      has_more: hasMore,
      hint,
      total: sorted.length,
    };
  },
  inputSchema: z.object({
    after: dateParam(
      "only include conversations whose last activity is at or after this ISO date/datetime"
    ),
    format: formatParam,
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_LIST_LIMIT)
      .optional()
      .describe(`conversations per page (default ${LIST_PAGE_SIZE})`),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("skip this many conversations for pagination (default 0)"),
    query: z
      .string()
      .optional()
      .describe(
        "words to match in the title, people's names, topic, network, or conversation_id"
      ),
  }),
  name: "list_conversations",
  outputSchema: z.object({
    conversations: z.array(conversationSummarySchema),
    has_more: z
      .boolean()
      .describe("true if more conversations exist beyond this page"),
    hint: z.string(),
    total: z
      .number()
      .describe("total number of matching conversations (after query filter)"),
  }),
});

export const read_conversation = defineTool({
  annotations: {
    idempotentHint: true,
    readOnlyHint: true,
  },
  description: [
    "Reads messages from a conversation, oldest first. Without a date range it returns the newest ones.",
    'Use `format: "compact"` to read a lot of text cheaply. The default JSON adds `message_id` (needed to reply), `reply_to`, `edits` and `attachment` (fetch images with `read_media`).',
    "`sender`, `types`, `after` and `before` filter the whole history on the server, not just the latest page.",
    "A response holds as many messages as fit in `max_chars`. If `next_cursor` is present, pass it as `cursor` with the same filters to get older messages.",
  ].join(" "),
  execute: async (args, { client }) => {
    const compact = args.format === "compact";
    const senders =
      args.sender === undefined || args.sender.trim() === ""
        ? undefined
        : membersMatching(client, args.conversation_id, args.sender);
    let page: Awaited<ReturnType<typeof readHistory>> = { events: [] };
    if (senders?.length !== 0) {
      try {
        page = await readHistory(client, {
          after: parseDate(args.after),
          before: parseDate(args.before),
          conversationId: args.conversation_id,
          cursor: args.cursor,
          limit: clampLimit(args.limit, DEFAULT_READ_LIMIT, MAX_READ_LIMIT),
          maxChars: args.max_chars ?? DEFAULT_MAX_CHARS,
          measure: (event) =>
            compact
              ? compactLine(toCompactMessage(event)).length + 1
              : JSON.stringify(toTranscriptMessage(event)).length + 1,
          senders: senders?.map((m) => m.user_id),
          types:
            args.types === undefined
              ? undefined
              : new Set(args.types.flatMap((type) => [type, `m.${type}`])),
        });
      } catch (error) {
        throw enrichError(
          error,
          "Use list_conversations to find valid conversation IDs."
        );
      }
    }
    const events = page.events.toReversed();
    let hint: string;
    if (senders?.length === 0) {
      const names = client
        .listRoomMembers(args.conversation_id)
        .slice(0, 10)
        .map((m) => m.name);
      hint = `Nobody in this conversation matches sender '${args.sender ?? ""}'. People here: ${names.join(", ")}.`;
    } else if (page.nextCursor !== undefined) {
      hint =
        "There are older messages. Pass next_cursor as cursor, with the same filters, to get them.";
    } else if (events.length === 0) {
      hint =
        "No messages match. Widen after/before or drop sender/types, or omit them to see the latest messages.";
    } else {
      hint =
        "These are all the matching messages. Use send_message with a message_id to reply to one.";
    }
    const matched = senders?.map((m) => m.name);
    if (compact) {
      return textResult([
        `${events.length} messages${matched === undefined ? "" : ` from ${matched.join(", ")}`}. Times are UTC.`,
        ...compactLines(events.map(toCompactMessage)),
        ...(page.nextCursor === undefined
          ? []
          : [`next_cursor: ${page.nextCursor}`]),
        hint,
      ]);
    }
    return {
      conversation_id: args.conversation_id,
      hint,
      ...(matched === undefined ? {} : { matched_senders: matched }),
      message_count: events.length,
      messages: events.map(toTranscriptMessage),
      next_cursor: page.nextCursor,
      total: client.countRoomMessages(args.conversation_id),
    };
  },
  inputSchema: z.object({
    after: dateParam(
      "only include messages at or after this ISO date/datetime (e.g. 2025-03-01)"
    ),
    before: dateParam(
      "only include messages before this ISO date/datetime (e.g. 2025-04-01)"
    ),
    conversation_id: z
      .string()
      .describe(
        "conversation_id from list_conversations (Matrix room id, e.g. !abc:example.com)"
      ),
    cursor: z
      .string()
      .optional()
      .describe(
        "`next_cursor` from the previous response; omit to start at the newest message in range"
      ),
    format: formatParam,
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_READ_LIMIT)
      .optional()
      .describe(`max messages to return (default ${DEFAULT_READ_LIMIT})`),
    max_chars: z
      .number()
      .int()
      .min(1000)
      .max(MAX_MAX_CHARS)
      .optional()
      .describe(
        `max total length of the returned messages (default ${DEFAULT_MAX_CHARS}); raise it only if your client accepts long results`
      ),
    sender: z
      .string()
      .optional()
      .describe(
        'only messages from people whose name or Matrix id contains this; "me" for your own'
      ),
    types: z
      .array(z.enum(MESSAGE_TYPES))
      .min(1)
      .optional()
      .describe('only these message types, e.g. ["text"]'),
  }),
  name: "read_conversation",
  outputSchema: z.object({
    conversation_id: z.string(),
    hint: z.string(),
    matched_senders: z
      .array(z.string())
      .optional()
      .describe("people that `sender` matched"),
    message_count: z.number(),
    messages: z.array(
      z.object({
        attachment: attachmentSchema.optional(),
        body: z.string(),
        edits: z
          .string()
          .optional()
          .describe("message_id of the earlier message this one replaces"),
        message_id: z.string(),
        reply_to: z
          .string()
          .optional()
          .describe("message_id this is replying to"),
        sender: z.string(),
        sender_name: z.string().optional(),
        timestamp: z.string(),
        type: z.string().describe(MESSAGE_TYPES.join(", ")),
      })
    ),
    next_cursor: z
      .string()
      .optional()
      .describe(
        "pass back as `cursor` to fetch older messages; absent when there are none left in range"
      ),
    total: z
      .number()
      .optional()
      .describe(
        "number of messages in the whole conversation; absent when it isn't known"
      ),
  }),
});

export const search_messages = defineTool({
  annotations: {
    idempotentHint: true,
    readOnlyHint: true,
  },
  description: [
    "Find specific messages across your Matrix chats by content, sender, time range, or any combination.",
    "Common patterns:",
    "- 'find a chat by something said in it' (URL, keyword, error code, ticket id): pass `query`.",
    "- 'what did X say about Y': pass `sender` and `query`.",
    "- 'what did X write in this chat': use `read_conversation` with `sender` instead, it covers the full history.",
    '`sender` matches a person\'s name or Matrix id, ignoring accents; `"me"` means you.',
    "At least one of `query` or `sender` must be provided. Optional `after`/`before` narrow by time; optional `conversation_id` scopes to a single chat.",
    "Recent messages match on any part of a word. Older ones are found by the server, which matches whole words. A search with only `sender` covers recent messages only.",
    "`truncated: true` means there may be more matches.",
  ].join(" "),
  execute: async (args, { client }) => {
    const limit = clampLimit(
      args.limit,
      DEFAULT_SEARCH_LIMIT,
      MAX_SEARCH_LIMIT
    );
    const result = await client.searchMessages(args.query, {
      after: parseDate(args.after),
      before: parseDate(args.before),
      conversation_id: args.conversation_id,
      limit,
      sender: args.sender,
    });
    const matches = result.matches.map((m) => ({
      ...(m.attachment === undefined ? {} : { attachment: m.attachment }),
      body: m.body,
      conversation_id: m.conversation_id,
      conversation_title: m.conversation_title ?? "Unnamed chat",
      message_id: m.message_id,
      sender: senderLocalpart(m.sender),
      ...(m.sender_name === undefined ? {} : { sender_name: m.sender_name }),
      timestamp: new Date(m.origin_server_ts).toISOString(),
    }));
    const hint =
      matches.length > 0
        ? "Use read_conversation with a conversation_id for full context around a match. Use read_media on a message_id whose match has an `attachment` field."
        : "No messages match the given filters. Try widening `after`/`before`, removing `sender`, or using different keywords.";
    if (args.format === "compact") {
      return textResult([
        `${matches.length} of ${result.total} matches${result.truncated ? " (there may be more)" : ""}. Times are UTC.`,
        ...matches.flatMap((m, i) => {
          const line = `${dayOf(m.timestamp)} ${compactLine({ body: m.body, id: m.message_id, sender: m.sender_name ?? m.sender, timestamp: m.timestamp, type: m.attachment === undefined ? "text" : "file" })}`;
          return matches[i - 1]?.conversation_id === m.conversation_id
            ? [line]
            : [`# ${m.conversation_title} ${m.conversation_id}`, line];
        }),
        ...(matches.length === 0 ? [hint] : []),
      ]);
    }
    return {
      hint,
      matches,
      total: result.total,
      truncated: result.truncated,
    };
  },
  inputSchema: z
    .object({
      after: dateParam(
        "only include messages at or after this ISO date/datetime (e.g. 2025-03-01)"
      ),
      before: dateParam(
        "only include messages before this ISO date/datetime (e.g. 2025-04-01)"
      ),
      conversation_id: z
        .string()
        .optional()
        .describe(
          "optional: scope the search to a single conversation (Matrix room id from `list_conversations`)"
        ),
      format: formatParam,
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_SEARCH_LIMIT)
        .optional()
        .describe(
          `max matches to return (default ${DEFAULT_SEARCH_LIMIT}, max ${MAX_SEARCH_LIMIT})`
        ),
      query: z
        .string()
        .optional()
        .describe(
          "text to look for, ignoring case and accents; optional when `sender` is set"
        ),
      sender: z
        .string()
        .optional()
        .describe('part of the sender\'s name or Matrix id, or "me"'),
    })
    .refine((v) => (v.query ?? "").length > 0 || (v.sender ?? "").length > 0, {
      message: "Provide at least one of `query` or `sender`.",
    }),
  name: "search_messages",
  outputSchema: z.object({
    hint: z.string(),
    matches: z.array(
      z.object({
        attachment: attachmentSchema.optional(),
        body: z.string(),
        conversation_id: z.string(),
        conversation_title: z.string(),
        message_id: z.string(),
        sender: z.string(),
        sender_name: z.string().optional(),
        timestamp: z.string(),
      })
    ),
    total: z
      .number()
      .describe(
        "number of matches found (may exceed `matches.length` because of `limit`)"
      ),
    truncated: z
      .boolean()
      .describe("true if there may be more matches that weren't found"),
  }),
});

export const send_message = defineTool({
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    readOnlyHint: false,
  },
  description: [
    "Sends a plain-text message to a conversation.",
    "Set `reply_to_message_id` to a `message_id` from `read_conversation` to reply to that message.",
  ].join(" "),
  execute: async (args, { client }) => {
    try {
      const result =
        args.reply_to_message_id !== undefined &&
        args.reply_to_message_id !== ""
          ? await client.sendReply(
              args.conversation_id,
              args.reply_to_message_id,
              args.body
            )
          : await client.sendText(args.conversation_id, args.body);
      return {
        hint: "Message sent. Use read_conversation to verify delivery.",
        message_id: result.event_id,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("M_NOT_FOUND")) {
        throw enrichError(
          error,
          "Use list_conversations to find valid conversation IDs."
        );
      }
      if (msg.includes("M_FORBIDDEN")) {
        throw enrichError(
          error,
          "You may not have permission to post in this conversation."
        );
      }
      throw error;
    }
  },
  inputSchema: z.object({
    body: z.string().min(1).describe("plain-text message body"),
    conversation_id: z
      .string()
      .describe("conversation_id from list_conversations"),
    reply_to_message_id: z
      .string()
      .optional()
      .describe("message_id to reply to (from read_conversation messages)"),
  }),
  name: "send_message",
  outputSchema: z.object({
    hint: z.string(),
    message_id: z.string(),
  }),
});
