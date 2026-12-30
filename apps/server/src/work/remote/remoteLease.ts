export {
  RemoteLeasePhase,
  RemoteWorkerReturn,
  RemoteLeaseView,
  RemoteWorkerAcceptInput,
  RemoteWorkerAnswerInput,
  RemoteWorkerAnswerResult,
  type RemotePeerCaller,
  type ExecutorReceipt,
} from "./remoteLeaseStorage.ts";
import type {
  ExecutorReceipt,
  RemoteLeaseView,
  RemotePeerCaller,
  RemoteWorkerAcceptInput,
  RemoteWorkerAnswerInput,
} from "./remoteLeaseStorage.ts";
import {
  type LeaseRow,
  metaOf,
  viewFromRow,
  unknownView,
  readLease,
  persistReceipt,
  insertLeaseReceipt,
  sameReceiptIdentity,
} from "./remoteLeaseStorage.ts";
import { type ToolId } from "@exodus/contracts/execution";
import type { AuthSessionId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  LOCAL_TARGET_ENVIRONMENT,
  type RemoteRunLocator,
  type WorkCompletionWake,
} from "@exodus/contracts/work";
import type { ProjectReadFileResult } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { readLiveInboundPeerWorkerGrantInTx } from "../../access/project-grants/InboundPeerWorkerGrants.ts";
import { nativeProjectToolIds } from "../../execution/context/frozenToolAdmission.ts";
import { canonicalizeToolId, resolveToolCeiling } from "@exodus/provider-core/server/toolCeiling";
import * as AuthSessions from "../../access/session/store/AuthSessions.ts";
import { WorkspaceFileSystem } from "../../workspace/files/fs/WorkspaceFileSystem.ts";
import { remoteDiffRef } from "./artifacts/remoteWorkerDiff.ts";
import {
  acceptanceOf,
  insertRemoteAcceptClaim,
  matchesRemoteAcceptClaim,
  readRemoteAcceptClaim,
  rejectRemoteAcceptClaim,
  remoteAcceptDigest,
} from "./remoteAcceptClaims.ts";

const supportedInboundToolIds = resolveToolCeiling({
  allowedToolIds: nativeProjectToolIds,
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
  readonly answer?: (
    input: RemoteWorkerAnswerInput,
  ) => Effect.Effect<
    { readonly receipt: ExecutorReceipt; readonly alreadyResolved: boolean },
    "denied" | "unavailable" | "unknown"
  >;
}

const unavailableExecutor: RemoteWorkerExecutorShape = {
  accept: () => Effect.fail("unavailable"),
  read: () => Effect.fail("unavailable"),
  stop: () => Effect.fail("unavailable"),
  answer: () => Effect.fail("unavailable"),
};

export const RemoteWorkerExecutor = Context.Reference<RemoteWorkerExecutorShape>(
  "@exodus/server/work/remote/RemoteWorkerExecutor",
  { defaultValue: () => unavailableExecutor },
);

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
  const acceptance = claim === undefined ? null : acceptanceOf(claim);
  if (claim !== undefined && acceptance === null) return yield* Effect.fail("denied" as const);
  if (
    acceptance !== null &&
    (acceptance.grantId !== grant.grantId || acceptance.revision !== grant.revision)
  ) {
    return yield* Effect.fail("denied" as const);
  }
  if (claim?.rejection != null) return yield* Effect.fail(claim.rejection);
  const projectRoot = claim?.project_root ?? row?.workspace_path;
  if (projectRoot === undefined || (yield* projectWorkspaceRoot(projectId)) !== projectRoot) {
    return yield* Effect.fail("denied" as const);
  }
  return { row, grant, projectRoot, claim, acceptance };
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

const validReceipt = (receipt: ExecutorReceipt, root: string, strategy: string) =>
  Boolean(
    receipt.runId.trim() &&
    receipt.threadId.trim() &&
    receipt.bindingId.trim() &&
    receipt.workspacePath.trim(),
  ) &&
  (receipt.projectRoot === undefined || receipt.projectRoot === root) &&
  (receipt.workspacePath === root || (strategy !== "project_root" && receipt.projectRoot === root));

const recoverRemoteWorkerLease = Effect.fn("RemoteWorkerLease.recover")(function* (
  receiptKey: string,
  peer: RemotePeerCaller,
) {
  const executor = yield* RemoteWorkerExecutor;
  const receipt = yield* executor.read(receiptKey);
  const sql = yield* SqlClient.SqlClient;
  const recovered = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const current = yield* authorizeLease(receiptKey, peer, "read");
        if (current === undefined) return yield* unknownView(receiptKey);
        if (current.row !== undefined) return yield* viewFromRow(current.row, true);
        if (receipt === null) return yield* unknownView(receiptKey);
        const { claim, acceptance, projectRoot } = current;
        if (
          claim === undefined ||
          acceptance === null ||
          !validReceipt(receipt, projectRoot, acceptance.workspaceStrategy)
        ) {
          return yield* Effect.fail("denied" as const);
        }
        return yield* insertLeaseReceipt(
          {
            receiptKey,
            delegatedBotId: claim.bot_id,
            projectId: claim.project_id,
            workspaceStrategy: acceptance.workspaceStrategy,
            completionWake: acceptance.completionWake,
          },
          receipt,
          DateTime.formatIso(yield* DateTime.now),
          peer,
        );
      }),
    )
    .pipe(Effect.result);
  if (recovered._tag === "Failure") {
    if (receipt !== null) yield* executor.stop(receiptKey).pipe(Effect.result);
    return yield* Effect.fail(recovered.failure);
  }
  return recovered.success;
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
  const payloadDigest = remoteAcceptDigest({ ...input, workspaceRoot });
  const claim = {
    receiptKey: input.receiptKey,
    peerClientId: peer.sessionId,
    botId: input.delegatedBotId,
    projectId: input.projectId,
    projectRoot: workspaceRoot,
    payloadDigest,
    acceptance: {
      digest: payloadDigest,
      grantId: grant.grantId,
      revision: grant.revision,
      workspaceStrategy: input.workspaceStrategy,
      completionWake: input.completionWake,
    },
  };
  const stored = yield* readRemoteAcceptClaim(input.receiptKey);
  const row = yield* readLease(input.receiptKey);
  if (stored !== undefined) {
    if (!matchesRemoteAcceptClaim(stored, claim)) return yield* Effect.fail("denied" as const);
    if (stored.rejection !== null) return yield* Effect.fail(stored.rejection);
    const accepted = acceptanceOf(stored);
    if (
      accepted === null ||
      accepted.grantId !== grant.grantId ||
      accepted.revision !== grant.revision
    ) {
      return yield* Effect.fail("denied" as const);
    }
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
  if (preparation.kind === "pending") return yield* readRemoteWorkerLease(input.receiptKey, peer);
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
      // A concurrent stop may fence the claim while native acceptance is in flight.
      if ((yield* readRemoteAcceptClaim(input.receiptKey))?.rejection != null) {
        return "denied" as const;
      }
      const current = yield* assertCurrent.pipe(Effect.result);
      if (current._tag === "Failure") {
        if (current.failure === "denied")
          yield* rejectRemoteAcceptClaim(preparation.claim, "denied");
        return current.failure;
      }
      if (
        attempted._tag === "Success" &&
        !validReceipt(attempted.success, scope.projectRoot, input.workspaceStrategy)
      ) {
        yield* rejectRemoteAcceptClaim(preparation.claim, "denied");
        return "denied" as const;
      }
      if (attempted._tag === "Failure") {
        // Unavailable is an uncertain native outcome; retain the receipt probe on retries.
        if (attempted.failure === "denied")
          yield* rejectRemoteAcceptClaim(preparation.claim, "denied");
        return attempted.failure;
      }
      const recovered = yield* readLease(input.receiptKey);
      if (recovered !== undefined) {
        if (!sameReceiptIdentity(recovered, attempted.success)) return "denied" as const;
        return yield* viewFromRow(recovered, true);
      }
      return yield* insertLeaseReceipt(scopedInput, attempted.success, now, peer);
    }),
  );
  // The transaction must commit a known rejection before returning it as a failure.
  if (settled === "denied" && attempted._tag === "Success") {
    // Revocation can win while native acceptance is in flight. Stop again after its receipt exists.
    yield* executor.stop(input.receiptKey).pipe(Effect.result);
  }
  // A claim was already committed: post-claim unavailability is an unknown outcome, not non-acceptance.
  if (settled === "unavailable") return yield* unknownView(input.receiptKey);
  if (typeof settled === "string") return yield* Effect.fail(settled);
  return settled;
});

export const readRemoteWorkerLease = Effect.fn("RemoteWorkerLease.status")(function* (
  receiptKey: string,
  peer: RemotePeerCaller,
) {
  const access = yield* authorizeLease(receiptKey, peer, "read");
  if (access === undefined) return yield* unknownView(receiptKey);
  if (access.row === undefined) return yield* recoverRemoteWorkerLease(receiptKey, peer);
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
  if (access === undefined) return yield* unknownView(receiptKey);
  const executor = yield* RemoteWorkerExecutor;
  let active = access;
  if (active.row === undefined) {
    const recovered = yield* recoverRemoteWorkerLease(receiptKey, peer);
    if (recovered.phase !== "unknown") {
      if (recovered.phase !== "running") return recovered;
      const refreshed = yield* authorizeLease(receiptKey, peer, "dispatch");
      if (refreshed === undefined || refreshed.row === undefined) {
        return yield* unknownView(receiptKey);
      }
      active = refreshed;
    } else {
      const stopped = yield* executor.stop(receiptKey).pipe(Effect.result);
      if (stopped._tag === "Success") {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const current = yield* authorizeLease(receiptKey, peer, "dispatch");
            if (current === undefined) return yield* unknownView(receiptKey);
            if (current.row !== undefined) return yield* viewFromRow(current.row, true);
            const { claim, acceptance, projectRoot } = current;
            if (
              claim === undefined ||
              acceptance === null ||
              !validReceipt(stopped.success, projectRoot, acceptance.workspaceStrategy)
            ) {
              return yield* Effect.fail("denied" as const);
            }
            return yield* insertLeaseReceipt(
              {
                receiptKey,
                delegatedBotId: claim.bot_id,
                projectId: claim.project_id,
                workspaceStrategy: acceptance.workspaceStrategy,
                completionWake: acceptance.completionWake,
              },
              stopped.success,
              now,
              peer,
            );
          }),
        );
      }
      if (stopped.failure === "unavailable") return yield* Effect.fail("unavailable" as const);
      const { claim, acceptance } = active;
      const sql = yield* SqlClient.SqlClient;
      // A concurrent accept may persist a running lease before this fence commits.
      const appeared = yield* sql.withTransaction(
        Effect.gen(function* () {
          const existing = yield* readLease(receiptKey);
          if (existing !== undefined) return existing;
          if (claim !== undefined && acceptance !== null) {
            yield* rejectRemoteAcceptClaim(
              {
                receiptKey,
                peerClientId: claim.peer_client_id,
                botId: claim.bot_id,
                projectId: claim.project_id,
                projectRoot: claim.project_root,
                payloadDigest: acceptance.digest,
                acceptance,
              },
              "denied",
            );
          }
          return undefined;
        }),
      );
      if (appeared === undefined) return yield* unknownView(receiptKey);
      const refreshed = yield* authorizeLease(receiptKey, peer, "dispatch");
      if (refreshed === undefined || refreshed.row === undefined) {
        return yield* Effect.fail("unavailable" as const);
      }
      active = refreshed;
    }
  }
  const row = active.row;
  if (row === undefined) return yield* unknownView(receiptKey);
  if (row.phase !== "running" && row.phase !== "unknown") {
    return yield* viewFromRow(row, true);
  }
  const receipt = yield* executor.stop(receiptKey);
  return yield* updateVerifiedReceipt(row, receipt, peer, "dispatch", active.grant, now);
});

export const answerRemoteWorkerLease = Effect.fn("RemoteWorkerLease.answer")(function* (
  input: RemoteWorkerAnswerInput,
  now: string,
  peer: RemotePeerCaller,
) {
  if (!writable(peer)) return yield* Effect.fail("denied" as const);
  const access = yield* authorizeLease(input.receiptKey, peer, "dispatch");
  if (access === undefined || access.row === undefined) {
    return yield* Effect.fail("denied" as const);
  }
  if (access.row.phase !== "running" || access.row.run_id !== input.runId) {
    return yield* Effect.fail("denied" as const);
  }
  const executor = yield* RemoteWorkerExecutor;
  if (!executor.answer) return yield* Effect.fail("unavailable" as const);
  const answered = yield* executor.answer(input);
  const lease = yield* updateVerifiedReceipt(
    access.row,
    answered.receipt,
    peer,
    "dispatch",
    access.grant,
    now,
  );
  return { lease, alreadyResolved: answered.alreadyResolved };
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
  if (input.kind === "diff") {
    const { projectId, path: diffRef } = input;
    if (!projectId || !diffRef) return yield* Effect.fail("denied" as const);
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const [match] = yield* sql<{ receipt_key: string }>`
        SELECT receipt_key FROM exodus_remote_worker_leases
        WHERE project_id = ${projectId} AND diff_ref = ${diffRef}
          AND json_extract(usage_json, '$.ownerSessionId') = ${peer.sessionId}
      `;
        if (!match) return yield* Effect.fail("denied" as const);
        // A grant for a different Worker in the same project cannot reopen this receipt.
        const access = yield* authorizeLease(match.receipt_key, peer, "read");
        const row = access?.row;
        if (!row || !access.claim || (row.phase !== "completed" && row.phase !== "failed"))
          return yield* Effect.fail("denied" as const);
        const executor = yield* RemoteWorkerExecutor;
        const receipt = yield* executor.read(match.receipt_key);
        if (
          typeof receipt?.diff?.patch !== "string" ||
          !sameReceiptIdentity(row, receipt) ||
          receipt.phase !== row.phase ||
          receipt.diffRef !== diffRef ||
          remoteDiffRef(receipt.runId, receipt.diff.patch) !== diffRef
        )
          return yield* Effect.fail("unavailable" as const);
        return { text: receipt.diff.patch };
      }),
    );
  }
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
  const root = yield* projectWorkspaceRoot(projectId);
  if (root === undefined) return yield* Effect.fail("denied" as const);
  let authorized = false;
  for (const row of owned) {
    const meta = metaOf(row.usage_json);
    if (meta === null || !owns(row, peer) || row.project_id !== projectId) {
      return yield* Effect.fail("denied" as const);
    }
    const grant = yield* readPeerGrant({
      peer,
      delegatedBotId: meta.delegatedBotId,
      projectId,
      capability: "read",
    });
    if (grant === undefined) continue;
    const claim = yield* readRemoteAcceptClaim(row.receipt_key);
    if ((claim?.project_root ?? row.workspace_path) !== root) {
      return yield* Effect.fail("denied" as const);
    }
    authorized = true;
  }
  if (!authorized) return yield* Effect.fail("denied" as const);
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
  botQuestionAudience = false,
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
  const pendingInteractions =
    lease.phase === "running" && lease.returns.length > 0
      ? lease.returns.map((item) => ({
          returnId: item.returnId,
          kind: item.kind,
          audience:
            item.kind === "question" && botQuestionAudience ? ("bot" as const) : ("user" as const),
          prompt: item.prompt,
        }))
      : undefined;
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
    ...(pendingInteractions ? { pendingInteractions } : {}),
  };
};

export const completionWakeOf = (value: string | null | undefined): WorkCompletionWake =>
  value === "never" ? "never" : "origin";
