import type { EnvironmentThreadState } from "@exodus/client-runtime/execution";
import type { OrchestrationV2QueuePause } from "@exodus/contracts/execution";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type {
  BindingId,
  ConversationId,
  EnvironmentId,
  ExecutionBindingProjection,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ConversationQueueState } from "../../queue/queueTypes";

export interface VoiceRunScope {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly bindingId: BindingId;
  readonly generation: number;
  readonly threadId: ThreadId;
}

export interface VoiceRunStop {
  readonly scope: VoiceRunScope;
  readonly runId: RunId;
}

type BindingIdentity = Pick<
  ExecutionBindingProjection,
  "conversationId" | "bindingId" | "generation" | "threadId" | "status"
>;

export function makeVoiceRunScope(
  environmentId: EnvironmentId | null,
  conversationId: ConversationId | null,
  binding: BindingIdentity | undefined,
  threadId: ThreadId | null,
): VoiceRunScope | null {
  return environmentId === null ||
    conversationId === null ||
    binding?.status !== "valid" ||
    binding.conversationId !== conversationId ||
    threadId !== binding.threadId
    ? null
    : {
        environmentId,
        conversationId,
        bindingId: binding.bindingId,
        generation: binding.generation,
        threadId,
      };
}

export function voiceRunScopeKey(scope: VoiceRunScope | null) {
  return scope === null
    ? null
    : JSON.stringify([
        scope.environmentId,
        scope.conversationId,
        scope.bindingId,
        scope.generation,
        scope.threadId,
      ]);
}

export function runStopMatchesPlayback(active: VoiceRunStop, stop: VoiceRunStop): boolean {
  return (
    active.runId === stop.runId && voiceRunScopeKey(active.scope) === voiceRunScopeKey(stop.scope)
  );
}

export function readLiveVoiceRunPause(
  scope: VoiceRunScope | null,
  state: EnvironmentThreadState,
): OrchestrationV2QueuePause | null {
  return scope !== null &&
    state.status === "live" &&
    state.error._tag === "None" &&
    state.data._tag === "Some" &&
    state.data.value.thread.id === scope.threadId
    ? (state.data.value.thread.queuePause ?? { version: 1, hold: null })
    : null;
}

export function readExplicitVoiceRunStop(
  action: CommandEnvelope,
  scope: VoiceRunScope | null,
  state: ConversationQueueState,
): VoiceRunStop | null {
  // Out-of-date UI actions and transport/cache-only projections must not cancel any media.
  if (scope === null || scope.threadId !== state.threadId || state.loadState?.status !== "ready")
    return null;
  const active = state.activeRun;
  if (active === null) return null;
  const target = state.scope;
  switch (action.command) {
    case "main.stopRun":
      if (target.kind !== "main" || target.botId !== action.payload.botId) return null;
      break;
    case "fork.stopRun":
      if (target.kind !== "fork" || target.forkConversationId !== action.payload.forkConversationId)
        return null;
      break;
    case "room.stopMemberRun":
      if (
        target.kind !== "room_member" ||
        target.botId !== action.payload.botId ||
        target.roomId !== action.payload.roomId
      )
        return null;
      break;
    default:
      return null;
  }
  return active.runId === action.payload.runId &&
    active.attemptVersion === action.payload.expectedVersion
    ? { scope, runId: active.runId }
    : null;
}

/** Observe live hold edges, never a cached/initial paused state or a stale replicated event. */
export function createVoiceRunStopObserver() {
  let owner: string | null = null;
  let version: number | null = null;
  let locallyStoppedRun: RunId | null = null;
  const selectScope = (scope: VoiceRunScope | null) => {
    const key = voiceRunScopeKey(scope);
    if (key === owner) return;
    owner = key;
    version = null;
    locallyStoppedRun = null;
  };
  return {
    noteLocalStop(stop: VoiceRunStop) {
      selectScope(stop.scope);
      locallyStoppedRun = stop.runId;
    },
    observe(
      scope: VoiceRunScope | null,
      pause: OrchestrationV2QueuePause | null,
    ): VoiceRunStop | null {
      selectScope(scope);
      if (scope === null || pause === null) return null;
      if (version === null) {
        version = pause.version;
        return null;
      }
      if (pause.version <= version) return null;
      version = pause.version;
      const localEcho = pause.hold?.runId === locallyStoppedRun;
      locallyStoppedRun = null;
      return pause.hold !== null && !localEcho ? { scope, runId: pause.hold.runId } : null;
    },
  };
}
