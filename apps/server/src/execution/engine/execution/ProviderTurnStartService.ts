import type { OrchestrationV2Run } from "@exodus/contracts/execution";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import {
  withTurnStartReservation,
  withWorkspaceLease,
} from "../../../workspace/files/leases/workspaceLease.ts";
import type * as GitWorkflowService from "../../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import type * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import type * as ProviderAuthService from "../../provider/credentials/ProviderAuthService.ts";
import type * as ServerSettings from "../../../host/settings/serverSettings.ts";
import type * as TaskFolders from "../../../workspace/files/fs/TaskFolders.ts";
import type * as EventSink from "../commit/EventSink.ts";
import type * as ContextHandoffService from "../continuity/ContextHandoffService.ts";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";
import type * as ProviderSessionManager from "../sessions/ProviderSessionManager.ts";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import type * as RunExecutionService from "./RunExecutionService.ts";
import type * as RuntimePolicy from "../projects/RuntimePolicy.ts";
import type * as TurnItemPositionStore from "../journal/TurnItemPositionStore.ts";
import {
  type TurnStartInput,
  type ProviderTurnStartServiceV2Shape,
  ProviderTurnStartError,
  isProviderTurnStartError,
  ProviderTurnStartRunStateMissingError,
  isProviderTurnStartRunStateMissingError,
  START_GAVE_UP_MESSAGE,
  mapTurnStartError,
} from "./turn-start/turnStartTypes.ts";
import { captureTurnStartDependencies } from "./turn-start/turnStartDependencies.ts";
import { freezeTurnStartInput } from "./turn-start/freezeTurnStartInput.ts";
import { makeTurnStartSettlement } from "./turn-start/turnStartSettlement.ts";
import { prepareTurnStartPermit } from "./turn-start/turnStartPermit.ts";
import { prepareTurnStartContext } from "./turn-start/prepareTurnStartContext.ts";
import { commitTurnStart } from "./turn-start/commitTurnStart.ts";
import { submitProviderTurn } from "./turn-start/submitProviderTurn.ts";
export {
  ProviderTurnStartError,
  isProviderTurnStartError,
  ProviderTurnStartRunStateMissingError,
  isProviderTurnStartRunStateMissingError,
  type ProviderTurnStartServiceV2Shape,
} from "./turn-start/turnStartTypes.ts";

export { abandonedProviderTurns } from "./turnStartPreparation.ts";

export class ProviderTurnStartServiceV2 extends Context.Service<
  ProviderTurnStartServiceV2,
  ProviderTurnStartServiceV2Shape
>()(
  "@exodus/server/execution/engine/execution/ProviderTurnStartService/ProviderTurnStartServiceV2",
) {}

export const layer: Layer.Layer<
  ProviderTurnStartServiceV2,
  never,
  | EventSink.EventSinkV2
  | ContextHandoffService.ContextHandoffServiceV2
  | IdAllocator.IdAllocatorV2
  | FileSystem.FileSystem
  | Path.Path
  | ServerConfig.ServerConfig
  | ServerSettings.ServerSettingsService
  | GitWorkflowService.GitWorkflowService
  | ProjectService.ProjectService
  | ProviderAuthService.ProviderAuthService
  | ProjectionStore.ProjectionStoreV2
  | ProviderSessionManager.ProviderSessionManagerV2
  | RunExecutionService.RunExecutionServiceV2
  | RuntimePolicy.RuntimePolicyV2
  | TurnItemPositionStore.TurnItemPositionStoreV2
  | TaskFolders.TaskFolders
> = Layer.effect(
  ProviderTurnStartServiceV2,
  Effect.gen(function* () {
    const dependencies = yield* captureTurnStartDependencies();
    const { fileSystem, path, projects, projectionStore, settleRunBeforeStart } = dependencies;

    const start = Effect.fn("orchestrationV2.providerTurnStart.start")(function* (
      input: TurnStartInput,
      captureStartingRun: (run: OrchestrationV2Run) => void,
    ) {
      const frozen = yield* freezeTurnStartInput({ ...dependencies, input, captureStartingRun });
      if (frozen === undefined) return;
      const settlement = makeTurnStartSettlement({ ...dependencies, ...frozen });
      const permit = yield* prepareTurnStartPermit({
        ...dependencies,
        ...frozen,
        ...settlement,
        input,
      });
      if (permit === undefined) return;
      const context = yield* prepareTurnStartContext({
        ...dependencies,
        ...frozen,
        ...settlement,
        ...permit,
        input,
      });
      if (context === undefined) return;
      const committed = yield* commitTurnStart({
        ...dependencies,
        ...frozen,
        ...settlement,
        ...permit,
        ...context,
      });
      if (committed === undefined) return;
      return yield* submitProviderTurn({
        ...dependencies,
        ...frozen,
        ...permit,
        ...context,
        ...committed,
      });
    });

    return ProviderTurnStartServiceV2.of({
      start: Effect.fn("ProviderTurnStartService.start")(function* (input) {
        let startingRun: OrchestrationV2Run | undefined;
        const captureStartingRun = (run: OrchestrationV2Run) => {
          startingRun = run;
        };
        return yield* Effect.gen(function* () {
          // Storage cleanup removes worktrees under the same lease. Only startup
          // holds it; the provider turn runs after it is released.
          const { thread } = yield* projectionStore.getThreadRecords(input.threadId, []);
          const cwd =
            thread.worktreePath ??
            (yield* projects
              .getById(thread.projectId, { includeDeleted: true })
              .pipe(Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot)));
          const providerTurn = yield* cwd === undefined
            ? start(input, captureStartingRun)
            : withTurnStartReservation(
                fileSystem,
                path,
                path.resolve(cwd),
                thread.worktreePath === null
                  ? start(input, captureStartingRun)
                  : withWorkspaceLease(
                      path.resolve(thread.worktreePath),
                      start(input, captureStartingRun),
                    ),
              );
          if (providerTurn !== undefined) {
            // Run execution owns finalization after the running write. A later
            // failure must not settle a replacement attempt committed by steering.
            yield* providerTurn.pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) =>
                  Effect.logWarning(
                    "Run execution failed after starting",
                    { runId: input.runId },
                    cause,
                  ),
              ),
            );
          }
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.fail(
                new ProviderTurnStartError({
                  runId: input.runId,
                  cause: Cause.squash(cause),
                  ...(startingRun?.activeAttemptId == null || startingRun.rootNodeId == null
                    ? {}
                    : {
                        attemptId: startingRun.activeAttemptId,
                        rootNodeId: startingRun.rootNodeId,
                      }),
                }),
              ),
          ),
        );
      }, mapTurnStartError(isProviderTurnStartError)),
      failStartingRun: Effect.fn("ProviderTurnStartService.failStartingRun")(function* ({
        threadId,
        runId,
        attemptId,
        rootNodeId,
      }) {
        const projection = yield* projectionStore.getTurnStartContext(threadId, runId);
        const run = projection.runs.find((candidate) => candidate.id === runId);
        if (
          run === undefined ||
          run.status !== "starting" ||
          run.activeAttemptId !== attemptId ||
          run.rootNodeId !== rootNodeId
        )
          return;
        const rootNode = projection.nodes.find((candidate) => candidate.id === run.rootNodeId);
        const attempt = projection.attempts.find(
          (candidate) => candidate.id === run.activeAttemptId,
        );
        if (rootNode === undefined || attempt === undefined) {
          return yield* new ProviderTurnStartRunStateMissingError({ runId });
        }
        yield* settleRunBeforeStart({
          run,
          rootNode,
          attempt,
          turnItems: projection.turnItems,
          signal: "provider-turn-start-failure",
          status: "failed",
          now: yield* DateTime.now,
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: run.providerThreadId,
          item: {
            type: "error",
            title: "Turn failed to start",
            failure: makeProviderFailure({ message: START_GAVE_UP_MESSAGE }),
          },
        });
      }, mapTurnStartError(isProviderTurnStartRunStateMissingError)),
    });
  }),
);
