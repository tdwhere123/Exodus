import { CommandId, RunId, ThreadId } from "@t3tools/contracts";
import type { InternalFault } from "@t3tools/contracts/exodus";
import {
  EvidenceQueryRequest,
  EvidenceQueryResponse,
  ReceiptId,
  RequestId,
  WorkAttemptId,
} from "@t3tools/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export type EvidenceCaller = {
  readonly kind: "authenticated" | "unauthenticated";
};

/**
 * Restricted developer evidence lookup. Provide `layer` (needs `SqlClient`) into
 * `layerWsRpc`, then call `evidence.query(input, { kind: "authenticated" })`
 * only after `EnvironmentAuth.AuthenticatedSession`. Never default the caller
 * to authenticated.
 */
export class EvidenceQuery extends Context.Service<
  EvidenceQuery,
  {
    readonly query: (
      request: EvidenceQueryRequest,
      caller: EvidenceCaller,
    ) => Effect.Effect<EvidenceQueryResponse, InternalFault>;
  }
>()("t3/exodus/evidence/EvidenceQuery") {}

const internalFault: InternalFault = { _tag: "internal_fault" };
const decodeResponse = Schema.decodeUnknownEffect(EvidenceQueryResponse);
const asRequestId = Schema.decodeUnknownOption(RequestId);
const asReceiptId = Schema.decodeUnknownOption(ReceiptId);
const asAttemptId = Schema.decodeUnknownOption(WorkAttemptId);
const asCommandId = Schema.decodeUnknownOption(CommandId);
const asThreadId = Schema.decodeUnknownOption(ThreadId);
const asRunId = Schema.decodeUnknownOption(RunId);

interface ReceiptRow {
  readonly request_id: string;
  readonly receipt_id: string;
  readonly outcome_json: string;
}

interface EventRow {
  readonly command_id: string | null;
  readonly aggregate_kind: string;
  readonly stream_id: string;
  readonly payload_json: string;
  readonly metadata_json: string;
  readonly correlation_id: string | null;
}

interface EffectRow {
  readonly effect_id: string;
  readonly status: string;
  readonly command_id: string;
  readonly thread_id: string;
}

interface BindingRow {
  readonly thread_id: string;
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Nested reads share the EvidenceQuery.query span.

  const readReceipts = Effect.fnUntraced(function* (
    where: "request" | "receipt" | "attempt",
    id: string,
  ) {
    if (where === "request") {
      return yield* sql<ReceiptRow>`
        SELECT request_id, receipt_id, outcome_json
        FROM exodus_command_receipts
        WHERE request_id = ${id}
      `;
    }
    if (where === "receipt") {
      return yield* sql<ReceiptRow>`
        SELECT request_id, receipt_id, outcome_json
        FROM exodus_command_receipts
        WHERE receipt_id = ${id}
      `;
    }
    return yield* sql<ReceiptRow>`
      SELECT request_id, receipt_id, outcome_json
      FROM exodus_command_receipts
      WHERE json_extract(outcome_json, '$.value.attemptId') = ${id}
         OR json_extract(outcome_json, '$.value.workAttemptId') = ${id}
    `;
  });

  const readEvents = Effect.fnUntraced(function* (
    requestId: string | null,
    attemptId: string | null,
  ) {
    const request = requestId ?? "";
    const attempt = attemptId ?? "";
    return yield* sql<EventRow>`
      SELECT command_id, aggregate_kind, stream_id, payload_json, metadata_json, correlation_id
      FROM orchestration_events
      WHERE (
          ${request} <> ''
          AND (
            command_id = ${request}
            OR correlation_id = ${request}
            OR json_extract(payload_json, '$.requestId') = ${request}
            OR json_extract(metadata_json, '$.requestId') = ${request}
          )
        )
        OR (
          ${attempt} <> ''
          AND (
            correlation_id = ${attempt}
            OR json_extract(payload_json, '$.attemptId') = ${attempt}
            OR json_extract(payload_json, '$.workAttemptId') = ${attempt}
            OR json_extract(metadata_json, '$.attemptId') = ${attempt}
            OR json_extract(metadata_json, '$.workAttemptId') = ${attempt}
          )
        )
    `;
  });

  const readEventsByCommands = Effect.fnUntraced(function* (commandIds: ReadonlyArray<string>) {
    if (commandIds.length === 0) return [] as ReadonlyArray<EventRow>;
    return yield* sql<EventRow>`
      SELECT command_id, aggregate_kind, stream_id, payload_json, metadata_json, correlation_id
      FROM orchestration_events
      WHERE command_id IN ${sql.in(commandIds)}
    `;
  });

  const readEffects = Effect.fnUntraced(function* (
    requestId: string | null,
    attemptId: string | null,
    commandIds: ReadonlyArray<string>,
  ) {
    const request = requestId ?? "";
    const attempt = attemptId ?? "";
    const byPayload = yield* sql<EffectRow>`
      SELECT effect_id, status, command_id, thread_id
      FROM orchestration_v2_effect_outbox
      WHERE (
          ${request} <> ''
          AND json_extract(payload_json, '$.requestId') = ${request}
        )
        OR (
          ${attempt} <> ''
          AND (
            json_extract(payload_json, '$.attemptId') = ${attempt}
            OR json_extract(payload_json, '$.workAttemptId') = ${attempt}
          )
        )
    `;
    if (commandIds.length === 0) return byPayload;
    const byCommand = yield* sql<EffectRow>`
      SELECT effect_id, status, command_id, thread_id
      FROM orchestration_v2_effect_outbox
      WHERE command_id IN ${sql.in(commandIds)}
    `;
    return [...byPayload, ...byCommand];
  });

  const readBindings = Effect.fnUntraced(function* (threadIds: ReadonlyArray<string>) {
    if (threadIds.length === 0) return [] as ReadonlyArray<BindingRow>;
    return yield* sql<BindingRow>`
      SELECT thread_id FROM exodus_execution_bindings WHERE thread_id IN ${sql.in(threadIds)}
    `;
  });

  const query = Effect.fn("EvidenceQuery.query")(
    function* (request: EvidenceQueryRequest, caller: EvidenceCaller) {
      if (caller.kind !== "authenticated") return { kind: "unauthorized" } as const;

      const lookupId =
        request.kind === "request"
          ? request.requestId
          : request.kind === "receipt"
            ? request.receiptId
            : request.attemptId;
      const receipts = yield* readReceipts(
        request.kind === "attempt" ? "attempt" : request.kind,
        lookupId,
      );
      let receipt = receipts[0];
      const requestHint =
        request.kind === "request" ? request.requestId : (receipt?.request_id ?? null);
      const attemptHint =
        request.kind === "attempt" ? request.attemptId : attemptIdFromReceipt(receipt);
      let events = yield* readEvents(requestHint, attemptHint);
      if (receipt === undefined) {
        const linkedRequest = firstLinkedRequestId(events);
        if (linkedRequest !== null) {
          receipt = (yield* readReceipts("request", linkedRequest))[0];
          if (receipt !== undefined) {
            events = yield* readEvents(receipt.request_id, attemptHint);
          }
        }
      }

      const commandIds = unique([
        ...events.flatMap((event) => (event.command_id === null ? [] : [event.command_id])),
        ...(receipt === undefined ? [] : [`server:exodus:receipt:${receipt.receipt_id}`]),
      ]);
      const effects = yield* readEffects(
        receipt?.request_id ?? requestHint,
        attemptHint,
        commandIds,
      );
      const nativeCommandIds = unique(
        effects.flatMap((effect) => [
          `server:exodus:dispatch:${effect.effect_id}`,
          `server:exodus:create:${effect.thread_id}`,
        ]),
      );
      const nativeEvents = yield* readEventsByCommands(nativeCommandIds);
      const allEvents = [...events, ...nativeEvents];
      const candidateThreads = unique([
        ...allEvents.flatMap((event) => eventThreadIds(event)),
        ...effects.map((effect) => effect.thread_id),
      ]);
      const bindings = yield* readBindings(candidateThreads);

      if (receipt === undefined && allEvents.length === 0 && effects.length === 0) {
        return { kind: "not_found" } as const;
      }

      const outcome = receipt === undefined ? null : asRecord(receipt.outcome_json);
      const foundAttempt =
        attemptIdFromReceipt(receipt) ?? attemptHint ?? firstAttemptId(allEvents);
      return yield* decodeResponse({
        kind: "found",
        requestId: decodeId(
          asRequestId,
          receipt?.request_id ?? requestHint ?? firstLinkedRequestId(allEvents),
        ),
        receiptId: decodeId(asReceiptId, receipt?.receipt_id ?? null),
        attemptId: decodeId(asAttemptId, foundAttempt),
        receiptOutcome: receiptOutcome(outcome),
        effects: projectEffects(effects),
        native: projectNative(allEvents, effects, bindings),
      });
    },
    Effect.mapError(() => internalFault),
  );

  return EvidenceQuery.of({ query });
});

export const layer = Layer.effect(EvidenceQuery, make);

type EvidenceEffect = {
  readonly effectId: string;
  readonly status: "pending" | "running" | "succeeded" | "failed";
};

function projectEffects(rows: ReadonlyArray<EffectRow>): ReadonlyArray<EvidenceEffect> {
  const seen = new Set<string>();
  const effects: Array<EvidenceEffect> = [];
  for (const row of rows) {
    const status = effectStatus(row.status);
    if (seen.has(row.effect_id) || status === null) continue;
    seen.add(row.effect_id);
    effects.push({ effectId: row.effect_id, status });
  }
  return effects;
}

function effectStatus(status: string): EvidenceEffect["status"] | null {
  if (
    status === "pending" ||
    status === "running" ||
    status === "succeeded" ||
    status === "failed"
  ) {
    return status;
  }
  return null;
}

function projectNative(
  events: ReadonlyArray<EventRow>,
  effects: ReadonlyArray<EffectRow>,
  bindings: ReadonlyArray<BindingRow>,
): Array<{
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
}> {
  const bindingThreads = new Set(bindings.map((row) => row.thread_id));
  const native = new Map<
    string,
    { readonly commandId: CommandId; readonly threadId: ThreadId; readonly runId: RunId | null }
  >();
  const record = (commandIdRaw: string | null, threadRaw: string | null, runRaw: string | null) => {
    const commandId = decodeId(asCommandId, commandIdRaw);
    const threadId = decodeId(asThreadId, threadRaw);
    if (commandId === null || threadId === null) return;
    const runId = decodeId(asRunId, runRaw);
    const existing = native.get(commandId);
    if (existing !== undefined && existing.runId !== null) return;
    native.set(commandId, { commandId, threadId, runId });
  };
  for (const event of events) {
    const payload = asRecord(event.payload_json);
    const metadata = asRecord(event.metadata_json);
    record(
      event.command_id,
      readTrimmed(payload, "threadId") ??
        readTrimmed(metadata, "threadId") ??
        (event.aggregate_kind === "thread" || bindingThreads.has(event.stream_id)
          ? event.stream_id
          : null),
      readTrimmed(payload, "runId") ?? readTrimmed(metadata, "runId"),
    );
  }
  for (const effect of effects) {
    record(effect.command_id, effect.thread_id, null);
  }
  return [...native.values()];
}

function attemptIdFromReceipt(receipt: ReceiptRow | undefined): string | null {
  if (receipt === undefined) return null;
  const value = nested(asRecord(receipt.outcome_json), "value");
  return readTrimmed(value, "attemptId") ?? readTrimmed(value, "workAttemptId");
}

function firstLinkedRequestId(events: ReadonlyArray<EventRow>): string | null {
  for (const event of events) {
    const payload = asRecord(event.payload_json);
    const metadata = asRecord(event.metadata_json);
    const requestId =
      readTrimmed(payload, "requestId") ??
      readTrimmed(metadata, "requestId") ??
      event.correlation_id;
    if (requestId !== null) return requestId;
  }
  return null;
}

function firstAttemptId(events: ReadonlyArray<EventRow>): string | null {
  for (const event of events) {
    const payload = asRecord(event.payload_json);
    const metadata = asRecord(event.metadata_json);
    const attemptId =
      readTrimmed(payload, "attemptId") ??
      readTrimmed(payload, "workAttemptId") ??
      readTrimmed(metadata, "attemptId") ??
      readTrimmed(metadata, "workAttemptId");
    if (attemptId !== null) return attemptId;
  }
  return null;
}

function eventThreadIds(event: EventRow): ReadonlyArray<string> {
  const payload = asRecord(event.payload_json);
  const metadata = asRecord(event.metadata_json);
  return unique(
    [
      readTrimmed(payload, "threadId"),
      readTrimmed(metadata, "threadId"),
      event.aggregate_kind === "thread" ? event.stream_id : null,
    ].filter((id): id is string => id !== null),
  );
}

function receiptOutcome(outcome: JsonRecord | null): "success" | "error" | null {
  const kind = readTrimmed(outcome, "kind");
  return kind === "success" || kind === "error" ? kind : null;
}

type JsonRecord = { readonly [key: string]: unknown };

function asRecord(text: string): JsonRecord | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as JsonRecord;
  } catch {
    return null;
  }
}

function nested(record: JsonRecord | null, key: string): JsonRecord | null {
  if (record === null) return null;
  const value = record[key];
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as JsonRecord;
}

function readTrimmed(record: JsonRecord | null, key: string): string | null {
  if (record === null) return null;
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function decodeId<A>(decode: (value: unknown) => Option.Option<A>, value: string | null): A | null {
  if (value === null) return null;
  return Option.getOrNull(decode(value));
}

function unique(values: ReadonlyArray<string>): ReadonlyArray<string> {
  return [...new Set(values)];
}
