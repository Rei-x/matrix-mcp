import type { MatrixToolClient, MessageEvent } from "@/matrix/client";

const PAGE_SIZE = 100;
const MAX_REQUESTS = 40;

export interface HistoryRequest {
  after?: number;
  before?: number;
  conversationId: string;
  cursor?: string;
  limit: number;
  maxChars: number;
  /** Length of one message as it will appear in the response. */
  measure: (event: MessageEvent) => number;
  /** exact mxids; undefined reads everyone */
  senders?: string[];
  /** msgtypes to keep; undefined keeps all */
  types?: ReadonlySet<string>;
}

export interface HistoryResult {
  /** newest first */
  events: MessageEvent[];
  /** continue here for older messages; undefined when there are none in range */
  nextCursor?: string;
}

const isWanted = (event: MessageEvent, request: HistoryRequest): boolean => {
  const ts = event.origin_server_ts;
  return (
    (request.after === undefined || ts >= request.after) &&
    (request.before === undefined || ts < request.before) &&
    (request.types === undefined || request.types.has(event.msgtype))
  );
};

/**
 * Read backwards through the conversation until `limit` matching messages are
 * collected, the response would exceed `maxChars`, or the range ends. A page
 * that doesn't fit is requested again at half the size, so that `nextCursor`
 * always continues exactly after the last returned message.
 */
export const readHistory = async (
  client: MatrixToolClient,
  request: HistoryRequest
): Promise<HistoryResult> => {
  const start =
    request.cursor === undefined && request.before !== undefined
      ? await client.cursorBefore(request.conversationId, request.before)
      : request.cursor;
  if (start === null) {
    return { events: [] };
  }
  const events: MessageEvent[] = [];
  let cursor = start;
  let chars = 0;
  let pageSize = PAGE_SIZE;
  for (let i = 0; i < MAX_REQUESTS && events.length < request.limit; i += 1) {
    const limit = Math.min(pageSize, request.limit - events.length);
    // Each page starts where the previous one ended.
    // eslint-disable-next-line no-await-in-loop
    const page = await client.readMessages(request.conversationId, {
      from: cursor,
      limit,
      senders: request.senders,
    });
    const wanted = page.events.filter((event) => isWanted(event, request));
    const size = wanted.reduce((sum, ev) => sum + request.measure(ev), 0);
    const fits = chars + size <= request.maxChars;
    if (!fits && limit > 1) {
      pageSize = Math.floor(limit / 2);
      continue;
    }
    if (!fits && events.length > 0) {
      break;
    }
    events.push(...wanted);
    chars += size;
    cursor = page.next_batch;
    const { after } = request;
    if (
      cursor === undefined ||
      (after !== undefined &&
        page.events.some((event) => event.origin_server_ts < after))
    ) {
      return { events };
    }
  }
  return { events, nextCursor: cursor };
};
