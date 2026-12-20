import type { BindingId, ConversationId } from "@exodus/contracts/protocol/identity";
import type { WorkLocationTarget } from "@exodus/contracts/workspace";
import { canonicalStatePath, isPathWithin } from "@exodus/shared/devHome";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

const unavailable = { _tag: "configuration_unavailable" } as const;
const denied = { _tag: "permission_denied" } as const;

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
    const sql = yield* SqlClient.SqlClient;
    const [binding] = yield* sql<{
      version: number;
      environmentId: string;
      cwd: string;
      projectId: string | null;
      grantRevision: number | null;
    }>`
    SELECT b.version, b.environment_id AS environmentId, b.cwd, b.project_id AS projectId,
      g.revision AS grantRevision
    FROM exodus_execution_bindings b
    JOIN exodus_bots bot ON bot.bot_id = b.bot_id AND bot.lifecycle = 'active'
    LEFT JOIN exodus_bot_project_grants g ON g.bot_id = b.bot_id AND g.project_id = b.project_id
      AND g.status = 'active' AND g.access = 'work'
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

export function shellOperation(runId: string, toolCallId: string, command: string) {
  return {
    operationId: JSON.stringify([runId, toolCallId]),
    operation: JSON.stringify(["bash", command]),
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
  readonly phase: "reserve" | "launch" | "confirm" | "renew" | "preview" | "open" | "verify";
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
    if (policy.locked === 0) return;
    const path = yield* Effect.serviceOption(Path.Path);
    if (Option.isNone(path)) return yield* Effect.fail(unavailable);
    const within = isPathWithin(path.value, policy.canonicalCwd!, resolved.canonicalCwd);
    // A shell's cwd does not bound its effects; a Worker also needs its inherited lock checked.
    // Only a concrete file write whose actual path is within scope can proceed without confirmation.
    if (policy.environmentId === target.environmentId && within && target.action === "write")
      return;
    if (approval === undefined) return yield* Effect.fail(denied);
    const sql = yield* SqlClient.SqlClient;
    const managed = typeof approval === "string" ? undefined : approval;
    if (managed) {
      const file = ["preview", "open", "verify"].includes(managed.phase);
      if (target.action !== (file ? "write" : "execute")) return yield* Effect.fail(denied);
    }
    const scope = sql`conversation_id = ${conversationId}
      AND lock_version = ${policy.version} AND binding_id = ${target.bindingId}
      AND binding_version = ${target.bindingVersion} AND grant_revision IS ${resolved.grantRevision}
      AND environment_id = ${target.environmentId} AND canonical_cwd = ${resolved.canonicalCwd}
      AND action = ${target.action} AND operation_id = ${target.operationId}
      AND operation = ${target.operation}`;
    if (managed?.phase === "renew" || managed?.phase === "verify") {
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
    if (managed && managed.phase !== "confirm" && managed.phase !== "open") return;
    const [consumed] = yield* sql`
      UPDATE exodus_work_location_confirmations
      SET consumed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resource_id = ${managed?.resourceId ?? null}
      WHERE confirmation_id = ${match.id} AND consumed_at IS NULL
        AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      RETURNING confirmation_id`;
    if (!consumed) return yield* Effect.fail(denied);
  },
);
