import type { OrchestrationV2ServerCommand } from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type { OrchestratorV2Error } from "./commandErrors.ts";
import {
  type CancelUnsettledEffectsSpec,
  type CommandDispatchContext,
  type CommandDispatchPlan,
  type PlannedWriteCommand,
  createCommandDispatchContext,
  finalizeCommandDispatchPlan,
  threadCreateInitialMessage,
  validatePlannedWriteCommand,
} from "./commandPlan.ts";
import { metadataUpdateContinuation } from "./commandScope.ts";

export type RemoteTaskMutationCommand = Extract<
  OrchestrationV2ServerCommand,
  {
    type:
      | "delegated_task.remote.request"
      | "delegated_task.remote.complete"
      | "delegated_task.remote.stop";
  }
>;
export type AccessRequestRecordCommand = Extract<
  OrchestrationV2ServerCommand,
  { type: "secret_request.record" | "link_request.record" }
>;
type DedicatedRecord = RemoteTaskMutationCommand | AccessRequestRecordCommand;
type Commands = { [C in PlannedWriteCommand | DedicatedRecord as C["type"]]: C };
type Handler<K extends keyof Commands, A = void> = (
  command: Commands[K],
  events: CommandDispatchContext["events"],
  effects: CommandDispatchContext["effects"],
) => Effect.Effect<A, OrchestratorV2Error>;

type CompletionResolution =
  | "delegated_task.completion-delivery.acknowledge"
  | "delegated_task.completion-delivery.dispose";
type Mutation = Exclude<
  keyof Commands,
  | "delegated_task.request"
  | "thread.create"
  | "thread.metadata.update"
  | "message.dispatch"
  | "run.interrupt"
  | "thread.stop"
  | "runtime-request.respond"
  | "notification.delivery.accept"
  | "delegated_task.wake-policy"
  | CompletionResolution
>;
type MessageSource = Commands["message.dispatch" | "thread.metadata.update"];
type Cancellation = CancelUnsettledEffectsSpec | undefined;

interface WriteHandlers {
  readonly planDelegatedTaskRequest: (
    command: Commands["delegated_task.request"],
  ) => Effect.Effect<CommandDispatchPlan, OrchestratorV2Error>;
  readonly checkRecipient: (command: MessageSource) => Effect.Effect<void, OrchestratorV2Error>;
  readonly recordFollowup: (
    message: Commands["message.dispatch"],
    events: CommandDispatchContext["events"],
    command: MessageSource,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly dispatchThreadCreate: Handler<"thread.create">;
  readonly dispatchMessage: Handler<"message.dispatch", Cancellation>;
  readonly dispatchThreadMutation: Handler<"thread.metadata.update">;
  readonly dispatchUserRunInterrupt: Handler<"run.interrupt", Cancellation>;
  readonly dispatchThreadStop: Handler<"thread.stop", Cancellation>;
  readonly dispatchRuntimeRequestRespond: Handler<"runtime-request.respond", true | void>;
  readonly dispatchNotificationAccepted: Handler<"notification.delivery.accept", RunId | undefined>;
  readonly dispatchDelegatedTaskWakePolicy: Handler<
    "delegated_task.wake-policy",
    RunId | undefined
  >;
  readonly resolveCompletion: Handler<CompletionResolution, RunId | undefined>;
  readonly mutations: { readonly [K in Mutation]: Handler<K> };
}

export function makeWritePlanner(handlers: WriteHandlers) {
  function mutate<K extends Mutation>(
    command: Commands[K] & { readonly type: K },
    context: CommandDispatchContext,
  ) {
    return handlers.mutations[command.type](command, context.events, context.effects);
  }

  // The enclosing receipt owns the span and commits all pending events and effects together.
  const prepare = Effect.fnUntraced(function* (
    command: PlannedWriteCommand | DedicatedRecord,
    opening: Commands["thread.create"] | null,
  ): Effect.fn.Return<CommandDispatchPlan, OrchestratorV2Error> {
    if (command.type === "delegated_task.request")
      return yield* handlers.planDelegatedTaskRequest(command);
    const context = yield* createCommandDispatchContext();
    const { events, effects } = context;
    let cancelUnsettledEffects: Cancellation;
    let updateDelegatedCompletionOnlyRunId: RunId | undefined;
    switch (command.type) {
      case "message.dispatch":
        // Failed admission must not leave an idle binding or a followup on the parent.
        if (opening === null) yield* handlers.checkRecipient(command);
        else yield* handlers.dispatchThreadCreate(opening, events, effects);
        cancelUnsettledEffects = yield* handlers.dispatchMessage(command, events, effects);
        if (opening === null) yield* handlers.recordFollowup(command, events, command);
        break;
      case "thread.create": {
        yield* handlers.dispatchThreadCreate(command, events, effects);
        const message = threadCreateInitialMessage(command);
        if (message !== undefined) {
          cancelUnsettledEffects = yield* handlers.dispatchMessage(message, events, effects);
        }
        break;
      }
      case "thread.metadata.update": {
        const message = metadataUpdateContinuation(command);
        if (message !== undefined) yield* handlers.checkRecipient(command);
        yield* handlers.dispatchThreadMutation(command, events, effects);
        if (message !== undefined) {
          cancelUnsettledEffects = yield* handlers.dispatchMessage(message, events, effects);
          yield* handlers.recordFollowup(message, events, command);
        }
        break;
      }
      case "run.interrupt":
        cancelUnsettledEffects = yield* handlers.dispatchUserRunInterrupt(command, events, effects);
        break;
      case "thread.stop":
        cancelUnsettledEffects = yield* handlers.dispatchThreadStop(command, events, effects);
        break;
      case "runtime-request.respond":
        if (yield* handlers.dispatchRuntimeRequestRespond(command, events, effects)) {
          return { ...(yield* finalizeCommandDispatchPlan(context)), idempotentNoop: true };
        }
        break;
      case "notification.delivery.accept":
        updateDelegatedCompletionOnlyRunId = yield* handlers.dispatchNotificationAccepted(
          command,
          events,
          effects,
        );
        break;
      case "delegated_task.wake-policy":
        updateDelegatedCompletionOnlyRunId = yield* handlers.dispatchDelegatedTaskWakePolicy(
          command,
          events,
          effects,
        );
        break;
      case "delegated_task.completion-delivery.acknowledge":
      case "delegated_task.completion-delivery.dispose":
        updateDelegatedCompletionOnlyRunId = yield* handlers.resolveCompletion(
          command,
          events,
          effects,
        );
        break;
      default:
        yield* mutate(command, context);
    }
    return yield* finalizeCommandDispatchPlan(context, {
      cancelUnsettledEffects,
      updateDelegatedCompletionOnlyRunId,
    });
  });

  // The general writer cannot record an access decision or act as a remote peer.
  // Only dedicated services enter with those types, after locking their owning thread.
  return {
    plan: (input: OrchestrationV2ServerCommand, opening: Commands["thread.create"] | null) =>
      validatePlannedWriteCommand(input).pipe(
        Effect.flatMap((command) => prepare(command, opening)),
      ),
    planRecord: (command: DedicatedRecord) => prepare(command, null),
  };
}
