import type { AuthMcpClientAccess } from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import { WorkRuntimeRequestResponse, type RemoteUsageReport } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { RemoteWorkerDiff } from "./artifacts/remoteWorkerDiff.ts";

export const RemoteWorkerAcceptInput = Schema.Struct({
  receiptKey: Schema.String,
  /** Exact alias in the authenticated peer's namespace, never a receiver Bot identity. */
  delegatedBotId: Schema.String,
  workspaceStrategy: Schema.Literals(["project_root", "worktree", "isolated_scratch"]),
  projectId: Schema.NullOr(Schema.String),
  prompt: Schema.String,
  allowedToolIds: Schema.Array(ToolId),
  completionWake: Schema.Literals(["origin", "never"]),
});
export type RemoteWorkerAcceptInput = typeof RemoteWorkerAcceptInput.Type;

export const RemoteWorkerAnswerInput = Schema.Struct({
  receiptKey: Schema.String,
  returnId: Schema.String,
  runId: Schema.String,
  response: WorkRuntimeRequestResponse,
});
export type RemoteWorkerAnswerInput = typeof RemoteWorkerAnswerInput.Type;

/** A paired host, taken from its verified MCP session. The receipt key is not this identity. */
export interface RemotePeerCaller {
  readonly sessionId: string;
  readonly access: AuthMcpClientAccess;
}

/**
 * What the target executor reports after it has a workspace and has accepted the task.
 * A lease row is a cache of one of these receipts. It is not the receipt.
 */
export interface ExecutorReceipt {
  readonly phase: "running" | "completed" | "failed" | "cancelled";
  readonly threadId: string;
  readonly bindingId: string;
  readonly runId: string;
  readonly workspacePath: string;
  /** Receiver-side project root attested by the workspace preparer when cwd differs. */
  readonly projectRoot?: string;
  readonly resultText: string | null;
  readonly diffRef: string | null;
  /** Receiver-only bytes in the native receipt, never in a lease response. */
  readonly diff?: RemoteWorkerDiff;
  readonly commitRef: string | null;
  readonly usage: RemoteUsageReport | null;
  readonly returns: ReadonlyArray<RemoteWorkerReturn>;
}

export const RemoteLeasePhase = Schema.Literals([
  "running",
  "completed",
  "failed",
  "cancelled",
  "unknown",
]);
export type RemoteLeasePhase = typeof RemoteLeasePhase.Type;

export const RemoteWorkerReturn = Schema.Struct({
  returnId: Schema.String,
  kind: Schema.Literals(["approval", "question"]),
  audience: Schema.Literals(["user", "bot"]),
  prompt: Schema.String,
});
export type RemoteWorkerReturn = typeof RemoteWorkerReturn.Type;

export const RemoteLeaseView = Schema.Struct({
  receiptKey: Schema.String,
  phase: RemoteLeasePhase,
  threadId: Schema.NullOr(Schema.String),
  bindingId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  workspacePath: Schema.NullOr(Schema.String),
  workspaceStrategy: Schema.NullOr(Schema.String),
  remoteProjectId: Schema.NullOr(Schema.String),
  resultText: Schema.NullOr(Schema.String),
  diffRef: Schema.NullOr(Schema.String),
  commitRef: Schema.NullOr(Schema.String),
  usage: Schema.NullOr(
    Schema.Struct({
      inputTokens: Schema.NullOr(Schema.Number),
      outputTokens: Schema.NullOr(Schema.Number),
      costUnits: Schema.NullOr(Schema.Number),
    }),
  ),
  returns: Schema.Array(RemoteWorkerReturn),
  reused: Schema.Boolean,
});
export type RemoteLeaseView = typeof RemoteLeaseView.Type;

export const RemoteWorkerAnswerResult = Schema.Struct({
  lease: RemoteLeaseView,
  alreadyResolved: Schema.Boolean,
});
export type RemoteWorkerAnswerResult = typeof RemoteWorkerAnswerResult.Type;

export interface LeaseRow {
  readonly receipt_key: string;
  readonly workspace_strategy: string;
  readonly project_id: string | null;
  readonly workspace_path: string;
  readonly thread_id: string | null;
  readonly binding_id: string | null;
  readonly run_id: string | null;
  readonly phase: string;
  readonly result_text: string | null;
  readonly diff_ref: string | null;
  readonly commit_ref: string | null;
  readonly usage_json: string | null;
  readonly returns_json: string;
}

export const sameReceiptIdentity = (row: LeaseRow, receipt: ExecutorReceipt) =>
  row.run_id === receipt.runId &&
  row.thread_id === receipt.threadId &&
  row.binding_id === receipt.bindingId &&
  row.workspace_path === receipt.workspacePath;

const LeaseMeta = Schema.Struct({
  ownerSessionId: Schema.String,
  delegatedBotId: Schema.String,
  inputTokens: Schema.NullOr(Schema.Number),
  outputTokens: Schema.NullOr(Schema.Number),
  costUnits: Schema.NullOr(Schema.Number),
});
const decodeMeta = Schema.decodeUnknownOption(Schema.fromJsonString(LeaseMeta));
const encodeMeta = Schema.encodeEffect(Schema.fromJsonString(LeaseMeta));
const decodeReturns = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(RemoteWorkerReturn)),
);
const encodeReturns = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(RemoteWorkerReturn)));
const decodeView = Schema.decodeUnknownEffect(RemoteLeaseView);

const usageFromMeta = (meta: typeof LeaseMeta.Type): RemoteUsageReport | null =>
  meta.inputTokens === null && meta.outputTokens === null && meta.costUnits === null
    ? null
    : {
        inputTokens: meta.inputTokens,
        outputTokens: meta.outputTokens,
        costUnits: meta.costUnits,
      };

export const metaOf = (json: string | null) => {
  if (json === null) return null;
  const decoded = decodeMeta(json);
  return Option.getOrNull(decoded);
};

const returnsOf = (json: string): ReadonlyArray<RemoteWorkerReturn> => {
  const decoded = decodeReturns(json);
  return Option.getOrElse(decoded, () => []);
};

export const unknownView = (receiptKey: string) =>
  decodeView({
    receiptKey,
    phase: "unknown",
    threadId: null,
    bindingId: null,
    runId: null,
    workspacePath: null,
    workspaceStrategy: null,
    remoteProjectId: null,
    resultText: null,
    diffRef: null,
    commitRef: null,
    usage: null,
    returns: [],
    reused: false,
  }).pipe(Effect.orDie);

export const viewFromRow = (row: LeaseRow, reused: boolean) => {
  const meta = metaOf(row.usage_json);
  return decodeView({
    receiptKey: row.receipt_key,
    phase: row.phase,
    threadId: row.thread_id,
    bindingId: row.binding_id,
    runId: row.run_id,
    workspacePath: row.workspace_path,
    workspaceStrategy: row.workspace_strategy,
    remoteProjectId: row.project_id,
    resultText: row.result_text,
    diffRef: row.diff_ref,
    commitRef: row.commit_ref,
    usage: meta === null ? null : usageFromMeta(meta),
    returns: returnsOf(row.returns_json),
    reused,
  }).pipe(Effect.orDie);
};

export const readLease = Effect.fn("RemoteWorkerLease.read")(function* (receiptKey: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<LeaseRow>`
    SELECT receipt_key, workspace_strategy, project_id, workspace_path, thread_id, binding_id,
           run_id, phase, result_text, diff_ref, commit_ref, usage_json, returns_json
    FROM exodus_remote_worker_leases
    WHERE receipt_key = ${receiptKey}
  `;
  return row;
});

export const persistReceipt = Effect.fn("RemoteWorkerLease.persistReceipt")(function* (
  row: LeaseRow,
  receipt: ExecutorReceipt,
  now: string,
) {
  const meta = metaOf(row.usage_json);
  if (meta === null) return yield* Effect.fail("denied" as const);
  const usage = receipt.usage;
  const usageJson = yield* encodeMeta({
    ownerSessionId: meta.ownerSessionId,
    delegatedBotId: meta.delegatedBotId,
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    costUnits: usage?.costUnits ?? null,
  }).pipe(Effect.orDie);
  const returnsJson = yield* encodeReturns([...receipt.returns]).pipe(Effect.orDie);
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_remote_worker_leases
    SET phase = ${receipt.phase}, thread_id = ${receipt.threadId}, binding_id = ${receipt.bindingId},
        run_id = ${receipt.runId}, workspace_path = ${receipt.workspacePath},
        result_text = ${receipt.resultText}, diff_ref = ${receipt.diffRef},
        commit_ref = ${receipt.commitRef}, usage_json = ${usageJson}, returns_json = ${returnsJson},
        updated_at = ${now}
    WHERE receipt_key = ${row.receipt_key}
      AND json_extract(usage_json, '$.ownerSessionId') = ${meta.ownerSessionId}
  `;
});

export const insertLeaseReceipt = Effect.fn("RemoteWorkerLease.insertReceipt")(function* (
  input: Pick<
    RemoteWorkerAcceptInput,
    "receiptKey" | "delegatedBotId" | "workspaceStrategy" | "completionWake"
  > & { readonly projectId: string },
  receipt: ExecutorReceipt,
  now: string,
  peer: RemotePeerCaller,
) {
  const usageJson = yield* encodeMeta({
    ownerSessionId: peer.sessionId,
    delegatedBotId: input.delegatedBotId,
    inputTokens: receipt.usage?.inputTokens ?? null,
    outputTokens: receipt.usage?.outputTokens ?? null,
    costUnits: receipt.usage?.costUnits ?? null,
  }).pipe(Effect.orDie);
  const returnsJson = yield* encodeReturns([...receipt.returns]).pipe(Effect.orDie);
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_remote_worker_leases (
      receipt_key, workspace_strategy, project_id, workspace_path, thread_id, binding_id, run_id,
      phase, completion_wake, result_text, diff_ref, commit_ref, usage_json, returns_json,
      created_at, updated_at
    ) VALUES (
      ${input.receiptKey}, ${input.workspaceStrategy}, ${input.projectId}, ${receipt.workspacePath},
      ${receipt.threadId}, ${receipt.bindingId}, ${receipt.runId}, ${receipt.phase},
      ${input.completionWake}, ${receipt.resultText}, ${receipt.diffRef}, ${receipt.commitRef},
      ${usageJson}, ${returnsJson}, ${now}, ${now}
    )
  `;
  const created = yield* readLease(input.receiptKey);
  if (created === undefined)
    return yield* Effect.die("remote worker lease insert was not readable");
  return yield* viewFromRow(created, false);
});
