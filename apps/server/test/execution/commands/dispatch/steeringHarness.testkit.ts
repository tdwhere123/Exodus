import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  type ProviderTurnId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ModelSelection } from "@exodus/contracts/execution";
import { checkpointWorkspace } from "@exodus/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { InternalCommandWrites } from "../../../../src/execution/kernel/writeAuthority.ts";
import { nativeTurn, type NativeTurn } from "../../../testkit/provider/nativeTurn.ts";
import { liveCommittedEvents } from "../../../testkit/execution/liveDomainEventFixture.ts";
import { PiProviderCapabilitiesV2 } from "../../../testkit/execution/testProviderCapabilities.ts";
import * as EffectWorker from "../../../../src/execution/effects/EffectWorker.ts";
import * as ThreadCommandExecutor from "../../../../src/execution/kernel/ThreadCommandExecutor.ts";
import * as TestProviderAdapterRegistry from "../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import * as ProviderReplayHarness from "../../../testkit/provider/ProviderReplayHarness.ts";
import type { RuntimeSessionEvent } from "../../../../src/execution/policy/runtime/providerRuntimeEvents.ts";
import type { AgentRuntimeSteerClear } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type {
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2TurnInput,
} from "../../../../src/execution/policy/runtime/providerRuntimeTypes.ts";
import type { ProviderRuntimeEntry } from "../../../../src/execution/sessions/ProviderAdapterRegistry.ts";

const driver = ProviderDriverKind.make("pi");
const instanceId = ProviderInstanceId.make("pi");
export const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};
function recordSteering(
  interruptTurn: Effect.Effect<void | AgentRuntimeSteerClear>,
  onSteer?: ProviderAdapterV2SessionRuntime["steerTurn"],
) {
  const started: NativeTurn[] = [];
  const steered: string[] = [];
  const steeredSelections: Array<ModelSelection | undefined> = [];
  const interrupted: ProviderTurnId[] = [];

  function operations(
    eventQueue: Queue.Queue<RuntimeSessionEvent>,
  ): Pick<ProviderAdapterV2SessionRuntime, "startTurn" | "steerTurn" | "interruptTurn"> {
    const startTurn = (turn: ProviderAdapterV2TurnInput) =>
      Effect.gen(function* () {
        const active = nativeTurn(turn, yield* DateTime.now);
        started.push(active);
        yield* Queue.offer(eventQueue, active.admitted);
      });

    return {
      startTurn,
      steerTurn: (turn) =>
        Effect.sync(() => {
          steered.push(turn.message.text);
          steeredSelections.push(turn.modelSelection);
        }).pipe(
          Effect.andThen(
            onSteer?.(turn) ??
              Queue.offer(eventQueue, {
                type: "steer.updated",
                driver,
                threadId: turn.threadId,
                providerTurnId: turn.providerTurnId,
                messageId: turn.message.messageId,
                status: "consumed",
              }).pipe(Effect.as({ status: "queued" as const })),
          ),
        ),
      interruptTurn: ({ providerTurnId }) =>
        Effect.sync(() => {
          interrupted.push(providerTurnId);
        }).pipe(
          Effect.andThen(interruptTurn),
          Effect.tap(
            Effect.forEach(
              started.filter((turn) => turn.admitted.providerTurnId === providerTurnId),
              (turn) =>
                Effect.gen(function* () {
                  yield* Queue.offer(eventQueue, turn.settle("interrupted", yield* DateTime.now));
                }),
              { discard: true },
            ),
          ),
        ),
    };
  }
  return { operations, started, steered, steeredSelections, interrupted };
}

const startFirstTurn = Effect.fn("steeringHarness.startFirstTurn")(function* (
  name: string,
  cwd: string,
  threadId: ThreadId,
) {
  const orchestrator = yield* InternalCommandWrites;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  yield* orchestrator({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make(`project:${name}`),
    title: "Steer with changed options",
    modelSelection: runSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: cwd,
    createdBy: "user",
    creationSource: "web",
  });
  const running = yield* liveCommittedEvents.pipe(
    Stream.filter(
      (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
    ),
    Stream.take(1),
    Stream.runDrain,
    Effect.forkScoped,
  );
  yield* orchestrator({
    type: "message.dispatch",
    commandId: CommandId.make("first"),
    threadId,
    messageId: MessageId.make("message:first"),
    text: "first",
    attachments: [],
    modelSelection: runSelection,
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  yield* worker.drain();
  yield* Fiber.join(running);
  // Ingestion checks turn ownership under this lock after committing the running turn.
  yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
  return threadId;
});

export const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (
  fixture:
    | string
    | {
        name: string;
        cwd: string;
        storage: Parameters<typeof ProviderReplayHarness.layerWithRegistry>[2];
      },
  canSteer = true,
  interruptTurn: Effect.Effect<void | AgentRuntimeSteerClear> = Effect.void,
  steeringAcceptsAttachments = true,
  nativeGoals?: boolean,
  onSteer?: ProviderAdapterV2SessionRuntime["steerTurn"],
  extraAdapters: ReadonlyArray<ProviderRuntimeEntry> = [],
) {
  const name = typeof fixture === "string" ? fixture : fixture.name;
  const cwd = typeof fixture === "string" ? yield* checkpointWorkspace(name) : fixture.cwd;
  const threadId = ThreadId.make(`thread:${name}`);
  const events = yield* Queue.unbounded<RuntimeSessionEvent>();
  const threadEvents = new Map([[threadId, events]]);

  const { operations, ...observations } = recordSteering(interruptTurn, onSteer);
  const capabilities = {
    ...PiProviderCapabilitiesV2,
    turns: {
      ...PiProviderCapabilitiesV2.turns,
      supportsActiveSteering: canSteer,
      activeSteeringAcceptsAttachments: steeringAcceptsAttachments,
      ...(nativeGoals === undefined ? {} : { supportsNativeGoals: nativeGoals }),
    },
  };
  const adapter: ProviderRuntimeEntry = {
    instanceId,
    driver,
    continuationKey: `test:instance:${instanceId}`,
    enabled: true,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        let sessionEvents = threadEvents.get(input.threadId);
        if (sessionEvents === undefined) {
          sessionEvents = yield* Queue.unbounded<RuntimeSessionEvent>();
          threadEvents.set(input.threadId, sessionEvents);
        }
        const eventQueue = sessionEvents;
        const now = yield* DateTime.now;

        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(eventQueue),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),

          ...operations(eventQueue),
          respondToRuntimeRequest: () => Effect.void,
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    TestProviderAdapterRegistry.layerFromAdapters([adapter, ...extraAdapters]),
    typeof fixture === "string" ? { runEffectWorker: false } : fixture.storage,
  );

  return {
    cwd,
    events,
    threadEvents,
    ...observations,
    layer,
    startFirstTurn: startFirstTurn(name, cwd, threadId),
  };
});
