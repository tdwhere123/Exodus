import type { AuthMcpClientAccess } from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import type { AuthSessionId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  LOCAL_TARGET_ENVIRONMENT,
  type RemoteRunLocator,
  type RemoteUsageReport,
  type WorkCompletionWake,
} from "@exodus/contracts/work";
import type { ProjectReadFileResult } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readLiveInboundPeerWorkerGrantInTx } from "../../access/project-grants/InboundPeerWorkerGrants.ts";
import { canonicalizeToolId, resolveToolCeiling } from "@exodus/provider-core/server/toolCeiling";
import * as AuthSessions from "../../access/session/store/AuthSessions.ts";
import { WorkspaceFileSystem } from "../../workspace/files/fs/WorkspaceFileSystem.ts";
import {
  insertRemoteAcceptClaim,
  matchesRemoteAcceptClaim,
  readRemoteAcceptClaim,
  rejectRemoteAcceptClaim,
  remoteAcceptDigest,
} from "./remoteAcceptClaims.ts";

const supportedInboundToolIds = resolveToolCeiling({
  allowedToolIds: ["read", "write", "edit", "grep", "find", "ls", "bash"],
});

const exactToolIds = (ids: unknown): ReadonlyArray<string> | null => {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) return null;
  try {
    const values = ids as ReadonlyArray<string>;
    const ceiling = resolveToolCeiling({ allowedToolIds: values });
    if (ceiling.size !== values.length || values.some((id) => canonicalizeToolId(id) !== id)) {
      return null;
    }
    return values;
  } catch {
    return null;
  }
};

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
  /** Exact alias in the authenticated peer's namespace, never a receiver Bot identity. */
  delegatedBotId: Schema.String,
  workspaceStrategy: Schema.Literals(["project_root", "worktree", "isolated_scratch"]),
  projectId: Schema.NullOr(Schema.String),
  prompt: Schema.String,
  allowedToolIds: Schema.Array(ToolId),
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
  /** Receiver-side project root attested by the workspace preparer when cwd differs. */
  readonly projectRoot?: string;
  readonly resultText: string | null;
  readonly diffRef: string | null;
  readonly commitRef: string | null;
  readonly usage: RemoteUsageReport | null;
  readonly returns: ReadonlyArray<RemoteWorkerReturn>;
}

/** Never accepted from MCP input; this scope exists only inside the receiver. */
export interface RemoteWorkerExecutionScope {
  readonly peerSessionId: string;
  readonly projectId: string;
  readonly projectRoot: string;
  readonly allowedToolIds: ReadonlyArray<ToolId>;
  /** Revalidate after preparation, immediately before durable native dispatch. */
  readonly assertCurrent: Effect.Effect<void, "unavailable" | "denied">;
}

export interface RemoteWorkerExecutorShape {
  readonly accept: (
    input: RemoteWorkerAcceptInput,
    scope: RemoteWorkerExecutionScope,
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

/** The lease owner fences access, while the inbound grant remains the authority. */
type LeaseCapability = "read" | "dispatch";

const readPeerGrant = Effect.fn("RemoteWorkerLease.peerGrant")(function* (input: {
  readonly peer: RemotePeerCaller;
  readonly delegatedBotId: string;
  readonly projectId: string;
  readonly capability: LeaseCapability;
}) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    readLiveInboundPeerWorkerGrantInTx(
      {
        peerSessionId: input.peer.sessionId as AuthSessionId,
        delegatedAlias: input.delegatedBotId,
        projectId: input.projectId as ProjectId,
      },
      input.capability,
    ).pipe(
      Effect.provide(AuthSessions.layer),
      Effect.catchTags({
        InboundPeerWorkerGrantError: () => Effect.fail("denied" as const),
        SchemaError: () => Effect.fail("denied" as const),
      }),
    ),
  );
});

const peerGrantAllows = (input: Parameters<typeof readPeerGrant>[0]) =>
  readPeerGrant(input).pipe(Effect.map((grant) => grant !== undefined));

const projectWorkspaceRoot = Effect.fn("RemoteWorkerLease.projectRoot")(function* (
  projectId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly workspace_root: string }>`
    SELECT workspace_root FROM exodus_projects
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

const sameReceiptIdentity = (row: LeaseRow, receipt: ExecutorReceipt) =>
  row.run_id === receipt.runId &&
  row.thread_id === receipt.threadId &&
  row.binding_id === receipt.bindingId &&
  row.workspace_path === receipt.workspacePath;

const authorizeLease = Effect.fn("RemoteWorkerLease.authorize")(function* (
  receiptKey: string,
  peer: RemotePeerCaller,
  capability: LeaseCapability,
) {
  const claim = yield* readRemoteAcceptClaim(receiptKey);
  const row = yield* readLease(receiptKey);
  if (claim !== undefined && claim.peer_client_id !== peer.sessionId) {
    return yield* Effect.fail("denied" as const);
  }
  if (claim === undefined && row === undefined) return undefined;
  const meta = row === undefined ? null : metaOf(row.usage_json);
  const delegatedBotId = claim?.bot_id ?? meta?.delegatedBotId;
  const projectId = claim?.project_id ?? row?.project_id;
  if (
    delegatedBotId == null ||
    projectId == null ||
    (row !== undefined &&
      (!owns(row, peer) || meta?.delegatedBotId !== delegatedBotId || row.project_id !== projectId))
  ) {
    return yield* Effect.fail("denied" as const);
  }
  const grant = yield* readPeerGrant({ peer, delegatedBotId, projectId, capability });
  if (grant === undefined) return yield* Effect.fail("denied" as const);
  if (claim?.rejection != null) return yield* Effect.fail(claim.rejection);
  const projectRoot = claim?.project_root ?? row?.workspace_path;
  if (projectRoot === undefined || (yield* projectWorkspaceRoot(projectId)) !== projectRoot) {
    return yield* Effect.fail("denied" as const);
  }
  return { row, grant, projectRoot };
});

const updateVerifiedReceipt = Effect.fn("RemoteWorkerLease.updateVerifiedReceipt")(function* (
  row: LeaseRow,
  receipt: ExecutorReceipt,
  peer: RemotePeerCaller,
  capability: LeaseCapability,
  expectedGrant: { readonly grantId: string; readonly revision: number },
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const authorized = yield* authorizeLease(row.receipt_key, peer, capability);
      const current = authorized?.row;
      if (
        authorized === undefined ||
        current === undefined ||
        authorized.grant.grantId !== expectedGrant.grantId ||
        authorized.grant.revision !== expectedGrant.revision ||
        !sameReceiptIdentity(current, receipt) ||
        current.project_id === null ||
        (yield* projectWorkspaceRoot(current.project_id)) !== authorized.projectRoot
      ) {
        return yield* Effect.fail("denied" as const);
      }
      if (current.phase !== "running") return yield* viewFromRow(current, true);
      yield* persistReceipt(current, receipt, now);
      const stored = yield* readLease(row.receipt_key);
      if (stored === undefined) return yield* Effect.fail("denied" as const);
      return yield* viewFromRow(stored, true);
    }),
  );
});

const prepareAcceptance = Effect.fn("RemoteWorkerLease.prepareAcceptance")(function* (
  input: RemoteWorkerAcceptInput & { readonly projectId: string },
  peer: RemotePeerCaller,
  executor: RemoteWorkerExecutorShape,
) {
  const senderToolIds = exactToolIds(input.allowedToolIds);
  if (senderToolIds === null) return yield* Effect.fail("denied" as const);
  const grant = yield* readPeerGrant({
    peer,
    delegatedBotId: input.delegatedBotId,
    projectId: input.projectId,
    capability: "dispatch",
  });
  const workspaceRoot = yield* projectWorkspaceRoot(input.projectId);
  if (grant === undefined || workspaceRoot === undefined) {
    return yield* Effect.fail("denied" as const);
  }
  const receiverToolIds = exactToolIds(grant.profile.allowedToolIds ?? []);
  if (receiverToolIds === null) return yield* Effect.fail("denied" as const);
  const receiverCeiling = new Set(receiverToolIds);
  const effectiveAllowedToolIds = senderToolIds.filter(
    (toolId) => receiverCeiling.has(toolId) && supportedInboundToolIds.has(toolId),
  ) as unknown as ReadonlyArray<ToolId>;
  const claim = {
    receiptKey: input.receiptKey,
    peerClientId: peer.sessionId,
    botId: input.delegatedBotId,
    projectId: input.projectId,
    projectRoot: workspaceRoot,
    payloadDigest: remoteAcceptDigest({ ...input, workspaceRoot }),
  };
  const stored = yield* readRemoteAcceptClaim(input.receiptKey);
  const row = yield* readLease(input.receiptKey);
  if (stored !== undefined) {
    if (!matchesRemoteAcceptClaim(stored, claim)) return yield* Effect.fail("denied" as const);
    if (stored.rejection !== null) return yield* Effect.fail(stored.rejection);
    if (row === undefined) return { kind: "pending" } as const;
    if (
      !owns(row, peer) ||
      metaOf(row.usage_json)?.delegatedBotId !== input.delegatedBotId ||
      row.project_id !== input.projectId ||
      row.workspace_strategy !== input.workspaceStrategy ||
      row.run_id === null ||
      row.thread_id === null ||
      row.binding_id === null
    ) {
      return yield* Effect.fail("denied" as const);
    }
    return { kind: "reused", row } as const;
  }
  if (executor === unavailableExecutor) return yield* Effect.fail("unavailable" as const);
  // A legacy lease is readable by its authorized owner, but cannot prove an exact-payload replay.
  if (row !== undefined || !(yield* insertRemoteAcceptClaim(claim))) {
    return yield* Effect.fail("denied" as const);
  }
  return { kind: "new", claim, grant, workspaceRoot, effectiveAllowedToolIds } as const;
});

const insertLeaseReceipt = Effect.fn("RemoteWorkerLease.insertReceipt")(function* (
  input: RemoteWorkerAcceptInput & { readonly projectId: string },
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

export const acceptRemoteWorkerLease = Effect.fn("RemoteWorkerLease.accept")(function* (
  input: RemoteWorkerAcceptInput,
  now: string,
  peer: RemotePeerCaller,
) {
  const sql = yield* SqlClient.SqlClient;
  if (
    !writable(peer) ||
    input.projectId === null ||
    Option.isSome(yield* Effect.serviceOption(sql.transactionService))
  ) {
    return yield* Effect.fail("denied" as const);
  }
  const scopedInput = { ...input, projectId: input.projectId };
  const executor = yield* RemoteWorkerExecutor;
  const preparation = yield* sql.withTransaction(prepareAcceptance(scopedInput, peer, executor));
  if (preparation.kind === "pending") return yield* unknownView(input.receiptKey);
  if (preparation.kind === "reused") return yield* viewFromRow(preparation.row, true);

  const assertCurrent = Effect.gen(function* () {
    const currentGrant = yield* readPeerGrant({
      peer,
      delegatedBotId: input.delegatedBotId,
      projectId: scopedInput.projectId,
      capability: "dispatch",
    });
    const root = yield* projectWorkspaceRoot(scopedInput.projectId);
    if (
      currentGrant === undefined ||
      currentGrant.grantId !== preparation.grant.grantId ||
      currentGrant.revision !== preparation.grant.revision ||
      root !== preparation.workspaceRoot
    )
      return yield* Effect.fail("denied" as const);
  }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError((reason) => (reason === "denied" ? reason : ("unavailable" as const))),
  );
  // Outside SQLite: a crash after commit leaves a fenced, unknown outcome, not a retry permit.
  const scope: RemoteWorkerExecutionScope = {
    peerSessionId: peer.sessionId,
    projectId: scopedInput.projectId,
    projectRoot: preparation.workspaceRoot,
    allowedToolIds: preparation.effectiveAllowedToolIds,
    assertCurrent,
  };
  const attempted = yield* assertCurrent.pipe(
    Effect.andThen(() =>
      executor.accept({ ...input, allowedToolIds: preparation.effectiveAllowedToolIds }, scope),
    ),
    Effect.result,
  );
  const settled = yield* sql.withTransaction(
    Effect.gen(function* () {
      const current = yield* assertCurrent.pipe(Effect.result);
      if (current._tag === "Failure") {
        yield* rejectRemoteAcceptClaim(preparation.claim, current.failure);
        return current.failure;
      }
      if (
        attempted._tag === "Success" &&
        (!attempted.success.runId.trim() ||
          !attempted.success.threadId.trim() ||
          !attempted.success.bindingId.trim() ||
          !attempted.success.workspacePath.trim() ||
          (attempted.success.projectRoot !== undefined &&
            attempted.success.projectRoot !== scope.projectRoot) ||
          (attempted.success.workspacePath !== scope.projectRoot &&
            (input.workspaceStrategy === "project_root" ||
              attempted.success.projectRoot !== scope.projectRoot)))
      ) {
        yield* rejectRemoteAcceptClaim(preparation.claim, "denied");
        return "denied" as const;
      }
      if (attempted._tag === "Failure") {
        yield* rejectRemoteAcceptClaim(preparation.claim, attempted.failure);
        return attempted.failure;
      }
      return yield* insertLeaseReceipt(scopedInput, attempted.success, now, peer);
    }),
  );
  // The transaction must commit a known rejection before returning it as a failure.
  if (typeof settled === "string") return yield* Effect.fail(settled);
  return settled;
});

export const readRemoteWorkerLease = Effect.fn("RemoteWorkerLease.status")(function* (
  receiptKey: string,
  peer: RemotePeerCaller,
) {
  const access = yield* authorizeLease(receiptKey, peer, "read");
  if (access === undefined || access.row === undefined) return yield* unknownView(receiptKey);
  if (access.row.phase !== "running" && access.row.phase !== "unknown") {
    return yield* viewFromRow(access.row, true);
  }
  const executor = yield* RemoteWorkerExecutor;
  const receipt = yield* executor.read(receiptKey);
  if (receipt === null) {
    yield* authorizeLease(receiptKey, peer, "read");
    return yield* unknownView(receiptKey);
  }
  return yield* updateVerifiedReceipt(
    access.row,
    receipt,
    peer,
    "read",
    access.grant,
    DateTime.formatIso(yield* DateTime.now),
  );
});

export const stopRemoteWorkerLease = Effect.fn("RemoteWorkerLease.stop")(function* (
  receiptKey: string,
  now: string,
  peer: RemotePeerCaller,
) {
  if (!writable(peer)) return yield* Effect.fail("denied" as const);
  const access = yield* authorizeLease(receiptKey, peer, "dispatch");
  if (access === undefined || access.row === undefined) return yield* unknownView(receiptKey);
  if (access.row.phase !== "running" && access.row.phase !== "unknown") {
    return yield* viewFromRow(access.row, true);
  }
  const executor = yield* RemoteWorkerExecutor;
  const receipt = yield* executor.stop(receiptKey);
  return yield* updateVerifiedReceipt(access.row, receipt, peer, "dispatch", access.grant, now);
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
  if (root === undefined) return yield* Effect.fail("denied" as const);
  for (const row of owned) {
    const claim = yield* readRemoteAcceptClaim(row.receipt_key);
    if ((claim?.project_root ?? row.workspace_path) !== root) {
      return yield* Effect.fail("denied" as const);
    }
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
  receiptKey: string | null | undefined,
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
    ...(lease.receiptKey === receiptKey && lease.workspacePath?.trim()
      ? { workspacePath: lease.workspacePath }
      : {}),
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
