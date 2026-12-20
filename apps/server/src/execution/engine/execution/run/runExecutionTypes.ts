import type {
  ModelSelection,
  OrchestrationV2AppThread,
  OrchestrationV2CheckpointScope,
  OrchestrationV2ContextHandoff,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
} from "@exodus/contracts/execution";
import {
  CommandId,
  type NodeId,
  type ProviderSessionId,
  type ProviderThreadId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  ProviderAdapterEventStreamError,
  type ProviderAdapterV2Error,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import type {
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2TurnInput,
  ProviderAdapterV2TurnMessage,
} from "../../policy/runtime/providerRuntimeTypes.ts";
import type { ProviderRuntimePolicy } from "../../../provider/providerRuntimePolicy.ts";
import type { ProjectionStoreV2Error } from "../../projection/ProjectionStore.ts";
import type { InheritedBackgroundTurnItemRoute } from "../providerEventRouting.ts";
import type { UnsettledWork } from "../childRunLifecycle.ts";

export class RunExecutionStartError extends Schema.TaggedError<RunExecutionStartError>()(
  "RunExecutionStartError",
  {
    commandId: CommandId,
    runId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to start orchestration V2 run execution ${this.runId}.`;
  }
}

export const isProviderEventStreamError = Schema.is(ProviderAdapterEventStreamError);

export class RunExecutionIngestError extends Schema.TaggedError<RunExecutionIngestError>()(
  "RunExecutionIngestError",
  {
    runId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed while ingesting orchestration V2 run execution ${this.runId}.`;
  }
}
export const isRunExecutionIngestError = Schema.is(RunExecutionIngestError);

export const RunExecutionServiceV2Error = Schema.Union([
  RunExecutionStartError,
  RunExecutionIngestError,
]);
export type RunExecutionServiceV2Error = typeof RunExecutionServiceV2Error.Type;

export interface RunExecutionServiceV2StartRootRunInput {
  readonly commandId: CommandId;
  readonly appThread: OrchestrationV2AppThread;
  readonly providerSessionId: ProviderSessionId;
  readonly session: Pick<
    ProviderAdapterV2SessionRuntime,
    "driver" | "events" | "subscribeEvents" | "interruptTurn" | "hasPendingBackgroundWorkForThread"
  >;
  readonly run: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly checkpointScope: OrchestrationV2CheckpointScope;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly attempt: OrchestrationV2RunAttempt;
  /** Waits for a baseline started with `forkBaseline`; without it the run captures one itself. */
  readonly baseline?: Effect.Effect<void>;
  readonly providerTurnOrdinal: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly resume?: boolean;
  readonly loadInheritedBackgroundTurnItems?: () => Effect.Effect<
    ReadonlyArray<InheritedBackgroundTurnItemRoute>,
    ProjectionStoreV2Error
  >;
  readonly relatedThreadIds?: ReadonlyArray<ThreadId>;
  readonly relatedProviderThreadIds?: ReadonlyArray<ProviderThreadId>;
  readonly shouldStartProviderTurn?: () => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly shouldFinalizeRun?: () => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly hasUnpairedRunInterruptRequest?: () => Effect.Effect<boolean, never>;
  readonly loadRunInterruptReason?: () => Effect.Effect<string | undefined, never>;
  readonly hasWorkspaceMoved?: () => Effect.Effect<boolean, never>;
  /** Restores inline context handoffs if the provider drops this turn's prompt before persisting it. */
  readonly loadDroppedInlineHandoffs?: () => Effect.Effect<
    ReadonlyArray<OrchestrationV2ContextHandoff>,
    never
  >;
  /**
   * Stored rows of a thread's unsettled work. Work a dead runtime left is ended from these, since
   * Stop may have settled it after the snapshots this run holds.
   */
  readonly loadUnsettledWork?: (
    threadId: ThreadId,
    nodeIds: ReadonlyArray<NodeId>,
  ) => Effect.Effect<UnsettledWork, ProjectionStoreV2Error>;
  readonly message: ProviderAdapterV2TurnMessage;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderRuntimePolicy;
}

export type RunBaselineInput = Pick<
  RunExecutionServiceV2StartRootRunInput,
  "appThread" | "run" | "checkpointScope"
>;

export type SubmitProviderTurn = (
  turn: ProviderAdapterV2TurnInput,
) => Effect.Effect<void, ProviderAdapterV2Error>;

export const rootProviderTurnInput = (
  input: RunExecutionServiceV2StartRootRunInput,
): ProviderAdapterV2TurnInput => ({
  appThread: input.appThread,
  threadId: input.run.threadId,
  runId: input.run.id,
  runOrdinal: input.run.ordinal,
  providerTurnOrdinal: input.providerTurnOrdinal,
  ...(input.nativeThreadHasTurns === undefined
    ? {}
    : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
  ...(input.run.restartContinuationOfRunId === undefined
    ? {}
    : { restartContinuationOfRunId: input.run.restartContinuationOfRunId }),
  ...(input.resume === true ? { resume: true as const } : {}),
  attemptId: input.attempt.id,
  rootNodeId: input.rootNode.id,
  providerThread: input.providerThread,
  message: input.message,
  modelSelection: input.modelSelection,
  runtimePolicy: input.runtimePolicy,
});

export interface RunExecutionServiceV2Shape {
  readonly startRootRun: (
    input: RunExecutionServiceV2StartRootRunInput,
    submitTurn: SubmitProviderTurn,
  ) => Effect.Effect<void, RunExecutionServiceV2Error>;
  /**
   * Starts the run's baseline capture on a child fiber so it overlaps provider session startup.
   * Pass the returned effect to `startRootRun`, which awaits it before prompting the provider.
   */
  readonly forkBaseline: (input: RunBaselineInput) => Effect.Effect<Effect.Effect<void>>;
}
