import {
  ProviderSessionId,
  type ProviderInstanceId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type { McpProviderSessions } from "@exodus/provider-core/server/McpProviderSessions";
import type { MaintenanceCompactionOutcome } from "@exodus/provider-core/server/maintenanceCompaction";
import type { ProviderAdapterV2Error } from "../policy/runtime/providerRuntimeErrors.ts";
import type { ProviderAdapterV2SessionRuntime } from "../policy/runtime/providerRuntimeTypes.ts";
import type {
  ExecutionRunIdentity,
  McpProviderSessionConfig,
} from "@exodus/provider-core/server/mcpSession";
import type { KeyedLock } from "@exodus/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { readExecutionSnapshot } from "../../binding/executionSnapshots.ts";
import { executionDispatchSelection } from "../../binding/executionStart.ts";
import type { ProviderInstallationGate } from "../../provider/installation/ProviderInstallationGate.ts";
import type { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";

type MaintenanceCompactionInput = Parameters<
  NonNullable<ProviderAdapterV2SessionRuntime["compactIdle"]>
>[0];

export function sessionKey(providerSessionId: ProviderSessionId): string {
  return String(providerSessionId);
}

export const cancelIdleFiber = (fiber: Fiber.Fiber<void, never> | null) =>
  fiber === null ? Effect.void : Fiber.interrupt(fiber).pipe(Effect.ignore);

export type CompactIdleThread = (
  input: Omit<MaintenanceCompactionInput, "operationId"> & {
    /**
     * Process-local now from the idle-compaction wait origin. Read this at the
     * locked decision; a sample taken before allocate/`sessionOpen.withLock` is
     * stale if the lock is held across the start deadline.
     */
    readonly readNowMs: Effect.Effect<number>;
  },
) => Effect.Effect<MaintenanceCompactionOutcome, ProviderAdapterV2Error>;

export const observeSessionActivity = <E>(
  providerSessionId: ProviderSessionId,
  activity: Effect.Effect<void, E>,
) =>
  activity.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
        providerSessionId,
        cause,
      }),
    ),
  );

interface LiveMaintenanceSession {
  readonly runtime: Pick<ProviderAdapterV2SessionRuntime, "compactIdle">;
  readonly execution?: ExecutionRunIdentity;
  readonly threadId: ThreadId;
  readonly mcpCredentialId: string | undefined;
  readonly busyTurns: { readonly size: number };
}

interface IdleCompactionSessionOptions {
  readonly registry: ProviderAdapterRegistryV2["Service"];
  readonly mcpSessionRegistry: {
    readonly issue: (request: {
      readonly threadId: ThreadId;
      readonly providerInstanceId: ProviderInstanceId;
      readonly execution: ExecutionRunIdentity;
      readonly maintenanceOperationId: string;
    }) => Effect.Effect<{ readonly config: McpProviderSessionConfig }>;
    readonly armMaintenance?: (
      credentialId: string,
      runId: RunId,
      operationId: string,
    ) => Effect.Effect<boolean>;
    readonly revokeMaintenance?: (credentialId: string, operationId: string) => Effect.Effect<void>;
  };
  readonly mcpSessions: McpProviderSessions["Service"];
  readonly clearMcpSession: (threadId: ThreadId, credentialId: string) => Effect.Effect<void>;
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly installationGate: ProviderInstallationGate["Service"];
  readonly sessionOpen: KeyedLock<ProviderSessionId>;
  readonly configureMcp: boolean;
  readonly liveSessions: Effect.Effect<ReadonlyMap<string, LiveMaintenanceSession>>;
  readonly touch: (id: ProviderSessionId) => Effect.Effect<void>;
}

const resume = Effect.fn("IdleCompactionSession.resume")(function* (
  deps: IdleCompactionSessionOptions,
  sql: Option.Option<SqlClient.SqlClient>,
  input: MaintenanceCompactionInput,
  threadId: ThreadId,
  providerSessionId: ProviderSessionId,
) {
  const { providerThread, settledRunId, operationId } = input;
  const sessionFile = providerThread.nativeThreadRef?.nativeId;
  const providerInstanceId = providerThread.providerInstanceId;
  if (sql._tag === "None" || !deps.configureMcp || sessionFile == null) return undefined;
  const snapshot = yield* readExecutionSnapshot({ runId: settledRunId }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql.value),
    Effect.orElseSucceed(() => undefined),
  );
  if (
    snapshot?.t3ThreadId !== threadId ||
    snapshot.modelSelection.instanceId !== providerInstanceId
  )
    return undefined;
  const execution = {
    runId: settledRunId,
    bindingId: snapshot.bindingId,
    bindingGeneration: snapshot.bindingGeneration,
  };
  const adapter = yield* deps.registry.get(providerInstanceId).pipe(Effect.option);
  if (adapter._tag === "None") return undefined;
  return yield* Effect.acquireUseRelease(
    deps.mcpSessionRegistry.issue({
      threadId,
      providerInstanceId,
      execution,
      maintenanceOperationId: operationId,
    }),
    ({ config }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* deps.mcpSessions.set(config);
          const modelSelection = executionDispatchSelection(snapshot.modelSelection);
          const runtime = yield* deps.installationGate.execute(
            providerInstanceId,
            adapter.value.openSession(
              {
                threadId,
                providerSessionId,
                modelSelection,
                runtimePolicy: {
                  cwd: snapshot.workspaceIdentity.cwd,
                  runtimeMode: "approval-required",
                  interactionMode: "default",
                },
                execution: {
                  identity: execution,
                  projectId: snapshot.projectId,
                  allowedToolIds: [],
                  skills: [],
                },
                maintenanceOperationId: operationId,
                initialNativeThreadId: sessionFile,
              },
              deps.idAllocator,
            ),
          );
          if (runtime.compactIdle === undefined) return undefined;
          yield* runtime.observeExecution ?? Effect.void;
          const resumed = yield* runtime.resumeThread({ providerThread, modelSelection });
          if (resumed.nativeThreadRef?.nativeId !== sessionFile) return undefined;
          return yield* runtime.compactIdle(input);
        }),
      ),
    ({ config }) => deps.clearMcpSession(threadId, config.providerSessionId),
  );
});

export const makeIdleCompactionSession = Effect.fn("IdleCompactionSession.make")(function* (
  deps: IdleCompactionSessionOptions,
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const claimedRuns = new Map<ThreadId, RunId>();
  const compact: CompactIdleThread = Effect.fn("IdleCompactionSession.compact")(
    function* (candidate): Effect.fn.Return<MaintenanceCompactionOutcome, ProviderAdapterV2Error> {
      const { readNowMs, ...rest } = candidate;
      const { providerThread, settledRunId } = rest;
      const threadId = providerThread.appThreadId;
      if (threadId === null || providerThread.driver !== "pi") {
        return { status: "skipped", reason: "The Pi session is detached." };
      }
      const operationId = yield* deps.idAllocator.allocate
        .event({ threadId })
        .pipe(Effect.orElseSucceed(() => undefined));
      if (operationId === undefined) {
        return { status: "skipped", reason: "The maintenance operation could not be allocated." };
      }
      const input = { ...rest, operationId };
      const providerSessionId =
        providerThread.providerSessionId ?? ProviderSessionId.make(`maintenance:${operationId}`);
      return yield* deps.sessionOpen.withLock(
        providerSessionId,
        Effect.gen(function* () {
          const nowMs = yield* readNowMs;
          if (claimedRuns.get(threadId) === settledRunId || nowMs >= input.startDeadlineMs) {
            return {
              status: "skipped",
              reason: "This settled Run has no unclaimed maintenance window.",
            } as const;
          }
          const entry = (yield* deps.liveSessions).get(sessionKey(providerSessionId));
          claimedRuns.set(threadId, settledRunId);
          if (entry === undefined) {
            return (
              (yield* resume(deps, sql, input, threadId, providerSessionId)) ??
              ({
                status: "skipped",
                reason: "The Pi session could not resume for maintenance.",
              } as const)
            );
          }
          const compactIdle = entry.runtime.compactIdle;
          const credentialId = entry.threadId === threadId ? entry.mcpCredentialId : undefined;
          const { armMaintenance, revokeMaintenance } = deps.mcpSessionRegistry;
          if (
            compactIdle === undefined ||
            credentialId === undefined ||
            armMaintenance === undefined ||
            revokeMaintenance === undefined ||
            entry.execution?.runId !== settledRunId ||
            entry.busyTurns.size !== 0
          )
            return {
              status: "skipped",
              reason: "The settled Run has no idle Pi session.",
            } as const;
          yield* deps.touch(providerSessionId);
          return yield* Effect.acquireUseRelease(
            armMaintenance(credentialId, settledRunId, operationId),
            (armed) =>
              armed
                ? compactIdle(input)
                : Effect.succeed({
                    status: "skipped",
                    reason: "The maintenance permit is unavailable.",
                  } as const),
            (armed) => (armed ? revokeMaintenance(credentialId, operationId) : Effect.void),
          );
        }),
      );
    },
  );
  return compact;
});
