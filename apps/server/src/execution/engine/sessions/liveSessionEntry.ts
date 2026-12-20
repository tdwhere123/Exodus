import type { ModelSelection, OrchestrationV2ProviderThread } from "@exodus/contracts/execution";
import type { ThreadId, ProviderThreadId } from "@exodus/contracts/protocol/identity";
import type * as Cause from "effect/Cause";
import type * as Fiber from "effect/Fiber";
import type * as Queue from "effect/Queue";
import type * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import type { ProviderAdapterV2Error } from "../policy/runtime/providerRuntimeErrors.ts";
import type { RuntimeSessionEvent } from "../policy/runtime/providerRuntimeEvents.ts";
import type { ProviderAdapterV2SessionRuntime } from "../policy/runtime/providerRuntimeTypes.ts";
import type { ProviderRuntimePolicy } from "../../provider/providerRuntimePolicy.ts";
import type * as Pool from "./idleSessionPool.ts";

export type ProviderSessionEventQueue = Queue.Queue<
  RuntimeSessionEvent,
  ProviderAdapterV2Error | Cause.Done
>;

export interface LiveSessionEntry extends Pool.IdleSessionEntryState {
  readonly execution?: ExecutionRunIdentity;
  /** Exact mounts passed to the adapter; Run identity alone cannot prove they are still usable. */
  readonly executionSkills: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  readonly attachedThreadIds: ReadonlySet<ThreadId>;
  readonly loadedProviderThreadKeyByThread: ReadonlyMap<ThreadId, string>;
  /** null marks an unknown catalog; undefined means MCP refresh is not configured. */
  readonly openedWithLinkedEnvironments: boolean | null | undefined;
  readonly linkedEnvironmentsByThread: ReadonlyMap<ThreadId, boolean | null>;
  /** Scope revocation to recorded credential ids so superseded sessions cannot revoke replacements opened before detach. */
  readonly mcpCredentialIdByThread: ReadonlyMap<ThreadId, string>;
  readonly supportsMultipleProviderThreads: boolean;
  readonly runtime: ProviderAdapterV2SessionRuntime;
  readonly exposedRuntime: ProviderAdapterV2SessionRuntime;
  readonly eventSubscribers: Ref.Ref<ReadonlyMap<number, ProviderSessionEventQueue>>;
  readonly requestEventPermit: Semaphore.Semaphore;
  readonly scope: Scope.Closeable;
  readonly idleGeneration: number;
  readonly busyTurns: ReadonlySet<string>;
  readonly idleFiber: Fiber.Fiber<void, never> | null;
  readonly pinnedSinceMs: number | null;
  /** Keyed by native thread: a fresh session leaves the replaced one to unload on its own timer. */
  readonly idleThreadUnloads: ReadonlyMap<ProviderThreadId, IdleThreadUnload>;
}

export interface IdleThreadUnload {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly generation: number;
  readonly fiber: Fiber.Fiber<void, never> | null;
}

function providerThreadRuntimeKey(
  providerThread: Parameters<ProviderAdapterV2SessionRuntime["resumeThread"]>[0]["providerThread"],
): string {
  const nativeThreadRef = providerThread.nativeThreadRef;
  return nativeThreadRef === null
    ? String(providerThread.id)
    : `${nativeThreadRef.driver}:${nativeThreadRef.nativeId}`;
}

export function isLoadKeyFor(
  loadKey: string | undefined,
  providerThread: Parameters<typeof providerThreadRuntimeKey>[0],
): boolean {
  return (
    loadKey === undefined ||
    (JSON.parse(loadKey) as { providerThread: string }).providerThread ===
      providerThreadRuntimeKey(providerThread)
  );
}

export function providerThreadLoadKey(input: {
  readonly runtime: ProviderAdapterV2SessionRuntime;
  readonly providerThread: Parameters<
    ProviderAdapterV2SessionRuntime["resumeThread"]
  >[0]["providerThread"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderRuntimePolicy;
}): string {
  const modelSelection =
    input.modelSelection === undefined
      ? undefined
      : (input.runtime.normalizeThreadLoadModelSelection?.(input.modelSelection) ??
        input.modelSelection);
  return JSON.stringify({
    providerThread: providerThreadRuntimeKey(input.providerThread),
    modelSelection: modelSelection ?? null,
    runtimePolicy: input.runtimePolicy ?? null,
  });
}
