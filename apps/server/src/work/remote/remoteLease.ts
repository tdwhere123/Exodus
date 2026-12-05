import type { AuthMcpClientAccess } from "@exodus/contracts/access";
import {
  LOCAL_TARGET_ENVIRONMENT,
  type RemoteRunLocator,
  type RemoteUsageReport,
  type WorkCompletionWake,
  type WorkWorkspaceStrategy,
} from "@exodus/contracts/work";
import type { ProjectReadFileResult } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { WorkspaceFileSystem } from "../../workspace/files/fs/WorkspaceFileSystem.ts";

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
  delegatedBotId: Schema.String,
  workspaceStrategy: Schema.Literals(["project_root", "worktree", "isolated_scratch"]),
  projectId: Schema.NullOr(Schema.String),
  prompt: Schema.String,
  completionWake: Schema.Literals(["origin", "never"]),
});
export type RemoteWorkerAcceptInput = typeof RemoteWorkerAcceptInput.Type;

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
  readonly resultText: string | null;
  readonly diffRef: string | null;
  readonly commitRef: string | null;
  readonly usage: RemoteUsageReport | null;
  readonly returns: ReadonlyArray<RemoteWorkerReturn>;
}

export interface RemoteWorkerExecutorShape {
  readonly accept: (
    input: RemoteWorkerAcceptInput,
  ) => Effect.Effect<ExecutorReceipt, "unavailable" | "denied">;
  readonly read: (receiptKey: string) => Effect.Effect<ExecutorReceipt | null, "unavailable">;
  readonly stop: (receiptKey: string) => Effect.Effect<ExecutorReceipt, "unavailable" | "unknown">;
}

const unavailableExecutor: RemoteWorkerExecutorShape = {
  accept: () => Effect.fail("unavailable"),
  read: () => Effect.fail("unavailable"),
  stop: () => Effect.fail("unavailable"),
};

export const RemoteWorkerExecutor = Context.Reference<RemoteWorkerExecutorShape>(
  "@exodus/server/work/remote/RemoteWorkerExecutor",
  { defaultValue: () => unavailableExecutor },
);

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

const metaOf = (json: string | null) => {
  if (json === null) return null;
  const decoded = decodeMeta(json);
  return Option.getOrNull(decoded);
};

const returnsOf = (json: string): ReadonlyArray<RemoteWorkerReturn> => {
  const decoded = decodeReturns(json);
  return Option.getOrElse(decoded, () => []);
};

const unknownView = (receiptKey: string) =>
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

const viewFromRow = (row: LeaseRow, reused: boolean) => {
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

/**
 * One host grant must name this paired session, the delegated bot, the project,
 * and the capability. Any active project grant is not that row. The lease owner
 * is stored only after this check and is not itself a grant.
 */
const peerGrantAllows = Effect.fn("RemoteWorkerLease.peerGrant")(function* (input: {
  readonly peer: RemotePeerCaller;
  readonly delegatedBotId: string;
  readonly projectId: string;
  readonly capability: "read" | "dispatch";
}) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly bot_id: string }>`
    SELECT bot_id FROM exodus_bot_host_grants
    WHERE bot_id = ${input.delegatedBotId}
      AND environment_id = ${input.peer.sessionId}
      AND status = 'active'
      AND (project_id = ${input.projectId} OR project_id IS NULL)
      AND EXISTS (
        SELECT 1 FROM json_each(capability_ceiling_json) AS capability
        WHERE capability.value = ${input.capability}
      )
    LIMIT 1
  `;
  return row !== undefined;
});

const projectWorkspaceRoot = Effect.fn("RemoteWorkerLease.projectRoot")(function* (
  projectId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly workspace_root: string }>`
    SELECT workspace_root FROM projection_projects
    WHERE project_id = ${projectId} AND deleted_at IS NULL
  `;
  return row?.workspace_root;
});

const owns = (row: LeaseRow, peer: RemotePeerCaller) =>
  metaOf(row.usage_json)?.ownerSessionId === peer.sessionId;

const writable = (peer: RemotePeerCaller) => peer.access !== "read-only";

const persistReceipt = Effect.fn("RemoteWorkerLease.persistReceipt")(function* (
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

const cacheReceipt = Effect.fn("RemoteWorkerLease.cacheReceipt")(function* (
  row: LeaseRow,
  peer: RemotePeerCaller,
  reused: boolean,
) {
  if (!owns(row, peer)) return yield* Effect.fail("denied" as const);
  const executor = yield* RemoteWorkerExecutor;
  const receipt = yield* executor.read(row.receipt_key);
  if (receipt === null) return yield* unknownView(row.receipt_key);
  if (row.project_id !== null && receipt.workspacePath !== row.workspace_path) {
    return yield* Effect.fail("denied" as const);
  }
  yield* persistReceipt(row, receipt, DateTime.formatIso(yield* DateTime.now));
  const stored = yield* readLease(row.receipt_key);
  if (stored === undefined || !owns(stored, peer)) return yield* Effect.fail("denied" as const);
  return yield* viewFromRow(stored, reused);
});

export const acceptRemoteWorkerLease = Effect.fn("RemoteWorkerLease.accept")(function* (
  input: RemoteWorkerAcceptInput,
  now: string,
  peer: RemotePeerCaller,
) {
  if (!writable(peer)) return yield* Effect.fail("denied" as const);
  const existing = yield* readLease(input.receiptKey);
  if (existing !== undefined) {
    const meta = metaOf(existing.usage_json);
    if (meta === null || !owns(existing, peer) || meta.delegatedBotId !== input.delegatedBotId) {
      return yield* Effect.fail("denied" as const);
    }
    if (
      existing.project_id === null ||
      !(yield* peerGrantAllows({
        peer,
        delegatedBotId: meta.delegatedBotId,
        projectId: existing.project_id,
        capability: "dispatch",
      }))
    ) {
      return yield* Effect.fail("denied" as const);
    }
    return yield* cacheReceipt(existing, peer, true);
  }
  if (input.projectId === null) return yield* Effect.fail("denied" as const);
  if (
    !(yield* peerGrantAllows({
      peer,
      delegatedBotId: input.delegatedBotId,
      projectId: input.projectId,
      capability: "dispatch",
    }))
  ) {
    return yield* Effect.fail("denied" as const);
  }
  const root = yield* projectWorkspaceRoot(input.projectId);
  if (root === undefined) return yield* Effect.fail("denied" as const);
  const executor = yield* RemoteWorkerExecutor;
  const receipt = yield* executor.accept(input);
  if (receipt.workspacePath !== root || receipt.phase !== "running") {
    return yield* Effect.fail("denied" as const);
  }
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

export const readRemoteWorkerLease = Effect.fn("RemoteWorkerLease.status")(function* (
  receiptKey: string,
  peer: RemotePeerCaller,
) {
  const existing = yield* readLease(receiptKey);
  if (existing === undefined) return yield* unknownView(receiptKey);
  const meta = metaOf(existing.usage_json);
  if (meta === null || !owns(existing, peer)) return yield* Effect.fail("denied" as const);
  if (
    existing.project_id === null ||
    !(yield* peerGrantAllows({
      peer,
      delegatedBotId: meta.delegatedBotId,
      projectId: existing.project_id,
      capability: "read",
    }))
  ) {
    return yield* Effect.fail("denied" as const);
  }
  return yield* cacheReceipt(existing, peer, true);
});

export const stopRemoteWorkerLease = Effect.fn("RemoteWorkerLease.stop")(function* (
  receiptKey: string,
  now: string,
  peer: RemotePeerCaller,
) {
  if (!writable(peer)) return yield* Effect.fail("denied" as const);
  const existing = yield* readLease(receiptKey);
  if (existing === undefined) return yield* unknownView(receiptKey);
  const meta = metaOf(existing.usage_json);
  if (meta === null || !owns(existing, peer)) return yield* Effect.fail("denied" as const);
  if (
    existing.project_id === null ||
    !(yield* peerGrantAllows({
      peer,
      delegatedBotId: meta.delegatedBotId,
      projectId: existing.project_id,
      capability: "dispatch",
    }))
  ) {
    return yield* Effect.fail("denied" as const);
  }
  const executor = yield* RemoteWorkerExecutor;
  const receipt = yield* executor.stop(receiptKey);
  if (receipt.phase === "running") return yield* viewFromRow(existing, true);
  yield* persistReceipt(existing, receipt, now);
  const stored = yield* readLease(receiptKey);
  if (stored === undefined || !owns(stored, peer)) return yield* Effect.fail("denied" as const);
  return yield* viewFromRow(stored, true);
});

const relativeWorkspacePath = (path: string | null) => {
  if (path === null || path.length === 0) return null;
  if (path.startsWith("/") || path.includes("..") || path.includes("\\")) return null;
  return path;
};

export const inspectRemoteWorkspace = Effect.fn("RemoteWorkerLease.inspect")(function* (
  input: {
    readonly kind: "file" | "diff" | "git_status" | "preview";
    readonly projectId: string | null;
    readonly path: string | null;
    readonly port: number | null;
  },
  peer: RemotePeerCaller,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<LeaseRow>`
    SELECT receipt_key, workspace_strategy, project_id, workspace_path, thread_id, binding_id,
           run_id, phase, result_text, diff_ref, commit_ref, usage_json, returns_json
    FROM exodus_remote_worker_leases
    WHERE json_extract(usage_json, '$.ownerSessionId') = ${peer.sessionId}
  `;
  const owned =
    input.projectId === null ? rows : rows.filter((row) => row.project_id === input.projectId);
  const projectIds = new Set(owned.map((row) => row.project_id));
  if (owned.length === 0 || projectIds.size !== 1) return yield* Effect.fail("denied" as const);
  const projectId = owned[0]?.project_id;
  if (projectId === null || projectId === undefined) return yield* Effect.fail("denied" as const);
  for (const row of owned) {
    const meta = metaOf(row.usage_json);
    if (
      meta === null ||
      row.project_id !== projectId ||
      !(yield* peerGrantAllows({
        peer,
        delegatedBotId: meta.delegatedBotId,
        projectId,
        capability: "read",
      }))
    ) {
      return yield* Effect.fail("denied" as const);
    }
  }
  const root = yield* projectWorkspaceRoot(projectId);
  if (root === undefined || owned.some((row) => row.workspace_path !== root)) {
    return yield* Effect.fail("denied" as const);
  }
  if (input.kind === "preview") {
    return {
      text:
        input.port === null
          ? "preview port is unknown"
          : `preview port ${input.port} is not tunneled by this process`,
    };
  }
  const relative = relativeWorkspacePath(input.path);
  if (input.kind === "file") {
    if (relative === null) return yield* Effect.fail("denied" as const);
    const files = yield* Effect.serviceOption(WorkspaceFileSystem);
    if (Option.isNone(files)) return yield* Effect.fail("unavailable" as const);
    const read: ProjectReadFileResult = yield* files.value
      .readFile({ cwd: root, relativePath: relative })
      .pipe(Effect.mapError(() => "denied" as const));
    return { text: read.contents };
  }
  return { text: `workspace ${root}` };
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
