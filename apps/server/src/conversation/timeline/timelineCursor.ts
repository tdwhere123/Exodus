import { TimelineWindowCursor } from "@exodus/contracts/conversation";
import {
  BindingId,
  ConversationId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";

export interface TimelineWindowCursorPayload {
  readonly v: 1;
  readonly conversationId: ConversationId;
  readonly snapshotVersion: number;
  readonly displayOrder: number;
  readonly bindingId: BindingId;
  readonly threadId: ThreadId;
  readonly turnItemId: TurnItemId;
  readonly matterId?: string;
}

const TIMELINE_CURSOR_MAX_LENGTH = 4_096;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeBase64UrlUtf8(input: string): string {
  const bytes = textEncoder.encode(input);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64UrlUtf8(input: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = padded.length % 4;
  if (remainder === 1) return null;
  const base64 = remainder === 0 ? padded : padded + "=".repeat(4 - remainder);
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return textDecoder.decode(bytes);
  } catch {
    return null;
  }
}

export function encodeTimelineWindowCursor(
  payload: Omit<TimelineWindowCursorPayload, "v">,
): TimelineWindowCursor {
  const encoded = encodeBase64UrlUtf8(
    JSON.stringify({
      v: 1,
      conversationId: payload.conversationId,
      snapshotVersion: payload.snapshotVersion,
      displayOrder: payload.displayOrder,
      bindingId: payload.bindingId,
      threadId: payload.threadId,
      turnItemId: payload.turnItemId,
      ...(payload.matterId === undefined ? {} : { matterId: payload.matterId }),
    } satisfies TimelineWindowCursorPayload),
  );
  return TimelineWindowCursor.make(encoded);
}

export function decodeTimelineWindowCursor(cursor: string): TimelineWindowCursorPayload | null {
  if (cursor.length === 0 || cursor.length > TIMELINE_CURSOR_MAX_LENGTH) return null;
  const utf8 = decodeBase64UrlUtf8(cursor);
  if (utf8 === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8) as unknown;
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("v" in parsed) ||
    parsed.v !== 1 ||
    !("conversationId" in parsed) ||
    typeof parsed.conversationId !== "string" ||
    parsed.conversationId.trim().length === 0 ||
    !("snapshotVersion" in parsed) ||
    typeof parsed.snapshotVersion !== "number" ||
    !Number.isInteger(parsed.snapshotVersion) ||
    parsed.snapshotVersion < 0 ||
    !("displayOrder" in parsed) ||
    typeof parsed.displayOrder !== "number" ||
    !Number.isInteger(parsed.displayOrder) ||
    parsed.displayOrder < 0 ||
    !("bindingId" in parsed) ||
    typeof parsed.bindingId !== "string" ||
    parsed.bindingId.trim().length === 0 ||
    !("threadId" in parsed) ||
    typeof parsed.threadId !== "string" ||
    parsed.threadId.trim().length === 0 ||
    !("turnItemId" in parsed) ||
    typeof parsed.turnItemId !== "string" ||
    parsed.turnItemId.trim().length === 0 ||
    ("matterId" in parsed &&
      (typeof parsed.matterId !== "string" || parsed.matterId.trim().length === 0))
  ) {
    return null;
  }
  return {
    v: 1,
    conversationId: ConversationId.make(parsed.conversationId),
    snapshotVersion: parsed.snapshotVersion,
    displayOrder: parsed.displayOrder,
    bindingId: BindingId.make(parsed.bindingId),
    threadId: ThreadId.make(parsed.threadId),
    turnItemId: TurnItemId.make(parsed.turnItemId),
    ...("matterId" in parsed && typeof parsed.matterId === "string"
      ? { matterId: parsed.matterId }
      : {}),
  };
}

import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { encodeIdList } from "../../execution/projection/codecs.ts";

interface SnapshotVersionRow {
  readonly exodus_seq: number;
  readonly thread_seq: number;
  readonly binding_versions: number;
  readonly anchor_versions: number;
  readonly fork_versions: number;
  readonly work_versions: number;
}

export const readTimelineSnapshotVersionInTx = Effect.fn(
  "ExodusTimelineQuery.readSnapshotVersionInTx",
)(function* (
  sql: SqlClient.SqlClient,
  conversationId: ConversationId,
  threadIds: ReadonlyArray<ThreadId>,
) {
  const encodedThreads = encodeIdList([...new Set(threadIds)]);
  const [row] = yield* sql<SnapshotVersionRow>`
    SELECT
      COALESCE((SELECT MAX(sequence) FROM exodus_domain_events WHERE aggregate_kind = 'exodus'), 0) AS exodus_seq,
      COALESCE((
        SELECT MAX(sequence) FROM exodus_domain_events
        WHERE aggregate_kind = 'thread'
          AND stream_id IN (SELECT value FROM json_each(${encodedThreads}))
      ), 0) AS thread_seq,
      COALESCE((
        SELECT SUM(version) FROM exodus_execution_bindings
        WHERE conversation_id = ${conversationId}
      ), 0) AS binding_versions,
      COALESCE((
        SELECT SUM(version) FROM exodus_chapter_anchors
        WHERE conversation_id = ${conversationId}
      ), 0) AS anchor_versions,
      COALESCE((
        SELECT SUM(version) FROM exodus_forks
        WHERE origin_conversation_id = ${conversationId}
      ), 0) AS fork_versions,
      COALESCE((
        SELECT SUM(version) FROM exodus_work_items
        WHERE origin_conversation_id = ${conversationId}
      ), 0) AS work_versions
  `;
  if (row === undefined) return 0;
  return (
    row.exodus_seq +
    row.thread_seq +
    row.binding_versions +
    row.anchor_versions +
    row.fork_versions +
    row.work_versions
  );
});
