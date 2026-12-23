import * as sdk from "matrix-js-sdk";
import { SearchOrderBy } from "matrix-js-sdk/lib/@types/search.js";
import { logger as sdkLogger } from "matrix-js-sdk/lib/logger.js";

// matrix-js-sdk uses loglevel internally; silence its noisy default output.
/* eslint-disable @typescript-eslint/no-deprecated, @typescript-eslint/no-unsafe-type-assertion -- loglevel API not in typings; the deprecated `logger` constant is the only handle on the underlying loglevel singleton */
(sdkLogger as unknown as { disableAll: () => void }).disableAll();
/* eslint-enable @typescript-eslint/no-deprecated, @typescript-eslint/no-unsafe-type-assertion */

// --- Public types ---

export interface RoomMember {
  name: string;
  user_id: string;
}

export interface RoomSummary {
  is_direct: boolean;
  /** newest message that is loaded in memory */
  last_message: { body: string; sender_name: string; ts: number } | null;
  /** newest event of any kind, including ones that aren't messages */
  last_message_ts: number | null;
  last_sender_is_me: boolean;
  /** joined members other than you, without the bridge bot */
  members: RoomMember[];
  name: string | null;
  /** chat network behind a bridge, e.g. WhatsApp; null for native Matrix */
  network: string | null;
  recent_message_count: number;
  room_id: string;
  topic: string | null;
}

export interface MessageAttachment {
  dimensions?: { height: number; width: number };
  duration_ms?: number;
  encrypted: boolean;
  filename?: string;
  mimetype: string;
  size_bytes?: number;
}

export interface MessageEvent {
  attachment?: MessageAttachment;
  body: string;
  /** id of the message this one replaces, when it's an edit */
  edits_event_id?: string;
  event_id: string;
  msgtype: string;
  origin_server_ts: number;
  reply_to_event_id?: string;
  sender: string;
  sender_name?: string;
}

export type ReadMediaResult =
  | { data: Uint8Array; mimetype: string; type: "image" }
  | { text: string; type: "description" };

export interface MessagePage {
  events: MessageEvent[];
  next_batch?: string;
}

export interface SendEventResponse {
  event_id: string;
}

export interface MessageMatch {
  attachment?: MessageAttachment;
  body: string;
  conversation_id: string;
  conversation_title: string | null;
  message_id: string;
  origin_server_ts: number;
  sender: string;
  sender_name?: string;
}

export interface MessageSearchResult {
  /** the newest matches, oldest-first within each room, ordered by room recency */
  matches: MessageMatch[];
  /** total number of matches found before applying `limit` */
  total: number;
  /** if true, there may be more matches on the homeserver */
  truncated: boolean;
}

export interface SearchOptions {
  after?: number;
  before?: number;
  conversation_id?: string;
  limit?: number;
  sender?: string;
}

export interface CreateRoomOptions {
  invite?: string[];
  is_direct?: boolean;
  name?: string;
  preset?: sdk.Preset;
  topic?: string;
}

/**
 * The minimal surface the MCP tools depend on. Both the real `MatrixClient`
 * (matrix-js-sdk-backed) and any test/eval fixture must implement this.
 */
export interface MatrixToolClient {
  whoAmI(): { user_id: string };
  listJoinedRooms(): RoomSummary[];
  /** Number of messages in the room, or undefined when history isn't fully loaded. */
  countRoomMessages(roomId: string): number | undefined;
  /** Everyone known in the room, including people who left. */
  listRoomMembers(roomId: string): RoomMember[];
  /**
   * Pagination token to read backwards from `ts`: null when nothing is that
   * old, undefined when the homeserver can't look up events by time.
   */
  cursorBefore(roomId: string, ts: number): Promise<string | null | undefined>;
  readMedia(
    roomId: string,
    eventId: string,
    options?: { variant?: "thumbnail" | "full" }
  ): Promise<ReadMediaResult>;
  readMessages(
    roomId: string,
    options?: { from?: string; limit?: number; senders?: string[] }
  ): Promise<MessagePage>;
  searchMessages(
    query: string | undefined,
    options?: SearchOptions
  ): Promise<MessageSearchResult>;
  sendText(roomId: string, body: string): Promise<SendEventResponse>;
  sendReply(
    roomId: string,
    inReplyToEventId: string,
    body: string
  ): Promise<SendEventResponse>;
}

// --- Helpers ---

const MEMBERSHIP_JOIN = "join";

const isJoined = (room: sdk.Room): boolean =>
  room.getMyMembership() === MEMBERSHIP_JOIN;

const stateString = (
  room: sdk.Room,
  type: string,
  field: string
): string | null => {
  const liveState = room.getLiveTimeline().getState(sdk.EventTimeline.FORWARDS);
  if (liveState === undefined) {
    return null;
  }
  const event = liveState.getStateEvents(type, "");
  if (event === null) {
    return null;
  }
  const content: Record<string, unknown> = event.getContent();
  const value = content[field];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
};

const roomNameOf = (room: sdk.Room): string | null => {
  const trimmed = room.name?.trim();
  return trimmed !== undefined && trimmed !== "" ? trimmed : null;
};

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** Lower-case and strip diacritics, so "lukasz" matches "Łukasz". */
export const foldText = (value: string): string =>
  value
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("ł", "l");

const localpartOf = (userId: string): string =>
  /^@([^:]+):/u.exec(userId)?.[1] ?? userId;

/**
 * Find people by display name or Matrix id; "me" means the syncing user. When
 * someone matches exactly, people who only contain the text are left out, so
 * "rei" doesn't also select "Andrei".
 */
export const findMembers = (
  members: RoomMember[],
  text: string,
  myUserId: string
): RoomMember[] => {
  const needle = foldText(text.trim());
  if (needle === "me") {
    return members.filter((m) => m.user_id === myUserId);
  }
  // The server name is shared by everyone, so it only counts in a full id.
  const keysOf = (m: RoomMember): string[] =>
    [
      m.name,
      localpartOf(m.user_id),
      ...(needle.startsWith("@")
        ? [m.user_id, `@${localpartOf(m.user_id)}`]
        : []),
    ].map(foldText);
  const exact = members.filter((m) => keysOf(m).includes(needle));
  return exact.length > 0
    ? exact
    : members.filter((m) => keysOf(m).some((key) => key.includes(needle)));
};

const BRIDGE_EVENT_TYPES = ["m.bridge", "uk.half-shot.bridge"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object";

const bridgeInfoOf = (
  room: sdk.Room
): { bot?: string; isDirect?: boolean; network: string } | null => {
  const state = room.getLiveTimeline().getState(sdk.EventTimeline.FORWARDS);
  for (const type of BRIDGE_EVENT_TYPES) {
    for (const event of state?.getStateEvents(type) ?? []) {
      const content: Record<string, unknown> = event.getContent();
      const { protocol } = content;
      const network = isRecord(protocol)
        ? (nonEmptyString(protocol.displayname) ?? nonEmptyString(protocol.id))
        : undefined;
      if (network !== undefined) {
        const roomType = nonEmptyString(content["com.beeper.room_type"]);
        return {
          bot: nonEmptyString(content.bridgebot),
          ...(roomType === undefined ? {} : { isDirect: roomType === "dm" }),
          network,
        };
      }
    }
  }
  return null;
};

const memberNameOf = (room: sdk.Room, userId: string): string | undefined =>
  nonEmptyString(room.getMember(userId)?.rawDisplayName?.trim());

/** Newest event of any kind; bridges also touch chats that have no new messages. */
const roomLastTsOf = (room: sdk.Room): number | null => {
  const ts = room.getLastActiveTimestamp();
  return typeof ts === "number" && ts > 0 ? ts : null;
};

const messageBodyOf = (ev: sdk.MatrixEvent): string | null => {
  // matrix-js-sdk's getContent() returns `any`; narrow safely via unknown
  const content: unknown = ev.getContent();
  if (content === null || typeof content !== "object") {
    return null;
  }
  if (!("body" in content)) {
    return null;
  }
  const { body } = content;
  return typeof body === "string" && body !== "" ? body : null;
};

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const THUMBNAIL_W = 512;
const THUMBNAIL_H = 512;
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;

export const MSGTYPE = {
  AUDIO: "m.audio",
  FILE: "m.file",
  IMAGE: "m.image",
  TEXT: "m.text",
  VIDEO: "m.video",
} as const;
export type Msgtype = (typeof MSGTYPE)[keyof typeof MSGTYPE];

const MEDIA_MSGTYPES: ReadonlySet<string> = new Set([
  MSGTYPE.AUDIO,
  MSGTYPE.FILE,
  MSGTYPE.IMAGE,
  MSGTYPE.VIDEO,
]);

/**
 * The initial sync loads only the newest events, so history is complete only
 * when the timeline reaches back to the room's creation.
 */
const hasFullHistory = (room: sdk.Room): boolean =>
  room.getLiveTimeline().getEvents()[0]?.getType() === "m.room.create";

const countRecentMessages = (room: sdk.Room): number => {
  const cutoff = Date.now() - SEVEN_DAYS_MS;
  return room
    .getLiveTimeline()
    .getEvents()
    .filter(
      (ev) =>
        ev.getType() === "m.room.message" &&
        ev.getTs() >= cutoff &&
        messageBodyOf(ev) !== null
    ).length;
};

interface SearchFilters {
  after?: number;
  before?: number;
  needle: string;
  /** exact mxids allowed as sender; undefined allows everyone */
  senders?: ReadonlySet<string>;
}

const messagePassesFilters = (
  message: { body: string; sender: string; ts: number },
  filters: SearchFilters
): boolean => {
  const { body, sender, ts } = message;
  if (filters.senders !== undefined && !filters.senders.has(sender)) {
    return false;
  }
  if (filters.after !== undefined && ts < filters.after) {
    return false;
  }
  if (filters.before !== undefined && ts >= filters.before) {
    return false;
  }
  if (filters.needle !== "" && !foldText(body).includes(filters.needle)) {
    return false;
  }
  return true;
};

const numberField = (value: unknown): number | undefined =>
  typeof value === "number" ? value : undefined;

const mimetypeOf = (info: Record<string, unknown>): string =>
  nonEmptyString(info.mimetype) ?? "application/octet-stream";

const filenameOf = (
  content: Record<string, unknown>,
  fallback?: string
): string | undefined =>
  nonEmptyString(content.filename) ?? nonEmptyString(content.body) ?? fallback;

const buildAttachment = (
  content: Record<string, unknown>,
  msgtype: string
): MessageAttachment | undefined => {
  if (!MEDIA_MSGTYPES.has(msgtype)) {
    return undefined;
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- content.info is sender-supplied JSON; we read fields with typeof guards
  const info = (content.info ?? {}) as Record<string, unknown>;
  const w = numberField(info.w);
  const h = numberField(info.h);
  const size = numberField(info.size);
  const duration = numberField(info.duration);
  const filename = filenameOf(content);
  return {
    ...(w === undefined || h === undefined
      ? {}
      : { dimensions: { height: h, width: w } }),
    ...(duration === undefined ? {} : { duration_ms: duration }),
    encrypted: content.file !== undefined,
    ...(filename === undefined ? {} : { filename }),
    mimetype: mimetypeOf(info),
    ...(size === undefined ? {} : { size_bytes: size }),
  };
};

const extractReplyTo = (
  content: Record<string, unknown>
): string | undefined => {
  const relatesTo = content["m.relates_to"];
  if (
    relatesTo === null ||
    relatesTo === undefined ||
    typeof relatesTo !== "object"
  ) {
    return undefined;
  }
  const inReplyTo = (relatesTo as Record<string, unknown>)["m.in_reply_to"]; // eslint-disable-line @typescript-eslint/no-unsafe-type-assertion -- narrowed by typeof check above
  if (
    inReplyTo === null ||
    inReplyTo === undefined ||
    typeof inReplyTo !== "object"
  ) {
    return undefined;
  }
  const eventId = (inReplyTo as Record<string, unknown>).event_id; // eslint-disable-line @typescript-eslint/no-unsafe-type-assertion -- narrowed by typeof check above
  return typeof eventId === "string" ? eventId : undefined;
};

const extractEditOf = (
  content: Record<string, unknown>
): string | undefined => {
  const relatesTo = content["m.relates_to"];
  return isRecord(relatesTo) && relatesTo.rel_type === "m.replace"
    ? nonEmptyString(relatesTo.event_id)
    : undefined;
};

const ENCRYPTED_PLACEHOLDER = "[encrypted message, content not readable]";

interface RawEvent {
  content?: unknown;
  event_id: string;
  origin_server_ts: number;
  sender: string;
  type: string;
}

const rawEventOf = (ev: sdk.MatrixEvent): RawEvent => ({
  content: ev.isEncrypted() ? ev.getWireContent() : ev.getContent(),
  event_id: ev.getId() ?? "",
  origin_server_ts: ev.getTs(),
  sender: ev.getSender() ?? "",
  type: ev.getWireType(),
});

/** Convert a raw timeline event; null when it has nothing to show. */
const toMessageEvent = (
  room: sdk.Room | null,
  ev: RawEvent
): MessageEvent | null => {
  const content = isRecord(ev.content) ? ev.content : {};
  const senderName = room === null ? undefined : memberNameOf(room, ev.sender);
  const base = {
    event_id: ev.event_id,
    origin_server_ts: ev.origin_server_ts,
    sender: ev.sender,
    ...(senderName === undefined ? {} : { sender_name: senderName }),
  };
  if (ev.type === "m.room.encrypted") {
    // A redacted event has no ciphertext left.
    return content.algorithm === undefined
      ? null
      : { ...base, body: ENCRYPTED_PLACEHOLDER, msgtype: "encrypted" };
  }
  const body = nonEmptyString(content.body);
  if (body === undefined) {
    return null;
  }
  const msgtype =
    ev.type === "m.sticker"
      ? "sticker"
      : (nonEmptyString(content.msgtype) ?? MSGTYPE.TEXT);
  const replyTo = extractReplyTo(content);
  const edits = extractEditOf(content);
  const attachment = buildAttachment(content, msgtype);
  return {
    ...base,
    ...(attachment === undefined ? {} : { attachment }),
    body,
    ...(edits === undefined ? {} : { edits_event_id: edits }),
    msgtype,
    ...(replyTo === undefined ? {} : { reply_to_event_id: replyTo }),
  };
};

const lastMessageOf = (room: sdk.Room): MessageEvent | null => {
  const events = room.getLiveTimeline().getEvents();
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev === undefined) {
      continue;
    }
    const message = toMessageEvent(room, rawEventOf(ev));
    if (message !== null) {
      return message;
    }
  }
  return null;
};

const knownMembersOf = (room: sdk.Room): RoomMember[] =>
  room.getMembers().map((m) => ({
    name: memberNameOf(room, m.userId) ?? m.userId,
    user_id: m.userId,
  }));

const summarizeRoom = (room: sdk.Room, myUserId: string): RoomSummary => {
  const bridge = bridgeInfoOf(room);
  const members = room
    .getJoinedMembers()
    .filter((m) => m.userId !== myUserId && m.userId !== bridge?.bot)
    .map((m) => ({
      name: memberNameOf(room, m.userId) ?? m.userId,
      user_id: m.userId,
    }));
  const last = lastMessageOf(room);
  return {
    is_direct: bridge?.isDirect ?? members.length === 1,
    last_message:
      last === null
        ? null
        : {
            body: last.body,
            sender_name: last.sender_name ?? last.sender,
            ts: last.origin_server_ts,
          },
    last_message_ts: roomLastTsOf(room),
    last_sender_is_me: last?.sender === myUserId,
    members,
    name: roomNameOf(room),
    network: bridge?.network ?? null,
    recent_message_count: countRecentMessages(room),
    room_id: room.roomId,
    topic: stateString(room, "m.room.topic", "topic"),
  };
};

const KIB = 1024;
const MIB = KIB * 1024;
const GIB = MIB * 1024;

const formatHumanSize = (bytes: number): string => {
  if (bytes >= GIB) {
    return `${(bytes / GIB).toFixed(1)} GB`;
  }
  if (bytes >= MIB) {
    return `${(bytes / MIB).toFixed(1)} MB`;
  }
  if (bytes >= KIB) {
    return `${(bytes / KIB).toFixed(1)} KB`;
  }
  return `${bytes.toString(10)} B`;
};

const validateMediaContent = (
  content: Record<string, unknown>,
  msgtype: string
): string => {
  if (!MEDIA_MSGTYPES.has(msgtype)) {
    throw new Error("Matrix API error: event is not a media message");
  }
  if (content.file !== undefined) {
    throw new Error(
      "Matrix API error: encrypted attachments not supported in this build"
    );
  }
  const mxcUrl = content.url;
  if (typeof mxcUrl !== "string") {
    throw new TypeError("Matrix API error: media event missing url");
  }
  return mxcUrl;
};

/**
 * Format the user-facing description we return for `m.file`/`m.audio`/`m.video`
 * attachments — this build can't render their bytes inline. Shared with the
 * fixture so the wording can't drift.
 */
export const describeNonImageAttachment = (parts: {
  filename?: string;
  mimetype: string;
  sizeBytes?: number;
}): string => {
  const name = parts.filename ?? "(unnamed)";
  const size =
    parts.sizeBytes === undefined
      ? "size unknown"
      : formatHumanSize(parts.sizeBytes);
  return `Attachment: ${name} (${parts.mimetype}, ${size}). This build can only render m.image as an image; other types are referenced but not downloaded.`;
};

const describeNonImageContent = (content: Record<string, unknown>): string => {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- content.info is sender-supplied JSON; we read fields with typeof guards
  const info = (content.info ?? {}) as Record<string, unknown>;
  return describeNonImageAttachment({
    filename: filenameOf(content),
    mimetype: mimetypeOf(info),
    sizeBytes: numberField(info.size),
  });
};

const toMatch = (room: sdk.Room, ev: RawEvent): MessageMatch | null => {
  const message = toMessageEvent(room, ev);
  if (message === null) {
    return null;
  }
  return {
    ...(message.attachment === undefined
      ? {}
      : { attachment: message.attachment }),
    body: message.body,
    conversation_id: room.roomId,
    conversation_title: roomNameOf(room),
    message_id: message.event_id,
    origin_server_ts: message.origin_server_ts,
    sender: message.sender,
    ...(message.sender_name === undefined
      ? {}
      : { sender_name: message.sender_name }),
  };
};

const MESSAGE_EVENT_TYPES = ["m.room.message", "m.room.encrypted", "m.sticker"];

const SEARCH_MAX_PAGES = 5;

const formatMatrixError = (err: unknown): Error => {
  if (err instanceof sdk.MatrixError) {
    const status = err.httpStatus ?? "?";
    const code = err.errcode ?? "M_UNKNOWN";
    const detail = err.data?.error ?? err.message;
    return new Error(`Matrix API error ${status}: ${code} ${detail}`);
  }
  if (err instanceof Error) {
    return new Error(`Matrix API error: ${err.message}`);
  }
  return new Error(`Matrix API error: ${String(err)}`);
};

const wrap = async <T>(promise: Promise<T>): Promise<T> => {
  try {
    return await promise;
  } catch (error) {
    throw formatMatrixError(error);
  }
};

// --- Client ---

export class MatrixClient implements MatrixToolClient {
  private readonly accessToken: string;
  private readonly sdkClient: sdk.MatrixClient;
  private startPromise: Promise<void> | null = null;

  constructor(baseUrl: string, accessToken: string) {
    this.accessToken = accessToken;
    this.sdkClient = sdk.createClient({
      accessToken,
      baseUrl,
    });
  }

  /** Begin syncing and resolve once the initial sync (PREPARED) completes. */
  async start(): Promise<void> {
    this.startPromise ??= this.startInternal();
    await this.startPromise;
  }

  private async startInternal(): Promise<void> {
    // Establish our user id before sync starts so the SDK can build Room
    // objects with correct membership for the syncing user.
    if (this.sdkClient.getUserId() === null) {
      const me = await wrap(this.sdkClient.whoami());
      this.sdkClient.credentials.userId = me.user_id;
    }
    const { promise, resolve, reject } = Promise.withResolvers<null>();
    // eslint-disable-next-line promise/prefer-await-to-callbacks -- bridging matrix-js-sdk's event-driven sync lifecycle into a promise
    const onSync = (
      state: sdk.SyncState,
      _prev: sdk.SyncState | null,
      data?: sdk.SyncStateData
    ): void => {
      if (state === sdk.SyncState.Prepared || state === sdk.SyncState.Syncing) {
        resolve(null);
        return;
      }
      if (state === sdk.SyncState.Error) {
        reject(data?.error ?? new Error("Initial Matrix sync failed"));
      }
    };
    this.sdkClient.on(sdk.ClientEvent.Sync, onSync);
    try {
      await this.sdkClient.startClient({ initialSyncLimit: 20 });
      await promise;
    } finally {
      this.sdkClient.off(sdk.ClientEvent.Sync, onSync);
    }
  }

  stop(): void {
    this.sdkClient.stopClient();
    this.startPromise = null;
  }

  // --- Identity ---

  whoAmI(): { user_id: string } {
    return { user_id: this.sdkClient.getSafeUserId() };
  }

  // --- Rooms (read from synced in-memory state) ---

  listJoinedRooms(): RoomSummary[] {
    const myUserId = this.sdkClient.getSafeUserId();
    return this.sdkClient
      .getRooms()
      .filter(isJoined)
      .map((room) => summarizeRoom(room, myUserId));
  }

  listRoomMembers(roomId: string): RoomMember[] {
    const room = this.sdkClient.getRoom(roomId);
    return room === null ? [] : knownMembersOf(room);
  }

  async cursorBefore(
    roomId: string,
    ts: number
  ): Promise<string | null | undefined> {
    try {
      const { event_id } = await this.sdkClient.timestampToEvent(
        roomId,
        ts,
        sdk.Direction.Backward
      );
      const context = await this.sdkClient.http.authedRequest<{
        end?: string;
      }>(
        sdk.Method.Get,
        `/rooms/${encodeURIComponent(roomId)}/context/${encodeURIComponent(event_id)}`,
        { limit: "0" }
      );
      return context.end;
    } catch (error) {
      if (error instanceof sdk.MatrixError && error.errcode === "M_NOT_FOUND") {
        return null;
      }
      if (
        error instanceof sdk.MatrixError &&
        error.errcode === "M_UNRECOGNIZED"
      ) {
        return undefined;
      }
      throw formatMatrixError(error);
    }
  }

  countRoomMessages(roomId: string): number | undefined {
    const room = this.sdkClient.getRoom(roomId);
    if (room === null || !isJoined(room) || !hasFullHistory(room)) {
      return undefined;
    }
    return room
      .getLiveTimeline()
      .getEvents()
      .filter(
        (ev) => ev.getType() === "m.room.message" && messageBodyOf(ev) !== null
      ).length;
  }

  getRoom(roomId: string): RoomSummary | null {
    const room = this.sdkClient.getRoom(roomId);
    if (room === null || !isJoined(room)) {
      return null;
    }
    return summarizeRoom(room, this.sdkClient.getSafeUserId());
  }

  /**
   * Resolve once a room appears in the synced in-memory state. Useful in tests
   * after createRoom: the room only enters the store on the next /sync tick.
   */
  async waitForRoom(roomId: string, timeoutMs = 10_000): Promise<void> {
    if (this.sdkClient.getRoom(roomId) !== null) {
      return;
    }
    const client = this.sdkClient;
    const { promise, resolve, reject } = Promise.withResolvers<null>();
    const handle: { timer: ReturnType<typeof setTimeout> | null } = {
      timer: null,
    };
    // eslint-disable-next-line promise/prefer-await-to-callbacks -- bridging matrix-js-sdk's Room event into a promise
    const onRoom = (room: sdk.Room): void => {
      if (room.roomId !== roomId) {
        return;
      }
      if (handle.timer !== null) {
        clearTimeout(handle.timer);
      }
      client.off(sdk.ClientEvent.Room, onRoom);
      resolve(null);
    };
    handle.timer = setTimeout(() => {
      client.off(sdk.ClientEvent.Room, onRoom);
      reject(new Error(`Timed out waiting for room ${roomId}`));
    }, timeoutMs);
    client.on(sdk.ClientEvent.Room, onRoom);
    await promise;
  }

  // --- Messages ---

  async readMessages(
    roomId: string,
    options: { from?: string; limit?: number; senders?: string[] } = {}
  ): Promise<MessagePage> {
    const limit = options.limit ?? 50;
    const filter = new sdk.Filter(this.sdkClient.getUserId());
    filter.setDefinition({
      room: {
        timeline: {
          ...(options.senders === undefined
            ? {}
            : { senders: options.senders }),
          types: MESSAGE_EVENT_TYPES,
        },
      },
    });
    const result = await wrap(
      this.sdkClient.createMessagesRequest(
        roomId,
        options.from ?? null,
        limit,
        sdk.Direction.Backward,
        filter
      )
    );
    const room = this.sdkClient.getRoom(roomId);
    return {
      events: result.chunk
        .map((ev) => toMessageEvent(room, ev))
        .filter((ev) => ev !== null),
      ...(typeof result.end === "string" ? { next_batch: result.end } : {}),
    };
  }

  /**
   * Search message bodies. Combines a substring match over the messages in
   * memory (the newest ones in each room) with the homeserver's word search
   * over the full history. Without a query there is nothing to send to the
   * homeserver, so a sender-only search covers just the messages in memory.
   */
  async searchMessages(
    query: string | undefined,
    options: SearchOptions = {}
  ): Promise<MessageSearchResult> {
    const limit = options.limit ?? 20;
    const needle = foldText(query?.trim() ?? "");
    const senderNeedle = foldText(options.sender?.trim() ?? "");
    if (needle === "" && senderNeedle === "") {
      return { matches: [], total: 0, truncated: false };
    }
    const rooms = this.roomsToSearch(options.conversation_id);
    const myUserId = this.sdkClient.getSafeUserId();
    const senders =
      senderNeedle === ""
        ? undefined
        : new Set(
            findMembers(
              rooms.flatMap(knownMembersOf),
              senderNeedle,
              myUserId
            ).map((m) => m.user_id)
          );
    const filters = {
      after: options.after,
      before: options.before,
      needle,
      senders,
    };
    const found = new Map(
      rooms
        .flatMap((room) => this.searchLoaded(room, filters))
        .map((m) => [m.message_id, m])
    );
    let truncated = rooms.some((room) => !hasFullHistory(room));
    if (needle !== "" && truncated && senders?.size !== 0) {
      const remote = await this.searchServer(query ?? "", rooms, filters);
      for (const match of remote.matches) {
        found.set(match.message_id, match);
      }
      ({ truncated } = remote);
    }
    const newest = [...found.values()]
      .toSorted((a, b) => b.origin_server_ts - a.origin_server_ts)
      .slice(0, limit)
      .toReversed();
    return {
      matches: rooms.flatMap((room) =>
        newest.filter((m) => m.conversation_id === room.roomId)
      ),
      total: found.size,
      truncated,
    };
  }

  /** Joined rooms, most recently active first. */
  private roomsToSearch(roomId: string | undefined): sdk.Room[] {
    const rooms =
      roomId === undefined
        ? this.sdkClient.getRooms()
        : [this.sdkClient.getRoom(roomId)];
    return rooms
      .filter((r) => r !== null)
      .filter(isJoined)
      .toSorted((a, b) => (roomLastTsOf(b) ?? 0) - (roomLastTsOf(a) ?? 0));
  }

  // eslint-disable-next-line class-methods-use-this -- grouped with the other search steps
  private searchLoaded(room: sdk.Room, filters: SearchFilters): MessageMatch[] {
    return room
      .getLiveTimeline()
      .getEvents()
      .filter((ev) => ev.getType() === "m.room.message")
      .map((ev) => toMatch(room, rawEventOf(ev)))
      .filter((m) => m !== null)
      .filter((m) =>
        messagePassesFilters(
          { body: m.body, sender: m.sender, ts: m.origin_server_ts },
          filters
        )
      );
  }

  private async searchServer(
    query: string,
    rooms: sdk.Room[],
    filters: SearchFilters
  ): Promise<{ matches: MessageMatch[]; truncated: boolean }> {
    const byId = new Map(rooms.map((room) => [room.roomId, room]));
    const matches: MessageMatch[] = [];
    let nextBatch: string | undefined;
    for (let page = 0; page < SEARCH_MAX_PAGES; page += 1) {
      let response: sdk.ISearchResponse;
      try {
        // Each page continues from the previous one's token.
        // eslint-disable-next-line no-await-in-loop
        response = await this.sdkClient.search({
          body: {
            search_categories: {
              room_events: {
                filter: {
                  limit: 100,
                  ...(rooms.length === 1
                    ? { rooms: rooms.map((r) => r.roomId) }
                    : {}),
                  ...(filters.senders === undefined
                    ? {}
                    : { senders: [...filters.senders] }),
                },
                keys: ["content.body"],
                order_by: SearchOrderBy.Recent,
                search_term: query,
              },
            },
          },
          ...(nextBatch === undefined ? {} : { next_batch: nextBatch }),
        });
      } catch {
        // Search can be disabled on the homeserver; matches found in memory
        // still count, but the result isn't complete.
        return { matches, truncated: true };
      }
      const { next_batch, results = [] } =
        response.search_categories.room_events;
      for (const { result } of results) {
        const room = byId.get(result.room_id);
        const match = room === undefined ? null : toMatch(room, result);
        if (
          match !== null &&
          messagePassesFilters(
            { body: "", sender: match.sender, ts: match.origin_server_ts },
            { ...filters, needle: "" }
          )
        ) {
          matches.push(match);
        }
      }
      const oldest = results.at(-1)?.result.origin_server_ts ?? 0;
      nextBatch = next_batch;
      if (
        nextBatch === undefined ||
        nextBatch === null ||
        results.length === 0 ||
        (filters.after !== undefined && oldest < filters.after)
      ) {
        return { matches, truncated: false };
      }
    }
    return { matches, truncated: true };
  }

  /**
   * Fetch a media attachment from a Matrix room. For `m.image`, downloads the
   * bytes (thumbnail by default) and returns them. For `m.file` / `m.audio` /
   * `m.video`, returns a textual description — this build doesn't render
   * non-image media. Encrypted attachments (`content.file`) are rejected.
   */
  async readMedia(
    roomId: string,
    eventId: string,
    options: { variant?: "thumbnail" | "full" } = {}
  ): Promise<ReadMediaResult> {
    const content = await this.eventContent(roomId, eventId);
    const msgtype = nonEmptyString(content.msgtype) ?? "";
    const mxcUrl = validateMediaContent(content, msgtype);
    if (msgtype !== MSGTYPE.IMAGE) {
      return {
        text: describeNonImageContent(content),
        type: "description",
      };
    }
    const httpUrl = this.resolveMediaUrl(
      mxcUrl,
      options.variant ?? "thumbnail"
    );
    const { buffer, headerMime } = await this.downloadMedia(httpUrl);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- content.info is sender-supplied JSON; we read fields with typeof guards
    const info = (content.info ?? {}) as Record<string, unknown>;
    // Thumbnails are often re-encoded, so the response header describes the
    // returned bytes better than the sender's original mimetype.
    const mimetype =
      headerMime?.startsWith("image/") === true
        ? headerMime
        : (nonEmptyString(info.mimetype) ??
          headerMime ??
          "application/octet-stream");
    return { data: new Uint8Array(buffer), mimetype, type: "image" };
  }

  /** Read an event from synced state, or from the server when it's older. */
  private async eventContent(
    roomId: string,
    eventId: string
  ): Promise<Record<string, unknown>> {
    const room = this.sdkClient.getRoom(roomId);
    if (room === null || !isJoined(room)) {
      throw new Error("Matrix API error: room not joined or not found");
    }
    for (const ts of room.getTimelineSets()) {
      const event = ts.findEventById(eventId);
      if (event !== undefined) {
        return event.getContent();
      }
    }
    const fetched = await wrap(this.sdkClient.fetchRoomEvent(roomId, eventId));
    return fetched.content ?? {};
  }

  private resolveMediaUrl(
    mxcUrl: string,
    variant: "thumbnail" | "full"
  ): string {
    const isThumbnail = variant === "thumbnail";
    const httpUrl = this.sdkClient.mxcUrlToHttp(
      mxcUrl,
      isThumbnail ? THUMBNAIL_W : undefined,
      isThumbnail ? THUMBNAIL_H : undefined,
      isThumbnail ? "scale" : undefined,
      false,
      true,
      true
    );
    if (httpUrl === null) {
      throw new Error("Matrix API error: failed to resolve mxc url");
    }
    return httpUrl;
  }

  private async downloadMedia(
    httpUrl: string
  ): Promise<{ buffer: ArrayBuffer; headerMime: string | undefined }> {
    const response = await fetch(httpUrl, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(
        `Matrix API error ${response.status}: media download failed`
      );
    }
    const lenHeader = response.headers.get("content-length");
    const declaredLen =
      lenHeader === null ? null : Number.parseInt(lenHeader, 10);
    if (
      declaredLen !== null &&
      !Number.isNaN(declaredLen) &&
      declaredLen > MAX_MEDIA_BYTES
    ) {
      throw new Error("Matrix API error: media exceeds size limit");
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_MEDIA_BYTES) {
      throw new Error("Matrix API error: media exceeds size limit");
    }
    const headerMime = response.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim();
    return { buffer, headerMime: nonEmptyString(headerMime) };
  }

  async sendText(roomId: string, body: string): Promise<SendEventResponse> {
    const result = await wrap(this.sdkClient.sendTextMessage(roomId, body));
    return { event_id: result.event_id };
  }

  async sendReply(
    roomId: string,
    inReplyToEventId: string,
    body: string
  ): Promise<SendEventResponse> {
    const result = await wrap(
      this.sdkClient.sendMessage(roomId, {
        body,
        "m.relates_to": {
          "m.in_reply_to": { event_id: inReplyToEventId },
        },
        msgtype: sdk.MsgType.Text,
      })
    );
    return { event_id: result.event_id };
  }

  // --- Test/admin helpers ---

  async createRoom(options: CreateRoomOptions): Promise<{ room_id: string }> {
    const result = await wrap(this.sdkClient.createRoom(options));
    return { room_id: result.room_id };
  }

  async leaveRoom(roomId: string): Promise<void> {
    await wrap(this.sdkClient.leave(roomId));
  }

  async forgetRoom(roomId: string): Promise<void> {
    await wrap(this.sdkClient.forget(roomId));
  }
}
