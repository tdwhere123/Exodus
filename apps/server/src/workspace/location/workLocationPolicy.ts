import type { NATIVE_SHELL_TOOLS } from "@exodus/provider-core/server/toolCeiling";
import {
  projectGrantAllows,
  projectGrantRevision,
} from "../../access/project-grants/ProjectGrants.ts";
import type { BindingId, ConversationId } from "@exodus/contracts/protocol/identity";
import type { WorkLocationTarget } from "@exodus/contracts/workspace";
import { StartWorkerPayload, type WorkItem, type WorkAttempt } from "@exodus/contracts/work";
import { RunId, type WorkAttemptId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { canonicalStatePath, isPathWithin } from "@exodus/shared/devHome";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

const unavailable = { _tag: "configuration_unavailable" } as const;
const denied = { _tag: "permission_denied" } as const;

const workerOperationSchema = Schema.fromJsonString(
  Schema.Struct({ runId: RunId, payload: StartWorkerPayload }),
);

/** Human approval describes the entire proposed delegation. Live grants are pinned in
 * the operation identity; the originating binding remains the authority for the run. */
export const inspectWorkerWorkLocationInTx = Effect.fn("WorkLocationPolicy.inspectWorker")(
  function* (
    conversationId: ConversationId,
    runId: RunId,
    payload: StartWorkerPayload,
    phase: "admission" | "dispatch" = "admission",
  ) {
    if (
      payload.origin.conversationId !== conversationId ||
      payload.origin.bindingId === null ||
      payload.origin.initiator.kind !== "bot" ||
      payload.projectId === null ||
      (payload.parentRunId !== undefined && payload.parentRunId !== runId) ||
      (payload.targetEnvironmentId !== undefined && payload.targetEnvironmentId !== "local") ||
      payload.remoteProjectId != null ||
      (payload.workspaceStrategy !== undefined && payload.workspaceStrategy !== "project_root")
    )
      return yield* Effect.fail(denied);
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      bindingId: BindingId;
      bindingVersion: WorkLocationTarget["bindingVersion"];
      environmentId: string;
      cwd: string;
      grantRevision: number;
      originGrantRevision: number | null;
    }>`SELECT b.binding_id AS bindingId, b.version AS bindingVersion,
      b.environment_id AS environmentId, p.workspace_root AS cwd,
      ${projectGrantRevision(sql, sql`worker_bot.bot_id`, sql`p.project_id`, "work")} AS grantRevision,
      ${projectGrantRevision(sql, sql`b.bot_id`, sql`b.project_id`, "work")} AS originGrantRevision
      FROM exodus_execution_bindings b
      JOIN exodus_runs r ON r.thread_id = b.thread_id AND r.run_id = ${runId}
        AND (r.status IN ('preparing','starting','running','waiting')
          OR (${phase} = 'dispatch' AND r.status = 'completed'))
      JOIN exodus_bots origin_bot ON origin_bot.bot_id = b.bot_id AND origin_bot.lifecycle = 'active' AND origin_bot.deletion_barrier_at IS NULL
      JOIN exodus_bots worker_bot ON worker_bot.bot_id = ${payload.responsibleBotId} AND worker_bot.lifecycle = 'active' AND worker_bot.deletion_barrier_at IS NULL
      JOIN exodus_projects p ON p.project_id = ${payload.projectId} AND p.archived_at IS NULL AND p.deleted_at IS NULL
      WHERE b.binding_id = ${payload.origin.bindingId} AND b.conversation_id = ${conversationId}
        AND b.bot_id = ${payload.origin.initiator.botId} AND b.status = 'valid'
        AND ${projectGrantAllows(sql, sql`worker_bot.bot_id`, sql`p.project_id`, "work")}
        AND (b.project_id IS NULL OR ${projectGrantAllows(sql, sql`b.bot_id`, sql`b.project_id`, "work")})`;
    if (!row) return yield* Effect.fail(denied);
    if (row.environmentId !== "local") return yield* Effect.fail(unavailable);
    const canonicalCwd = yield* canonicalLocalWorkLocation(row.cwd);
    return {
      bindingId: row.bindingId,
      bindingVersion: row.bindingVersion,
      environmentId: "local",
      cwd: canonicalCwd,
      canonicalCwd,
      action: "worker" as const,
      operationId: canonicalJsonDigest([
        runId,
        payload,
        row.grantRevision,
        row.originGrantRevision,
      ]),
      operation: yield* Schema.encodeEffect(workerOperationSchema)({ runId, payload }).pipe(
        Effect.mapError(() => denied),
      ),
      grantRevision: row.grantRevision,
    };
  },
);

export const checkWorkerWorkLocationInTx = Effect.fn("WorkLocationPolicy.checkWorker")(function* (
  conversationId: ConversationId | null,
  runId: RunId | undefined,
  payload: StartWorkerPayload,
  admission?: { readonly attemptId: WorkAttemptId; readonly cwd: string },
) {
  if (conversationId === null) return;
  const policy = yield* readWorkLocationPolicyInTx(conversationId);
  if (policy.locked === 0) return;
  if (runId === undefined) return yield* Effect.fail(denied);
  const target = yield* inspectWorkerWorkLocationInTx(conversationId, runId, payload);
  if (admission && (yield* canonicalLocalWorkLocation(admission.cwd)) !== target.canonicalCwd)
    return yield* Effect.fail(denied);
  yield* checkResolvedOperationInTx(
    conversationId,
    policy,
    target,
    admission
      ? { phase: "worker_admit", resourceId: admission.attemptId }
      : { phase: "worker_preview", resourceId: "" },
  );
});

/** The consumed row is the authority for this attempt, including after restart. */
export const verifyWorkerWorkLocationInTx = Effect.fn("WorkLocationPolicy.verifyWorker")(function* (
  work: WorkItem,
  attempt: WorkAttempt,
) {
  if (work.origin.conversationId === null) return;
  const policy = yield* readWorkLocationPolicyInTx(work.origin.conversationId);
  const sql = yield* SqlClient.SqlClient;
  const [approval] = yield* sql<{ operation: string; lockVersion: number; cwd: string }>`
      SELECT c.operation, c.lock_version AS lockVersion, b.cwd
      FROM exodus_work_location_confirmations c
      JOIN exodus_work_attempts a ON a.attempt_id = c.resource_id
      JOIN exodus_work_items w ON w.work_item_id = a.work_item_id AND w.current_attempt_id = a.attempt_id
      JOIN exodus_execution_bindings b ON b.binding_id = a.binding_id AND b.status = 'valid'
      WHERE c.resource_id = ${attempt.attemptId} AND c.action = 'worker' AND c.consumed_at IS NOT NULL
        AND c.conversation_id = ${work.origin.conversationId}
        AND w.status != 'cancelled' AND w.responsible_bot_id = ${work.responsibleBotId}
        AND w.project_id = ${work.projectId} AND b.bot_id = w.responsible_bot_id
        AND b.project_id = w.project_id AND b.environment_id = 'local'
        AND a.binding_id = ${attempt.bindingId} AND a.parent_run_id = ${attempt.parentRunId}
        AND a.execution_snapshot_id = ${attempt.executionSnapshotId}`;
  if (!approval) {
    if (policy.locked !== 0) return yield* Effect.fail(denied);
    return;
  }
  if (policy.version !== approval.lockVersion || policy.locked !== 1)
    return yield* Effect.fail(denied);
  const { runId, payload } = yield* Schema.decodeEffect(workerOperationSchema)(
    approval.operation,
  ).pipe(Effect.mapError(() => denied));
  if (
    runId !== attempt.parentRunId ||
    payload.projectId !== work.projectId ||
    payload.responsibleBotId !== work.responsibleBotId ||
    payload.origin.bindingId !== work.origin.bindingId
  )
    return yield* Effect.fail(denied);
  // Only this consumed attempt can outlive its normally completed parent.
  const target = yield* inspectWorkerWorkLocationInTx(
    work.origin.conversationId,
    runId,
    payload,
    "dispatch",
  );
  if ((yield* canonicalLocalWorkLocation(approval.cwd)) !== target.canonicalCwd)
    return yield* Effect.fail(denied);
  yield* checkResolvedOperationInTx(work.origin.conversationId, policy, target, {
    phase: "worker_verify",
    resourceId: attempt.attemptId,
  });
});

interface PolicyRow {
  readonly version: number;
  readonly locked: number;
  readonly environmentId: string | null;
  readonly canonicalCwd: string | null;
}

export const readWorkLocationPolicyInTx = Effect.fn("WorkLocationPolicy.read")(function* (
  conversationId: ConversationId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<PolicyRow>`
    SELECT version, locked, environment_id AS environmentId, canonical_cwd AS canonicalCwd
    FROM exodus_work_location_policies WHERE conversation_id = ${conversationId}
  `;
  // Only the migration/creation trigger establishes unlocked. Missing state never does.
  if (
    row === undefined ||
    (row.locked !== 0 && row.locked !== 1) ||
    (row.locked === 1 && (!row.environmentId || !row.canonicalCwd))
  )
    return yield* Effect.fail(unavailable);
  return row;
});

// A Worker can choose its own tools and workspace. A project grant alone does not
// approve that delegation while the originating conversation is locked.
export const allowsAutonomousWorkerInTx = Effect.fn("WorkLocationPolicy.allowsAutonomousWorker")(
  function* (conversationId: ConversationId | null) {
    if (conversationId === null) return true;
    return yield* readWorkLocationPolicyInTx(conversationId).pipe(
      Effect.map((policy) => policy.locked === 0),
      Effect.catchTags({ configuration_unavailable: () => Effect.succeed(false) }),
    );
  },
);

export const canonicalLocalWorkLocation = Effect.fn("WorkLocationPolicy.canonicalLocal")(function* (
  cwd: string,
) {
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(fs) || Option.isNone(path) || !path.value.isAbsolute(cwd))
    return yield* Effect.fail(unavailable);
  return yield* canonicalStatePath(cwd).pipe(
    Effect.provideService(FileSystem.FileSystem, fs.value),
    Effect.provideService(Path.Path, path.value),
    Effect.mapError(() => unavailable),
  );
});

/** Called inside the pointer transaction, including restore and grant-resumed switches. */
export const checkWorkLocationSwitchInTx = Effect.fn("WorkLocationPolicy.switch")(function* (
  conversationId: ConversationId,
  targetBindingId: BindingId,
) {
  const policy = yield* readWorkLocationPolicyInTx(conversationId);
  if (policy.locked === 0) return;
  const sql = yield* SqlClient.SqlClient;
  const [target] = yield* sql<{ cwd: string; environmentId: string }>`
    SELECT cwd, environment_id AS environmentId FROM exodus_execution_bindings
    WHERE binding_id = ${targetBindingId} AND conversation_id = ${conversationId} AND status = 'valid'
  `;
  if (!target || target.environmentId !== "local" || policy.environmentId !== "local")
    return yield* Effect.fail(denied);
  const canonical = yield* canonicalLocalWorkLocation(target.cwd);
  if (canonical !== policy.canonicalCwd) return yield* Effect.fail(denied);
});

/** Target comes from a trusted execution adapter, never from a model's approval claim. */
export const inspectWorkLocationTargetInTx = Effect.fn("WorkLocationPolicy.inspectTarget")(
  function* (conversationId: ConversationId, target: WorkLocationTarget) {
    if (target.action === "worker") {
      const { runId, payload } = yield* Schema.decodeEffect(workerOperationSchema)(
        target.operation,
      ).pipe(Effect.mapError(() => denied));
      const resolved = yield* inspectWorkerWorkLocationInTx(conversationId, runId, payload);
      if (
        target.bindingId !== resolved.bindingId ||
        target.bindingVersion !== resolved.bindingVersion ||
        target.environmentId !== resolved.environmentId ||
        target.operationId !== resolved.operationId ||
        (yield* canonicalLocalWorkLocation(target.cwd)) !== resolved.canonicalCwd
      )
        return yield* Effect.fail(denied);
      return resolved;
    }
    const sql = yield* SqlClient.SqlClient;
    const [binding] = yield* sql<{
      version: number;
      environmentId: string;
      cwd: string;
      projectId: string | null;
      grantRevision: number | null;
    }>`
    SELECT b.version, b.environment_id AS environmentId, b.cwd, b.project_id AS projectId,
      ${projectGrantRevision(sql, sql`b.bot_id`, sql`b.project_id`, "work")} AS grantRevision
    FROM exodus_execution_bindings b
    JOIN exodus_bots bot ON bot.bot_id = b.bot_id AND bot.lifecycle = 'active'
    WHERE b.binding_id = ${target.bindingId} AND b.status = 'valid'
      AND b.conversation_id = ${conversationId}
  `;
    if (
      !binding ||
      binding.version !== target.bindingVersion ||
      (binding.projectId !== null && binding.grantRevision === null)
    )
      return yield* Effect.fail(denied);
    // Remote canonicalization requires an attestation from that host. Until wired, fail closed.
    if (target.environmentId !== "local" || binding.environmentId !== "local")
      return yield* Effect.fail(unavailable);
    const canonicalCwd = yield* canonicalLocalWorkLocation(target.cwd);
    const bindingRoot = yield* canonicalLocalWorkLocation(binding.cwd);
    const path = yield* Effect.serviceOption(Path.Path);
    if (Option.isNone(path)) return yield* Effect.fail(unavailable);
    if (!isPathWithin(path.value, bindingRoot, canonicalCwd)) return yield* Effect.fail(denied);
    return { ...target, canonicalCwd, grantRevision: binding.grantRevision };
  },
);

export function shellOperation(
  runId: string,
  toolCallId: string,
  command: string,
  tool: (typeof NATIVE_SHELL_TOOLS)[number] = "bash",
) {
  return {
    operationId: JSON.stringify([runId, toolCallId]),
    operation: JSON.stringify([tool, command]),
  };
}

export function fileOperation(
  runId: string,
  toolCallId: string,
  tool: "write" | "edit",
  inputSha256: string,
) {
  return {
    operationId: JSON.stringify([runId, toolCallId]),
    operation: JSON.stringify([tool, inputSha256]),
  };
}

// The launcher confirms before releasing the process. The file adapter consumes
// before O_CREAT and checks that same open again before truncation.
type ManagedAdmission = {
  readonly phase:
    | "reserve"
    | "launch"
    | "confirm"
    | "renew"
    | "preview"
    | "open"
    | "verify"
    | "worker_preview"
    | "worker_admit"
    | "worker_verify";
  readonly resourceId: string;
};

/** Revalidate against live authority at each transition. A failed launch never refunds a
 * consumed grant, since missing process feedback does not establish non-execution. */
export const checkWorkLocationOperationInTx = Effect.fn("WorkLocationPolicy.checkOperation")(
  function* (
    conversationId: ConversationId,
    target: WorkLocationTarget,
    approval?: string | ManagedAdmission,
  ) {
    const policy = yield* readWorkLocationPolicyInTx(conversationId);
    const resolved = yield* inspectWorkLocationTargetInTx(conversationId, target);
    yield* checkResolvedOperationInTx(conversationId, policy, resolved, approval);
  },
);

const checkResolvedOperationInTx = Effect.fn("WorkLocationPolicy.checkResolvedOperation")(
  function* (
    conversationId: ConversationId,
    policy: PolicyRow,
    target: WorkLocationTarget & {
      readonly canonicalCwd: string;
      readonly grantRevision: number | null;
    },
    approval?: string | ManagedAdmission,
  ) {
    if (policy.locked === 0) return;
    const path = yield* Effect.serviceOption(Path.Path);
    if (Option.isNone(path)) return yield* Effect.fail(unavailable);
    const within = isPathWithin(path.value, policy.canonicalCwd!, target.canonicalCwd);
    // A shell's cwd does not bound its effects; a Worker also needs its inherited lock checked.
    // Only a concrete file write whose actual path is within scope can proceed without confirmation.
    if (policy.environmentId === target.environmentId && within && target.action === "write")
      return;
    if (approval === undefined) return yield* Effect.fail(denied);
    const sql = yield* SqlClient.SqlClient;
    const managed = typeof approval === "string" ? undefined : approval;
    if (managed) {
      const file = ["preview", "open", "verify"].includes(managed.phase);
      const worker = ["worker_preview", "worker_admit", "worker_verify"].includes(managed.phase);
      if (target.action !== (worker ? "worker" : file ? "write" : "execute"))
        return yield* Effect.fail(denied);
    }
    const scope = sql`conversation_id = ${conversationId}
      AND lock_version = ${policy.version} AND binding_id = ${target.bindingId}
      AND binding_version = ${target.bindingVersion} AND grant_revision IS ${target.grantRevision}
      AND environment_id = ${target.environmentId} AND canonical_cwd = ${target.canonicalCwd}
      AND action = ${target.action} AND operation_id = ${target.operationId}
      ${target.action === "worker" ? sql`` : sql`AND operation = ${target.operation}`}`;
    if (
      managed?.phase === "renew" ||
      managed?.phase === "verify" ||
      managed?.phase === "worker_verify"
    ) {
      // Expiry bounds admission. No other process or file handle can use the receipt.
      const [running] = yield* sql`SELECT 1 FROM exodus_work_location_confirmations
        WHERE ${scope} AND consumed_at IS NOT NULL AND resource_id = ${managed.resourceId}`;
      if (!running) return yield* Effect.fail(denied);
      return;
    }
    const [match] = yield* sql<{ id: string }>`SELECT confirmation_id AS id
      FROM exodus_work_location_confirmations WHERE ${scope}
      ${typeof approval === "string" ? sql`AND confirmation_id = ${approval}` : sql``}
      AND consumed_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      ORDER BY rowid LIMIT 1`;
    if (!match) return yield* Effect.fail(denied);
    if (
      managed &&
      managed.phase !== "confirm" &&
      managed.phase !== "open" &&
      managed.phase !== "worker_admit"
    )
      return;
    const [consumed] = yield* sql`
      UPDATE exodus_work_location_confirmations
      SET consumed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resource_id = ${managed?.resourceId ?? null}
      WHERE confirmation_id = ${match.id} AND consumed_at IS NULL
        AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      RETURNING confirmation_id`;
    if (!consumed) return yield* Effect.fail(denied);
  },
);
