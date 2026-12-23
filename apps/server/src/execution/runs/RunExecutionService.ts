import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import type { ExecutionProviderFailure } from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import type * as PreviewAgentActivity from "../../workspace/preview/session/PreviewAgentActivity.ts";
import type * as ServerSettings from "../../host/settings/serverSettings.ts";
import type * as GitTurnCheckpointService from "../../workspace/source-control/git/GitTurnCheckpointService.ts";
import type * as EventSink from "../commit/EventSink.ts";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type * as ProviderEventIngestor from "../commit/ProviderEventIngestor.ts";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import * as WorkspaceRuntimePolicy from "../../workspace/project/store/WorkspaceRuntimePolicy.ts";
import type * as ThreadCommandExecutor from "../kernel/ThreadCommandExecutor.ts";
import type * as TurnItemPositionStore from "../kernel/TurnItemPositionStore.ts";
import {
  type RunExecutionServiceV2Shape,
  type RunExecutionServiceV2StartRootRunInput,
  rootProviderTurnInput,
  RunExecutionStartError,
} from "./run/runExecutionTypes.ts";
import { captureRunExecutionDependencies } from "./run/runExecutionDependencies.ts";
import { makeRunTerminalEvents } from "./run/runTerminalEvents.ts";
import type { ProviderSettledEvent } from "./run/runSettlement.ts";
import { initializeRunStream } from "./run/runStreamLifecycle.ts";
import { makeRunStreamRouting } from "./run/runStreamRouting.ts";
import { startRunEventStream } from "./run/runEventStreamIngestor.ts";
export {
  RunExecutionStartError,
  RunExecutionIngestError,
  RunExecutionServiceV2Error,
  type RunExecutionServiceV2Shape,
  type RunExecutionServiceV2StartRootRunInput,
} from "./run/runExecutionTypes.ts";

export {
  type ProviderEventRoutingState,
  type ProviderEventRouteIdentity,
  type InheritedBackgroundTurnItemRoute,
  selectInheritedBackgroundTurnItems,
  makeProviderEventRoutingState,
  routeProviderEvent,
} from "./providerEventRouting.ts";

export class RunExecutionServiceV2 extends Context.Service<
  RunExecutionServiceV2,
  RunExecutionServiceV2Shape
>()("@exodus/server/execution/runs/RunExecutionService/RunExecutionServiceV2") {}

export const layer: Layer.Layer<
  RunExecutionServiceV2,
  never,
  | ProviderMcpCredentialPort.ProviderMcpCredentialPort
  | GitTurnCheckpointService.GitTurnCheckpointService
  | EventSink.EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ServerSettings.ServerSettingsService
  | PreviewAgentActivity.PreviewAgentActivity
  | TurnItemPositionStore.TimelinePositions
  | ThreadCommandExecutor.ThreadCommandExecutor
> = Layer.effect(
  RunExecutionServiceV2,
  Effect.gen(function* () {
    const dependencies = yield* captureRunExecutionDependencies();
    const { idAllocator, serverSettings, finalizationObserver, mcpCredentials, scopeServices } =
      dependencies;
    const terminal = makeRunTerminalEvents(dependencies);
    const { writeFinalRunEvents, captureRunBaseline } = terminal;

    return RunExecutionServiceV2.of({
      forkBaseline: (input) =>
        captureRunBaseline(input).pipe(
          Effect.forkChild({ startImmediately: true }),
          Effect.map(Fiber.join),
        ),
      startRootRun: Effect.fn("RunExecutionService.startRootRun")(function* (input, submitTurn) {
        // Startup failure and stream shutdown can report the same attempt.
        const refreshAfterTurn = yield* createRefreshAfterTurn(
          input,
          finalizationObserver,
          scopeServices,
        );
        const { failedProviderTurnId, makeFailedTerminalEvent } = hostFailure(input, idAllocator);
        const responseStreamingMode = yield* prepareRootRun({
          input,
          serverSettings,
          captureRunBaseline,
          writeFinalRunEvents,
          makeFailedTerminalEvent,
          refreshAfterTurn,
        });
        if (responseStreamingMode === null) {
          return;
        }
        const stream = yield* initializeRunStream({
          ...dependencies,
          ...terminal,
          input,
          refreshAfterTurn,
          responseStreamingMode,
        });
        const routing = yield* makeRunStreamRouting({ ...dependencies, ...stream, input });
        const { providerEventFiber } = yield* startRunEventStream({
          ...dependencies,
          ...terminal,
          ...stream,
          ...routing,
          input,
          refreshAfterTurn,
          failedProviderTurnId,
          makeFailedTerminalEvent,
        });
        yield* startProviderTurnWithLiveness({
          input,
          submitTurn,
          mcpCredentials,
          providerEventFiber,
          latestTurnItemOrdinal: stream.latestTurnItemOrdinal,
          latestProviderThread: stream.latestProviderThread,
          writeFinalRunEvents,
          makeFailedTerminalEvent,
          refreshAfterTurn,
        });
      }),
    } satisfies RunExecutionServiceV2Shape);
  }),
);

type RunDependencies = Effect.Success<ReturnType<typeof captureRunExecutionDependencies>>;
type RunTerminalHelpers = ReturnType<typeof makeRunTerminalEvents>;
type FailedTerminalEventFactory = (
  failure: ExecutionProviderFailure,
  failureItemOrdinal: number,
) => ProviderSettledEvent;

// Runs inside RunExecutionService.startRootRun's span.
const createRefreshAfterTurn = Effect.fnUntraced(function* (
  input: RunExecutionServiceV2StartRootRunInput,
  finalizationObserver: RunDependencies["finalizationObserver"],
  scopeServices: RunDependencies["scopeServices"],
) {
  return yield* Effect.cached(
    WorkspaceRuntimePolicy.whenProjectScoped(
      { threadId: input.run.threadId, projectId: input.appThread.projectId },
      () =>
        input.appThread.projectId === null
          ? Effect.void
          : finalizationObserver.refreshAfterTurn(input.appThread.projectId),
      scopeServices,
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to refresh pull requests after run termination", {
          threadId: input.run.threadId,
          runId: input.run.id,
          cause,
        }),
      ),
    ),
  );
});

// Runs inside RunExecutionService.startRootRun's span.
const prepareRootRun = Effect.fnUntraced(function* ({
  input,
  serverSettings,
  captureRunBaseline,
  writeFinalRunEvents,
  makeFailedTerminalEvent,
  refreshAfterTurn,
}: {
  readonly input: RunExecutionServiceV2StartRootRunInput;
  readonly serverSettings: RunDependencies["serverSettings"];
  readonly captureRunBaseline: RunTerminalHelpers["captureRunBaseline"];
  readonly writeFinalRunEvents: RunTerminalHelpers["writeFinalRunEvents"];
  readonly makeFailedTerminalEvent: FailedTerminalEventFactory;
  readonly refreshAfterTurn: Effect.Effect<void>;
}) {
  return yield* Effect.gen(function* () {
    const responseStreamingMode = yield* serverSettings.getSettings.pipe(
      Effect.map(
        (settings) =>
          resolveProjectSettings(settings, input.appThread.projectId).settings
            .responseStreamingMode,
      ),
    );
    yield* input.baseline ?? captureRunBaseline(input);
    if (input.shouldStartProviderTurn !== undefined && !(yield* input.shouldStartProviderTurn())) {
      return null;
    }
    return responseStreamingMode;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        if (Cause.hasInterruptsOnly(cause)) {
          return yield* Effect.failCause(cause);
        }
        yield* Effect.logError("orchestration V2 run preparation failed", {
          runId: input.run.id,
          cause,
        });
        yield* writeFinalRunEvents({
          run: input.run,
          rootNode: input.rootNode,
          checkpointScope: input.checkpointScope,
          providerThread: input.providerThread,
          attempt: input.attempt,
          terminal: makeFailedTerminalEvent(
            makeProviderFailure({
              cause: Cause.squash(cause),
              message: "Run preparation failed.",
              class: "unknown",
            }),
            input.providerTurnOrdinal * 100 + 1,
          ),
          failureItemPersisted: false,
          refreshAfterTurn,
        });
        return null;
      }),
    ),
    Effect.mapError(
      (cause) =>
        new RunExecutionStartError({
          commandId: input.commandId,
          runId: input.run.id,
          cause,
        }),
    ),
  );
});

// Runs inside RunExecutionService.startRootRun's span.
const startProviderTurnWithLiveness = Effect.fnUntraced(function* ({
  input,
  submitTurn,
  mcpCredentials,
  providerEventFiber,
  latestTurnItemOrdinal,
  latestProviderThread,
  writeFinalRunEvents,
  makeFailedTerminalEvent,
  refreshAfterTurn,
}: {
  readonly input: RunExecutionServiceV2StartRootRunInput;
  readonly submitTurn: Parameters<RunExecutionServiceV2Shape["startRootRun"]>[1];
  readonly mcpCredentials: RunDependencies["mcpCredentials"];
  readonly providerEventFiber: Effect.Success<
    ReturnType<typeof startRunEventStream>
  >["providerEventFiber"];
  readonly latestTurnItemOrdinal: Ref.Ref<number>;
  readonly latestProviderThread: Ref.Ref<RunExecutionServiceV2StartRootRunInput["providerThread"]>;
  readonly writeFinalRunEvents: RunTerminalHelpers["writeFinalRunEvents"];
  readonly makeFailedTerminalEvent: FailedTerminalEventFactory;
  readonly refreshAfterTurn: Effect.Effect<void>;
}) {
  // A provider turn is a sign that the session is still alive. Keep
  // its already-issued MCP credential valid even when the agent goes
  // a long time between browser-tool calls.
  const touchMcpCredential = mcpCredentials.touch(input.run.threadId).pipe(
    Effect.ignoreCause({
      log: true,
      message: "Failed to refresh MCP credential liveness.",
    }),
  );
  yield* touchMcpCredential;
  // Check before starting the turn: ingestion can settle the run while
  // it awaits. A failed ownership read fails the start below.
  const shouldStart =
    input.shouldStartProviderTurn === undefined
      ? Exit.succeed(true)
      : yield* Effect.exit(input.shouldStartProviderTurn());
  if (Exit.isSuccess(shouldStart) && !shouldStart.value) {
    yield* Fiber.interrupt(providerEventFiber);
    return;
  }
  yield* Effect.andThen(
    shouldStart,
    Effect.suspend(() => submitTurn(rootProviderTurnInput(input))),
  ).pipe(
    // Wait for acceptance so abandoned startup cannot leave a refresher
    // on the already-detached ingestion fiber.
    Effect.tap(() =>
      Fiber.await(providerEventFiber).pipe(
        Effect.raceFirst(touchMcpCredential.pipe(Effect.delay("1 hour"), Effect.forever)),
        Effect.forkDetach,
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.logError("orchestration V2 provider turn start failed", {
        runId: input.run.id,
        cause,
      }).pipe(
        Effect.andThen(Fiber.interrupt(providerEventFiber)),
        Effect.andThen(Ref.get(latestProviderThread)),
        Effect.flatMap((providerThread) =>
          Ref.get(latestTurnItemOrdinal).pipe(
            Effect.flatMap((latestItemOrdinal) =>
              writeFinalRunEvents({
                run: input.run,
                rootNode: input.rootNode,
                checkpointScope: input.checkpointScope,
                providerThread,
                attempt: input.attempt,
                terminal: makeFailedTerminalEvent(
                  makeProviderFailure({
                    cause: Cause.squash(cause),
                    class: Exit.isFailure(shouldStart) ? "unknown" : "provider_error",
                  }),
                  latestItemOrdinal + 1,
                ),
                failureItemPersisted: false,
                refreshAfterTurn,
              }),
            ),
          ),
        ),
        Effect.mapError(
          (writeCause) =>
            new RunExecutionStartError({
              commandId: input.commandId,
              runId: input.run.id,
              cause: { start: cause, write: writeCause },
            }),
        ),
      ),
    ),
  );
});

function hostFailure(
  input: RunExecutionServiceV2StartRootRunInput,
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
) {
  const failedProviderTurnId =
    input.attempt.providerTurnId ??
    idAllocator.derive.providerTurn({
      driver: input.providerThread.driver,
      nativeTurnId: `failed:${input.attempt.id}`,
    });
  const makeFailedTerminalEvent = (
    failure: ExecutionProviderFailure,
    failureItemOrdinal: number,
  ): ProviderSettledEvent => ({
    type: "turn.settled",
    origin: "host",
    driver: input.providerThread.driver,
    providerThreadId: input.providerThread.id,
    providerTurnId: failedProviderTurnId,
    runOrdinal: input.run.ordinal,
    failureItemOrdinal,
    outcome: "failed",
    failure,
    threadDisposition: "reusable",
  });
  return { failedProviderTurnId, makeFailedTerminalEvent };
}
