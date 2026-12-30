import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  type BindingId,
  type BotId,
  type RunId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type { EventSinkV2 } from "../../execution/commit/EventSink.ts";
import { mainMessageDigest } from "../../source/reader/mainMessageSources.ts";
import { canTransferMainRunInTx } from "./mainContextEvidence.ts";
import {
  type MainContextSelection,
  findMainContextByTopicInTx,
  resolveMainSendTargetInTx,
} from "./mainContext.ts";
import type { MainCommandError } from "./mainControl.ts";
import { readCurrentMainBindingInTx, readMainSegmentInTx } from "./mainStore.ts";

export interface MainContextTransfer extends MainContextSelection {
  readonly runId: RunId;
  readonly requestId: RequestId;
}

const originalRequest = Effect.fn("MainContext.originalRequest")(function* (runId: RunId) {
  const sql = yield* SqlClient.SqlClient;
  const [source] = yield* sql<{ botId: BotId; bindingId: BindingId; text: string; digest: string }>`
    SELECT b.bot_id AS botId, b.binding_id AS bindingId, json_extract(m.payload_json,'$.text') AS text, ref.digest
    FROM exodus_execution_snapshots s
    JOIN exodus_execution_bindings b ON b.binding_id = s.binding_id AND b.generation = s.binding_generation
    JOIN exodus_runs r ON r.run_id = s.run_id AND r.thread_id = b.thread_id
    JOIN exodus_messages m ON m.message_id = json_extract(r.payload_json, '$.userMessageId') AND m.run_id = r.run_id
    JOIN exodus_source_refs ref ON ref.source_id = 'main-message:' || m.message_id AND ref.native_scope_id = b.thread_id
    WHERE s.run_id = ${runId} AND b.kind='bot_main' AND b.status='valid' AND m.role='user'
      AND ref.author_kind='user' AND ref.deleted_at IS NULL AND ref.publication_status='committed'
      AND NOT EXISTS (SELECT 1 FROM exodus_main_context_transfers WHERE target_snapshot_id=s.snapshot_id)
      AND NOT EXISTS (SELECT 1 FROM exodus_runs newer WHERE newer.thread_id=r.thread_id AND newer.ordinal > r.ordinal)
  `;
  if (!source || !source.text?.trim() || source.digest !== mainMessageDigest(source.text))
    return undefined;
  return source;
});

export const requestMainContextTransfer = Effect.fn("MainContext.requestTransfer")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
  toolCallId: string,
  targetRequest: { readonly bindingId?: BindingId; readonly topic?: string },
) {
  const sql = yield* SqlClient.SqlClient;
  const current = yield* readCurrentMainBindingInTx(caller.conversationId);
  const source = yield* originalRequest(runId);
  if (
    !current ||
    current.bindingId !== caller.bindingId ||
    current.generation !== caller.generation ||
    source?.bindingId !== current.bindingId ||
    (targetRequest.bindingId === undefined) === (targetRequest.topic === undefined) ||
    !(yield* canTransferMainRunInTx(runId, toolCallId, "request"))
  )
    return false;
  const targetBindingId =
    targetRequest.bindingId ??
    (yield* findMainContextByTopicInTx(current, source.text, targetRequest.topic!));
  if (!targetBindingId || current.bindingId === targetBindingId) return false;
  const target = yield* readMainSegmentInTx(caller.conversationId, caller.botId, {
    bindingId: targetBindingId,
  });
  if (!target) return false;
  const transfer: MainContextTransfer = {
    runId,
    requestId: RequestId.make("continue-" + uuidV4Unsafe()),
    sourceBindingId: current.bindingId,
    pointerVersion: current.pointerVersion,
    targetBindingId,
    targetVersion: target.version,
  };
  yield* resolveMainSendTargetInTx(
    caller.conversationId,
    caller.botId,
    current,
    undefined,
    transfer,
  );
  const [saved] = yield* sql`
    INSERT INTO exodus_main_context_transfers(run_id,tool_call_id,source_binding_id,pointer_version,target_binding_id,target_version,request_id,status)
    VALUES(${runId},${toolCallId},${current.bindingId},${current.pointerVersion},${targetBindingId},${target.version},${transfer.requestId},'pending')
    ON CONFLICT(run_id) DO NOTHING RETURNING request_id`;
  if (saved) return true;
  const [same] = yield* sql`SELECT 1 FROM exodus_main_context_transfers WHERE run_id=${runId}
    AND tool_call_id=${toolCallId} AND target_binding_id=${targetBindingId} AND status='pending'`;
  return !!same;
});

// The claim and the target snapshot, pointer, receipt and outbox entry commit together.
export const claimMainContextTransfer = Effect.fn("MainContext.claimTransfer")(function* (
  transfer: MainContextTransfer,
  text: string,
  snapshotId: ExecutionSnapshotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ toolCallId: string }>`UPDATE exodus_main_context_transfers
    SET status='admitted', target_snapshot_id=${snapshotId}
    WHERE run_id=${transfer.runId} AND request_id=${transfer.requestId} AND status='pending'
      AND source_binding_id=${transfer.sourceBindingId} AND pointer_version=${transfer.pointerVersion}
      AND target_binding_id=${transfer.targetBindingId} AND target_version=${transfer.targetVersion}
    RETURNING tool_call_id AS toolCallId`;
  const source = yield* originalRequest(transfer.runId);
  if (
    !row ||
    source?.bindingId !== transfer.sourceBindingId ||
    source.text !== text ||
    !(yield* canTransferMainRunInTx(transfer.runId, row.toolCallId, "settled"))
  )
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
});

// Capture the journal watermark before scanning pending rows to cover shutdown
// between Pi settlement and dispatch. Repeated notifications reuse one request.
export const followMainContextTransfers = Effect.fn("MainContext.follow")(function* <A>(
  sink: EventSinkV2["Service"],
  sql: SqlClient.SqlClient,
  send: (
    transfer: MainContextTransfer,
    botId: BotId,
    text: string,
  ) => Effect.Effect<A, MainCommandError>,
) {
  const settle = Effect.fn("MainContext.settle")(function* (runId: RunId) {
    const [pending] = yield* sql<MainContextTransfer & { toolCallId: string }>`
      SELECT run_id AS runId,tool_call_id AS toolCallId,source_binding_id AS sourceBindingId,
        pointer_version AS pointerVersion,target_binding_id AS targetBindingId,target_version AS targetVersion,request_id AS requestId
      FROM exodus_main_context_transfers WHERE run_id=${runId} AND status='pending'`;
    if (!pending) return;
    const source = yield* originalRequest(runId);
    if (source && (yield* canTransferMainRunInTx(runId, pending.toolCallId, "settled"))) {
      const rejected = yield* send(pending, source.botId, source.text).pipe(
        Effect.match({ onFailure: (error) => error.commandError._tag, onSuccess: () => undefined }),
      );
      if (!rejected) return;
      if (rejected === "internal_fault" || rejected === "unknown_outcome") {
        // Admission owns the receipt. Reconcile this same request on recovery.
        return yield* Effect.logWarning("Main context admission uncertain", { runId, rejected });
      }
    }
    yield* sql`UPDATE exodus_main_context_transfers SET status='stopped' WHERE run_id=${runId} AND status='pending'`;
  });
  const afterSequence = yield* sink.latestSequence();
  const rows = yield* sql<{
    runId: RunId;
  }>`SELECT t.run_id AS runId FROM exodus_main_context_transfers t
    JOIN exodus_runs r ON r.run_id=t.run_id WHERE t.status='pending' AND r.completed_at IS NOT NULL`;
  yield* Effect.forEach(rows, (row) => settle(row.runId), { discard: true });
  yield* sink
    .stream({ afterSequence, eventType: "run.updated" })
    .pipe(
      Stream.runForEach(({ event }) =>
        event.type === "run.updated" && event.payload.completedAt !== null
          ? settle(event.payload.id)
          : Effect.void,
      ),
    );
});
