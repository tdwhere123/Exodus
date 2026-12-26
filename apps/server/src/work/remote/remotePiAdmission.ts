import { ExecutionSnapshot } from "@exodus/contracts/execution";
import {
  AuthSessionId,
  BindingId,
  ProjectId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { canonicalStatePath, isPathWithin } from "@exodus/shared/devHome";

import { readLiveInboundPeerWorkerGrantInTx } from "../../access/project-grants/InboundPeerWorkerGrants.ts";
import { GitWorkflowService } from "../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import { acceptanceOf, readRemoteAcceptClaim } from "./remoteAcceptClaims.ts";
import type {
  ExecutorReceipt,
  RemoteWorkerAcceptInput,
  RemoteWorkerExecutionScope,
} from "./remoteLease.ts";

const decodeSnapshot = Schema.decodeUnknownEffect(ExecutionSnapshot);
const encodeSnapshot = Schema.encodeEffect(Schema.fromJsonString(ExecutionSnapshot));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const prepareRemotePiWorkspace = Effect.fn("RemotePiExecutor.prepareWorkspace")(function* (
  input: RemoteWorkerAcceptInput,
  scope: RemoteWorkerExecutionScope,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(scope.projectRoot);
  if (input.workspaceStrategy === "project_root") return root;
  const parent = path.join(root, ".exodus", "remote-workers");
  if (!isPathWithin(path, root, yield* canonicalStatePath(parent))) {
    return yield* Effect.fail("denied" as const);
  }
  yield* fs.makeDirectory(parent, { recursive: true });
  const canonicalParent = yield* fs.realPath(parent);
  if (!isPathWithin(path, root, canonicalParent)) return yield* Effect.fail("denied" as const);
  const cwd = yield* fs.makeTempDirectory({ directory: canonicalParent, prefix: "worker-" });
  if (input.workspaceStrategy === "worktree") {
    const git = yield* GitWorkflowService;
    // The directory is empty; the native Git service owns worktree creation and repository policy.
    yield* scope.assertCurrent;
    yield* git.createWorktree({ cwd: root, refName: "HEAD", path: cwd });
  }
  const canonicalCwd = yield* fs.realPath(cwd);
  if (!isPathWithin(path, root, canonicalCwd)) return yield* Effect.fail("denied" as const);
  return canonicalCwd;
});

export const readRemotePiGrant = Effect.fn("RemotePiExecutor.readGrant")(function* (
  input: RemoteWorkerAcceptInput,
  scope: RemoteWorkerExecutionScope,
) {
  const sql = yield* SqlClient.SqlClient;
  const grant = yield* sql.withTransaction(
    readLiveInboundPeerWorkerGrantInTx(
      {
        peerSessionId: AuthSessionId.make(scope.peerSessionId),
        delegatedAlias: input.delegatedBotId,
        projectId: ProjectId.make(scope.projectId),
      },
      "dispatch",
    ),
  );
  const claim = yield* readRemoteAcceptClaim(input.receiptKey);
  const accepted = claim === undefined ? null : acceptanceOf(claim);
  if (
    !grant ||
    !accepted ||
    grant.projectRoot !== scope.projectRoot ||
    accepted.grantId !== grant.grantId ||
    accepted.revision !== grant.revision ||
    scope.allowedToolIds.some((id) => !grant.profile.allowedToolIds?.includes(id))
  ) {
    return yield* Effect.fail("denied" as const);
  }
  return grant;
});

/** Dedicated inbound admission: stored strictly outside local Bot/thread/run tables. */
export const admitRemotePiRun = Effect.fn("RemotePiExecutor.admit")(function* (
  input: RemoteWorkerAcceptInput,
  scope: RemoteWorkerExecutionScope,
  receipt: ExecutorReceipt,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* scope.assertCurrent;
      const grant = yield* readRemotePiGrant(input, scope);
      const now = DateTime.formatIso(yield* DateTime.now);
      const snapshot = yield* decodeSnapshot({
        snapshotId: `remote:${receipt.runId}`,
        bindingId: receipt.bindingId,
        bindingGeneration: 1,
        conversationId: null,
        projectId: scope.projectId,
        t3ThreadId: receipt.threadId,
        workspaceIdentity: {
          cwdSource: input.workspaceStrategy === "project_root" ? "projectRoot" : "worktreePath",
          cwd: receipt.workspacePath,
          trackedRoots: [receipt.workspacePath],
          extraRoots: [],
        },
        modelSelection: grant.profile.modelSelection,
        allowedToolIds: [...scope.allowedToolIds],
        toolPolicyRevision: grant.revision,
        allowedSkillIds: [],
        personaVersionRefs: {
          publicBaselineVersion: null,
          aboutMeVersion: null,
          selfAgreementVersion: null,
          selfHabitsVersion: null,
        },
        inboundPeerWorker: {
          kind: "inbound_peer_worker",
          peerSessionId: scope.peerSessionId,
          delegatedAlias: input.delegatedBotId,
          projectId: scope.projectId,
          grantId: grant.grantId,
          grantRevision: grant.revision,
          effectiveToolIds: [...scope.allowedToolIds],
        },
        createdAt: now,
      });
      yield* sql`INSERT INTO inbound_peer_worker_runs
      (run_id, binding_id, thread_id, receipt_key, provider_instance_id, status,
       snapshot_json, receipt_json, created_at, completed_at)
      VALUES (${receipt.runId}, ${receipt.bindingId}, ${receipt.threadId}, ${input.receiptKey},
        ${snapshot.modelSelection.instanceId}, 'starting', ${yield* encodeSnapshot(snapshot)},
        ${encodeUnknownJson(receipt)}, ${now}, NULL)`;
      return {
        snapshot,
        execution: {
          runId: RunId.make(receipt.runId),
          bindingId: BindingId.make(receipt.bindingId),
          bindingGeneration: 1,
        },
        threadId: ThreadId.make(receipt.threadId),
      };
    }),
  );
});

export const persistRemotePiReceipt = Effect.fn("RemotePiExecutor.persistReceipt")(function* (
  receiptKey: string,
  receipt: ExecutorReceipt,
) {
  const sql = yield* SqlClient.SqlClient;
  const [stored] = yield* sql`UPDATE inbound_peer_worker_runs SET status = ${receipt.phase},
    completed_at = ${receipt.phase === "running" ? null : DateTime.formatIso(yield* DateTime.now)},
    receipt_json = ${encodeUnknownJson(receipt)}
    WHERE run_id = ${receipt.runId} AND receipt_key = ${receiptKey}
    RETURNING run_id`;
  if (!stored) return yield* Effect.fail("unavailable" as const);
});

export const readRemotePiReceipt = Effect.fn("RemotePiExecutor.readDurableReceipt")(function* (
  receiptKey: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    status: string;
    receipt_json: string;
  }>`SELECT status, receipt_json FROM inbound_peer_worker_runs
    WHERE receipt_key = ${receiptKey}`;
  if (!row) return null;
  // A previous process cannot attest that a live native session survived a restart.
  if (["starting", "running", "waiting"].includes(row.status))
    return yield* Effect.fail("unavailable" as const);
  const parsed = yield* decodeUnknownJson(row.receipt_json).pipe(
    Effect.mapError(() => "unavailable" as const),
  );
  return parsed as ExecutorReceipt;
});
