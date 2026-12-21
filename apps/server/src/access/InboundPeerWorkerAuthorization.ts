import { ExecutionSnapshot } from "@exodus/contracts/execution";
import type {
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import { canonicalizeToolId } from "@exodus/provider-core/server/toolCeiling";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readLiveInboundPeerWorkerGrantInTx } from "./project-grants/InboundPeerWorkerGrants.ts";
import { AuthSessionRepository } from "./session/store/AuthSessions.ts";

export type InboundPeerWorkerExecutionOwner = NonNullable<ExecutionSnapshot["inboundPeerWorker"]>;
export type ExecutionCredential = {
  readonly threadId: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly execution?: ExecutionRunIdentity;
};

export const isInboundPeerWorkerThreadInTx = Effect.fn(
  "InboundPeerWorkerAuthorization.isInboundThread",
)(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const [inboundRow] = yield* sql`SELECT 1 FROM inbound_peer_worker_runs
      WHERE thread_id = ${threadId} LIMIT 1`;
  if (inboundRow !== undefined) return true;
  const [row] = yield* sql`SELECT 1 FROM exodus_execution_snapshots
      WHERE thread_id = ${threadId} AND json_type(snapshot_json, '$.inboundPeerWorker') IS NOT NULL LIMIT 1`;
  return row !== undefined;
});
export type InboundPeerWorkerOperation =
  | { readonly kind: "send" }
  | { readonly kind: "project"; readonly projectId: ProjectId }
  | { readonly kind: "tool"; readonly toolId: string }
  | { readonly kind: "bot_private" };

// No Bot or conversation authority is inherited, even when the tool ceiling contains an MCP ID.
const nativeTools = new Set(["read", "grep", "find", "ls", "bash", "edit", "write"]);
const readTools = new Set(["read", "grep", "find", "ls"]);
const isInboundPeerWorkerOwner = Schema.is(ExecutionSnapshot.fields.inboundPeerWorker.schema);
const decodeExecutionSnapshot = Schema.decodeUnknownEffect(ExecutionSnapshot);

export const readInboundPeerWorkerSnapshotInTx = Effect.fn(
  "InboundPeerWorkerAuthorization.readSnapshot",
)(function* (runId: RunId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly json: string }>`
    SELECT snapshot_json AS json FROM inbound_peer_worker_runs WHERE run_id = ${runId}
  `;
  if (!row) return undefined;
  const raw = yield* Effect.try(() => JSON.parse(row.json) as unknown).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (raw === undefined) return undefined;
  return yield* decodeExecutionSnapshot(raw).pipe(Effect.orElseSucceed(() => undefined));
});

/** Caller owns the transaction. Absence, malformed evidence and lookup failures fail closed. */
export const authorizeInboundPeerWorkerInTx = Effect.fn("InboundPeerWorkerAuthorization.authorize")(
  function* (owner: InboundPeerWorkerExecutionOwner, operation: InboundPeerWorkerOperation) {
    if (!isInboundPeerWorkerOwner(owner)) return false;
    const sessions = yield* Effect.serviceOption(AuthSessionRepository);
    if (Option.isNone(sessions)) return false;
    const capability =
      operation.kind === "tool" && !readTools.has(operation.toolId) ? "dispatch" : "read";
    const grant = yield* readLiveInboundPeerWorkerGrantInTx(owner, capability).pipe(
      Effect.provideService(AuthSessionRepository, sessions.value),
      Effect.orElseSucceed(() => undefined),
    );
    if (!grant || grant.grantId !== owner.grantId || grant.revision !== owner.grantRevision)
      return false;
    const liveTools = grant.profile.allowedToolIds ?? [];
    if (
      owner.effectiveToolIds.some((id) => canonicalizeToolId(id) !== id || !liveTools.includes(id))
    )
      return false;
    switch (operation.kind) {
      case "send":
        return true;
      case "project":
        return operation.projectId === owner.projectId;
      case "bot_private":
        return false;
      case "tool":
        return (
          nativeTools.has(operation.toolId) &&
          owner.effectiveToolIds.some((id) => id === operation.toolId)
        );
    }
  },
);

export const readInboundPeerWorkerToolIdsInTx = Effect.fn(
  "InboundPeerWorkerAuthorization.readToolIds",
)(function* (owner: InboundPeerWorkerExecutionOwner) {
  const checked = yield* Effect.forEach(owner.effectiveToolIds, (toolId) =>
    authorizeInboundPeerWorkerInTx(owner, { kind: "tool", toolId }).pipe(
      Effect.map((allowed) => (allowed ? toolId : null)),
    ),
  );
  return checked.filter((id) => id !== null);
});

const validateInboundSnapshot = (
  snapshot: ExecutionSnapshot | undefined,
  credential: ExecutionCredential,
): InboundPeerWorkerExecutionOwner | null => {
  const owner = snapshot?.inboundPeerWorker;
  const execution = credential.execution;
  if (
    !snapshot ||
    !owner ||
    !execution ||
    snapshot.bindingId !== execution.bindingId ||
    snapshot.bindingGeneration !== execution.bindingGeneration ||
    snapshot.t3ThreadId !== credential.threadId ||
    snapshot.modelSelection.instanceId !== credential.providerInstanceId ||
    snapshot.editorDisclosure ||
    snapshot.allowedSkillIds.length > 0 ||
    Object.values(snapshot.personaVersionRefs).some((ref) => ref !== null) ||
    snapshot.audience != null ||
    snapshot.origin != null ||
    snapshot.automationGrant != null ||
    (snapshot.disclosures?.length ?? 0) > 0 ||
    (snapshot.sourceDependencies?.length ?? 0) > 0 ||
    snapshot.allowedToolIds.length !== owner.effectiveToolIds.length ||
    snapshot.allowedToolIds.some((id) => !owner.effectiveToolIds.includes(id))
  ) {
    return null;
  }
  return owner;
};

/** undefined is a local snapshot; null is inbound evidence that must never fall back to Bot grants. */
export const readInboundPeerWorkerPermitInTx = Effect.fn(
  "InboundPeerWorkerAuthorization.readPermit",
)(function* (credential: ExecutionCredential) {
  if (!credential.execution) return undefined;
  const sql = yield* SqlClient.SqlClient;
  const [inboundRow] = yield* sql<{
    readonly json: string;
    readonly bindingId: string;
    readonly threadId: string;
    readonly providerInstanceId: string;
    readonly status: string;
  }>`
      SELECT snapshot_json AS json, binding_id AS bindingId, thread_id AS threadId,
             provider_instance_id AS providerInstanceId, status
      FROM inbound_peer_worker_runs
      WHERE run_id = ${credential.execution.runId}
    `;
  if (inboundRow !== undefined) {
    if (
      inboundRow.bindingId !== credential.execution.bindingId ||
      inboundRow.threadId !== credential.threadId ||
      inboundRow.providerInstanceId !== (credential.providerInstanceId ?? "") ||
      !["starting", "running", "waiting"].includes(inboundRow.status)
    ) {
      return null;
    }
    const raw = yield* Effect.try(() => JSON.parse(inboundRow.json) as unknown).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    const snapshot =
      raw === undefined
        ? undefined
        : yield* decodeExecutionSnapshot(raw).pipe(Effect.orElseSucceed(() => undefined));
    const owner = validateInboundSnapshot(snapshot, credential);
    if (!owner || !(yield* authorizeInboundPeerWorkerInTx(owner, { kind: "send" }))) return null;
    return owner;
  }
  const [row] = yield* sql<{ readonly json: string }>`
      SELECT snapshot_json AS json FROM exodus_execution_snapshots
      WHERE run_id = ${credential.execution.runId}
    `;
  if (!row) return null;
  const raw = yield* Effect.try(() => JSON.parse(row.json) as Record<string, unknown>).pipe(
    Effect.orElseSucceed(() => null),
  );
  if (!raw) return null;
  if (!("inboundPeerWorker" in raw)) return undefined;
  const snapshot = yield* decodeExecutionSnapshot(raw).pipe(Effect.orElseSucceed(() => undefined));
  const owner = validateInboundSnapshot(snapshot, credential);
  if (!owner) return null;
  const [active] = yield* sql`
      SELECT run.run_id FROM exodus_runs AS run
      JOIN exodus_threads AS thread ON thread.thread_id = run.thread_id
      WHERE run.run_id = ${credential.execution.runId} AND run.thread_id = ${credential.threadId}
        AND run.provider_instance_id = ${credential.providerInstanceId ?? ""}
        AND run.status IN ('starting', 'running', 'waiting')
        AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
    `;
  if (!active || !(yield* authorizeInboundPeerWorkerInTx(owner, { kind: "send" }))) return null;
  return owner;
});
