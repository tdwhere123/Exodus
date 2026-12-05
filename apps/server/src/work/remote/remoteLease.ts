import {
  LOCAL_TARGET_ENVIRONMENT,
  type RemoteRunLocator,
  type RemoteUsageReport,
  type WorkCompletionWake,
  type WorkWorkspaceStrategy,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const RemoteWorkerRoot = "/tmp/exodus-remote-workers";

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

export const RemoteWorkerAcceptInput = Schema.Struct({
  receiptKey: Schema.String,
  workspaceStrategy: Schema.Literals(["project_root", "worktree", "isolated_scratch"]),
  projectId: Schema.NullOr(Schema.String),
  prompt: Schema.String,
  completionWake: Schema.Literals(["origin", "never"]),
});
export type RemoteWorkerAcceptInput = typeof RemoteWorkerAcceptInput.Type;

interface LeaseRow {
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

const decodeView = Schema.decodeUnknownEffect(RemoteLeaseView);
const encodeUsageJson = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      inputTokens: Schema.NullOr(Schema.Number),
      outputTokens: Schema.NullOr(Schema.Number),
      costUnits: Schema.NullOr(Schema.Number),
    }),
  ),
);
const encodeReturnsJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(RemoteWorkerReturn)),
);

const safeSegment = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, "_");

const readReturns = (json: string): ReadonlyArray<RemoteWorkerReturn> => {
  const decoded = Schema.decodeUnknownOption(Schema.Array(RemoteWorkerReturn))(JSON.parse(json));
  return Option.getOrElse(decoded, () => []);
};

const readUsage = (json: string | null): RemoteUsageReport | null => {
  if (json === null) return null;
  const decoded = Schema.decodeUnknownOption(
    Schema.Struct({
      inputTokens: Schema.NullOr(Schema.Number),
      outputTokens: Schema.NullOr(Schema.Number),
      costUnits: Schema.NullOr(Schema.Number),
    }),
  )(JSON.parse(json));
  return Option.getOrNull(decoded);
};

const viewFromRow = (row: LeaseRow, reused: boolean) =>
  decodeView({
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
    usage: readUsage(row.usage_json),
    returns: readReturns(row.returns_json),
    reused,
  }).pipe(Effect.orDie);

const readLease = Effect.fn("RemoteWorkerLease.read")(function* (receiptKey: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<LeaseRow>`
    SELECT receipt_key, workspace_strategy, project_id, workspace_path, thread_id, binding_id,
           run_id, phase, result_text, diff_ref, commit_ref, usage_json, returns_json
    FROM exodus_remote_worker_leases
    WHERE receipt_key = ${receiptKey}
  `;
  return row;
});

export const acceptRemoteWorkerLease = Effect.fn("RemoteWorkerLease.accept")(function* (
  input: RemoteWorkerAcceptInput,
  now: string,
) {
  const existing = yield* readLease(input.receiptKey);
  if (existing !== undefined) return yield* viewFromRow(existing, true);
  const workspacePath = `${RemoteWorkerRoot}/${input.workspaceStrategy}/${safeSegment(input.receiptKey)}`;
  const filesystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isSome(filesystem)) {
    yield* filesystem.value.makeDirectory(workspacePath, { recursive: true }).pipe(Effect.orDie);
  }
  const threadId = `remote-thread:${input.receiptKey}`;
  const bindingId = `remote-bind:${input.receiptKey}`;
  const runId = `remote-run:${input.receiptKey}`;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_remote_worker_leases (
      receipt_key, workspace_strategy, project_id, workspace_path, thread_id, binding_id, run_id,
      phase, completion_wake, result_text, diff_ref, commit_ref, usage_json, returns_json,
      created_at, updated_at
    ) VALUES (
      ${input.receiptKey}, ${input.workspaceStrategy}, ${input.projectId}, ${workspacePath},
      ${threadId}, ${bindingId}, ${runId}, 'running', ${input.completionWake}, NULL, NULL, NULL,
      NULL, '[]', ${now}, ${now}
    )
  `;
  const created = yield* readLease(input.receiptKey);
  if (created === undefined)
    return yield* Effect.die("remote worker lease insert was not readable");
  return yield* viewFromRow(created, false);
});

export const readRemoteWorkerLease = Effect.fn("RemoteWorkerLease.status")(function* (
  receiptKey: string,
) {
  const existing = yield* readLease(receiptKey);
  if (existing === undefined) {
    return yield* decodeView({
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
  }
  return yield* viewFromRow(existing, true);
});

export const stopRemoteWorkerLease = Effect.fn("RemoteWorkerLease.stop")(function* (
  receiptKey: string,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_remote_worker_leases
    SET phase = 'cancelled', updated_at = ${now}
    WHERE receipt_key = ${receiptKey} AND phase = 'running'
  `;
  return yield* readRemoteWorkerLease(receiptKey);
});

export const finishRemoteWorkerLease = Effect.fn("RemoteWorkerLease.finish")(function* (input: {
  readonly receiptKey: string;
  readonly phase: "completed" | "failed" | "cancelled";
  readonly resultText: string | null;
  readonly diffRef: string | null;
  readonly commitRef: string | null;
  readonly usage: RemoteUsageReport | null;
  readonly returns: ReadonlyArray<RemoteWorkerReturn>;
  readonly now: string;
}) {
  const existing = yield* readLease(input.receiptKey);
  if (existing === undefined) return yield* readRemoteWorkerLease(input.receiptKey);
  if (existing.phase !== "running") return yield* viewFromRow(existing, true);
  const sql = yield* SqlClient.SqlClient;
  const usageJson =
    input.usage === null ? null : yield* encodeUsageJson(input.usage).pipe(Effect.orDie);
  const returnsJson = yield* encodeReturnsJson(input.returns).pipe(Effect.orDie);
  yield* sql`
    UPDATE exodus_remote_worker_leases
    SET phase = ${input.phase}, result_text = ${input.resultText}, diff_ref = ${input.diffRef},
        commit_ref = ${input.commitRef}, usage_json = ${usageJson},
        returns_json = ${returnsJson}, updated_at = ${input.now}
    WHERE receipt_key = ${input.receiptKey} AND phase = 'running'
  `;
  return yield* readRemoteWorkerLease(input.receiptKey);
});

export const locatorFromLease = (
  environmentId: string,
  lease: RemoteLeaseView,
): RemoteRunLocator | null => {
  if (
    lease.phase === "unknown" ||
    lease.threadId === null ||
    lease.bindingId === null ||
    lease.runId === null ||
    environmentId === LOCAL_TARGET_ENVIRONMENT
  ) {
    return null;
  }
  return {
    environmentId: environmentId as RemoteRunLocator["environmentId"],
    remoteProjectId:
      lease.remoteProjectId === null
        ? null
        : (lease.remoteProjectId as RemoteRunLocator["remoteProjectId"]),
    bindingId: lease.bindingId as RemoteRunLocator["bindingId"],
    threadId: lease.threadId as RemoteRunLocator["threadId"],
    runId: lease.runId as RemoteRunLocator["runId"],
    diffRef: lease.diffRef,
    commitRef: lease.commitRef,
    resultText: lease.resultText,
    usage: lease.usage,
  };
};

export const completionWakeOf = (value: string | null | undefined): WorkCompletionWake =>
  value === "never" ? "never" : "origin";

export const strategyOf = (value: string | null | undefined): WorkWorkspaceStrategy =>
  value === "worktree" || value === "isolated_scratch" ? value : "project_root";

const workspaceRoot = RemoteWorkerRoot;

export const inspectRemoteWorkspace = Effect.fn("RemoteWorkerLease.inspect")(function* (input: {
  readonly kind: "file" | "diff" | "git_status" | "preview";
  readonly projectId: string | null;
  readonly path: string | null;
  readonly port: number | null;
}) {
  if (input.kind === "preview") {
    return {
      text:
        input.port === null
          ? "preview port is unknown"
          : `preview port ${input.port} is not tunneled by this process`,
    };
  }
  const filesystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (input.kind === "file") {
    const path = input.path ?? "";
    if (!path.startsWith(`${workspaceRoot}/`) || path.includes("..")) {
      return yield* Effect.fail("denied" as const);
    }
    if (Option.isNone(filesystem)) return yield* Effect.fail("unreachable" as const);
    const text = yield* filesystem.value
      .readFileString(path)
      .pipe(Effect.mapError(() => "unreachable" as const));
    return { text };
  }
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly workspace_path: string; readonly project_id: string | null }>`
    SELECT workspace_path, project_id FROM exodus_remote_worker_leases
  `;
  const visible =
    input.projectId === null
      ? rows
      : rows.filter((row) => row.project_id === null || row.project_id === input.projectId);
  const lines: string[] = [];
  for (const row of visible) {
    const entries = Option.isNone(filesystem)
      ? []
      : yield* filesystem.value
          .readDirectory(row.workspace_path)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    lines.push(`${row.workspace_path} project=${row.project_id ?? ""} files=${entries.join(",")}`);
  }
  return { text: lines.join("\n") };
});
