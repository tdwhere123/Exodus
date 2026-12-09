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
    parsed.turnItemId.trim().length === 0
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
  };
}
