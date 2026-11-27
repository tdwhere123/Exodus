import { NonNegativeInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import {
  ConversationMarkAllReadCommand,
  ConversationMarkAllReadPayload,
  ConversationMarkReadCommand,
  ConversationMarkReadPayload,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { CommandWrite, PreconditionError } from "../../execution/binding/CommandAdmission.ts";
import {
  markConversationAllReadInTx,
  markConversationReadInTx,
  readStateProjectionChange,
  type ReadCursorStoreFailure,
} from "./readCursorStore.ts";

export type ReadCursorCommandTag =
  | typeof ConversationMarkReadCommand
  | typeof ConversationMarkAllReadCommand;

export interface ReadCursorCommandOptions {
  readonly fallbackDeviceSource?: string | undefined;
}

const decodeMarkRead = Schema.decodeUnknownEffect(ConversationMarkReadPayload);
const decodeMarkAllRead = Schema.decodeUnknownEffect(ConversationMarkAllReadPayload);
const decodeTrimmedSource = Schema.decodeUnknownOption(TrimmedNonEmptyString);

function resolveDiagnosticDeviceSource(
  explicit: typeof TrimmedNonEmptyString.Type | null | undefined,
  fallback: string | undefined,
): typeof TrimmedNonEmptyString.Type | null {
  if (explicit !== undefined) return explicit;
  if (fallback === undefined) return null;
  const decoded = decodeTrimmedSource(fallback);
  return decoded._tag === "Some" ? decoded.value : null;
}

function mapReadCursorError(
  error: ReadCursorStoreFailure | SqlError,
): PreconditionError | SqlError {
  if (error._tag === "SqlError") return error;
  return {
    _tag: "target_invalidated",
    detail: {
      _tag: "conversation_read_cursor_invalid",
      conversationId: error.conversationId,
      reason: error.reason,
    },
  };
}

const applyMarkReadCommand = Effect.fn("ConversationReadCursorCommands.markRead")(function* (
  envelope: CommandEnvelope<typeof ConversationMarkReadCommand>,
  options?: ReadCursorCommandOptions,
) {
  const sql = yield* SqlClient.SqlClient;
  const payload = yield* decodeMarkRead(envelope.payload).pipe(
    Effect.mapError((): PreconditionError => ({ _tag: "configuration_unavailable" })),
  );
  const deviceSource = resolveDiagnosticDeviceSource(
    payload.deviceSource,
    options?.fallbackDeviceSource,
  );
  const result = yield* markConversationReadInTx(sql, {
    conversationId: payload.conversationId,
    anchor: payload.anchor,
    deviceSource,
  }).pipe(Effect.mapError(mapReadCursorError));

  return {
    value: result,
    changes: result.advanced ? [readStateProjectionChange(result.readState)] : [],
    effects: [] as const,
  };
});

const applyMarkAllReadCommand = Effect.fn("ConversationReadCursorCommands.markAllRead")(function* (
  envelope: CommandEnvelope<typeof ConversationMarkAllReadCommand>,
  options?: ReadCursorCommandOptions,
) {
  const sql = yield* SqlClient.SqlClient;
  const payload = yield* decodeMarkAllRead(envelope.payload).pipe(
    Effect.mapError((): PreconditionError => ({ _tag: "configuration_unavailable" })),
  );
  const deviceSource = resolveDiagnosticDeviceSource(
    payload.deviceSource,
    options?.fallbackDeviceSource,
  );
  const result = yield* markConversationAllReadInTx(sql, {
    conversationId: payload.conversationId ?? null,
    deviceSource,
  }).pipe(Effect.mapError(mapReadCursorError));

  return {
    value: {
      updatedStates: result.updatedStates,
      advancedCount: NonNegativeInt.make(result.advancedCount),
    },
    changes: result.updatedStates.map(readStateProjectionChange),
    effects: [] as const,
  };
});

export function buildReadCursorCommandWrite<K extends ReadCursorCommandTag>(
  envelope: CommandEnvelope<K>,
  options?: ReadCursorCommandOptions,
): CommandWrite<K>;
export function buildReadCursorCommandWrite(
  envelope: CommandEnvelope<ReadCursorCommandTag>,
  options?: ReadCursorCommandOptions,
): CommandWrite<ReadCursorCommandTag> {
  switch (envelope.command) {
    case ConversationMarkReadCommand:
      return applyMarkReadCommand(envelope, options);
    case ConversationMarkAllReadCommand:
      return applyMarkAllReadCommand(envelope, options);
  }
}
