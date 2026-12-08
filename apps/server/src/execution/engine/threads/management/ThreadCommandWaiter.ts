import {
  OrchestrationV2ForceStopThreadError,
  type OrchestrationV2Run,
} from "@exodus/contracts/execution";
import {
  CommandId,
  type NodeId,
  type ThreadId,
  type ProviderSessionId,
} from "@exodus/contracts/protocol/identity";
import { delegatedTaskProgress } from "@exodus/provider-core/server/subagentProjection";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ForceStopSettlement } from "../../commands/router/context.ts";
import type * as Orchestrator from "../../commands/router/Orchestrator.ts";
import type * as ProviderSessionManager from "../../sessions/ProviderSessionManager.ts";
import type * as ThreadCommandExecutor from "../../commit/ThreadCommandExecutor.ts";
import { isWorkerDelegationId } from "../../../binding/workerCausality.ts";
import { cancelledBeforeStart, runOutcome } from "../../policy/messages/RestartBackgroundNote.ts";
import {
  type ThreadManagementTerminalRunStatus,
  ThreadManagementRunNotFoundError,
  ThreadManagementThreadNotInterruptibleError,
  ThreadManagementProjectionLoadError,
  type ThreadManagementError,
  type ThreadManagementServiceShape,
  type ThreadManagementWaitInput,
  type ThreadManagementWaitResult,
} from "./threadManagementTypes.ts";
import {
  isActiveRun,
  isTerminalRunStatus,
  latestRun,
  latestRestartContinuation,
  latestActiveRun,
} from "./threadManagementProjection.ts";
import type { AgentScopeShape } from "@exodus/shared/AgentScope";

export const assembleThreadWait = Effect.fn("ThreadManagementService.assembleThreadWait")(
  function* (
    deps: {
      readonly getProjectThreadRecords: ThreadManagementServiceShape["getProjectThreadRecords"];
      readonly orchestrator: Pick<ThreadManagementServiceShape, "getThreadRecords">;
    },
    input: ThreadManagementWaitInput,
    result: ThreadManagementWaitResult,
  ): Effect.fn.Return<ThreadManagementWaitResult, ThreadManagementError> {
    const loadError = (threadId: ThreadId) => (cause: unknown) =>
      new ThreadManagementProjectionLoadError({
        projectId: input.projectId,
        threadId,
        cause,
      });
    const target = yield* deps.getProjectThreadRecords(
      { projectId: input.projectId, threadId: input.threadId },
      [],
    );
    const taskId: NodeId | undefined =
      result.run?.delegatedTaskId ??
      (target.thread.forkedFrom?.type === "node" ? target.thread.forkedFrom.nodeId : undefined);
    const output =
      result.run?.output === undefined || (taskId !== undefined && isWorkerDelegationId(taskId))
        ? undefined
        : result.run.output.value;
    const status = result.run === null ? "idle" : runOutcome(result.run);
    const parentThreadId = input.parentThreadId;
    const ownedTask =
      result.timedOut &&
      status !== "waiting" &&
      parentThreadId !== undefined &&
      taskId !== undefined &&
      (yield* deps.orchestrator
        .getThreadRecords(parentThreadId, ["subagents"], { subagentIds: [taskId] })
        .pipe(Effect.mapError(loadError(parentThreadId)))).subagents.some(
        (task) =>
          task.id === taskId &&
          task.origin === "app_owned" &&
          task.threadId === parentThreadId &&
          task.childThreadId === input.threadId &&
          task.completionWake !== "never" &&
          task.completionDelivery?.state !== "disposed" &&
          (result.run?.delegatedTaskId !== undefined || task.result === null),
      );
    const wakesCaller =
      ownedTask === true &&
      !(yield* deps.orchestrator
        .getThreadRecords(input.threadId, ["runtimeRequests"])
        .pipe(Effect.mapError(loadError(input.threadId)))).runtimeRequests.some(
        (request) => request.status === "pending" && request.responseCapability.type === "live",
      );
    return {
      ...result,
      ...(wakesCaller ? { wakesCaller: true } : {}),
      ...(output === undefined ? {} : { output }),
    };
  },
);

const withAssembledWait =
  (
    deps: Parameters<typeof assembleThreadWait>[0],
    waitForThread: ThreadManagementServiceShape["waitForThread"],
  ): ThreadManagementServiceShape["waitForThread"] =>
  (input) =>
    waitForThread(input).pipe(Effect.flatMap((result) => assembleThreadWait(deps, input, result)));

export const makeThreadCommandWaiter = ({
  getProjectThreadRecords,
  dispatch,
  orchestrator,
  threadDispatch,
  layerScope,
  agentScope,
  sessions,
}: {
  readonly getProjectThreadRecords: ThreadManagementServiceShape["getProjectThreadRecords"];
  readonly dispatch: ThreadManagementServiceShape["dispatch"];
  readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
  readonly threadDispatch: ThreadCommandExecutor.ThreadCommandExecutor["Service"];
  readonly layerScope: Scope.Scope;
  readonly agentScope: AgentScopeShape;
  readonly sessions: ProviderSessionManager.ProviderSessionManagerV2["Service"];
}) => {
  const waitForThread: ThreadManagementServiceShape["waitForThread"] = Effect.fn(
    "ThreadManagementService.waitForThread",
  )(function* (input) {
    const loadError = (cause: unknown) =>
      new ThreadManagementProjectionLoadError({
        projectId: input.projectId,
        threadId: input.threadId,
        cause,
      });
    // Taken before the first read, so a run update between that read and
    // the subscription below still replays.
    const afterSequence = yield* orchestrator
      .getThreadEventSequence(input.threadId)
      .pipe(Effect.mapError(loadError));
    const target = yield* getProjectThreadRecords(input, ["runs"]);
    const selectedRun =
      input.runId === undefined
        ? latestRun(target)
        : target.runs.find((candidate) => candidate.id === input.runId);
    if (input.runId !== undefined && selectedRun === undefined) {
      return yield* new ThreadManagementRunNotFoundError({
        threadId: input.threadId,
        runId: input.runId,
      });
    }
    if (selectedRun === undefined) {
      return { threadId: input.threadId, run: null, timedOut: false };
    }
    // A restart cuts a run and continues it as a new run. Follow that chain,
    // so a cut run is not the answer while its continuation is pending.
    // Runs per matching event and is already covered by the waitForThread span.
    const outcome = Effect.fnUntraced(function* (runs: ReadonlyArray<OrchestrationV2Run>) {
      const current = runs.find((candidate) => candidate.id === selectedRun.id);
      if (current === undefined) {
        return yield* new ThreadManagementRunNotFoundError({
          threadId: input.threadId,
          runId: selectedRun.id,
        });
      }
      const run = latestRestartContinuation(runs, current);
      const pending =
        isTerminalRunStatus(run.status) &&
        (yield* orchestrator.restartContinuationPending(run).pipe(Effect.mapError(loadError)));
      const owesOutput =
        input.untilOutput === true &&
        run.status === "completed" &&
        run.outputSchema !== undefined &&
        run.output === undefined;
      return { run, pending, settled: isTerminalRunStatus(run.status) && !pending && !owesOutput };
    });
    const untilDelegatedWorkSettled = input.untilDelegatedWorkSettled === true;
    const delegatedWorkResult = Effect.gen(function* () {
      const records = yield* getProjectThreadRecords(
        input,
        ["runs", "messages", "subagents", "providerThreads"],
        { messageRoles: ["user"], monitorNotificationsOnly: true },
      );
      const progress = delegatedTaskProgress(records);
      // A thread rolled back past all its work, with nothing left running, has no answer to wait for.
      if (
        progress.resultRun === undefined &&
        records.runs.every((run) => isTerminalRunStatus(run.status))
      ) {
        return latestRun(records);
      }
      if (progress.state !== "result_available") return undefined;
      const pending = yield* orchestrator
        .delegatedTaskResultPending(input.threadId)
        .pipe(Effect.mapError(loadError));
      return pending ? undefined : progress.resultRun;
    });
    const evaluate = Effect.fn("orchestrationV2.threadManagement.evaluate")(function* (
      runs: ReadonlyArray<OrchestrationV2Run>,
    ) {
      const current = yield* outcome(runs);
      if (!current.settled || !untilDelegatedWorkSettled) {
        return { ...current, resultRun: undefined };
      }
      const resultRun = yield* delegatedWorkResult;
      return { ...current, settled: resultRun !== undefined, resultRun };
    });
    const settledResult = (current: Effect.Success<ReturnType<typeof evaluate>>) => ({
      threadId: input.threadId,
      run: current.run,
      timedOut: !current.settled,
      ...(current.resultRun === undefined ? {} : { resultRun: current.resultRun }),
    });
    const initial = yield* evaluate(target.runs);
    if (initial.settled) return settledResult(initial);
    // A declined continuation records no event, so its effect settling wakes
    // the wait too.
    const wait = Stream.merge(
      Stream.mergeAll(
        (
          [
            "run.updated",
            "thread.deleted",
            ...(input.untilOutput === true ? (["run.output-submitted"] as const) : []),
            // What delegated work reads besides runs: tasks and their
            // deliveries, and a provider thread's background tasks.
            ...(untilDelegatedWorkSettled
              ? (["subagent.updated", "provider-thread.updated"] as const)
              : []),
          ] as const
        ).map((eventType) =>
          orchestrator.streamStoredEventsFrom({
            threadId: input.threadId,
            afterSequence,
            eventType,
          }),
        ),
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapError(loadError),
        Stream.filter(
          (stored) =>
            untilDelegatedWorkSettled ||
            stored.event.type !== "run.updated" ||
            stored.event.payload.id === selectedRun.id ||
            stored.event.payload.restartContinuationOfRunId !== undefined,
        ),
      ),
      initial.pending
        ? Stream.fromEffect(orchestrator.awaitRestartContinuation(initial.run))
        : Stream.empty,
    ).pipe(
      Stream.mapEffect(() =>
        getProjectThreadRecords(input, ["runs"]).pipe(
          Effect.flatMap((current) => evaluate(current.runs)),
        ),
      ),
      Stream.filter((current) => current.settled),
      Stream.runHead,
      Effect.timeoutOption(Duration.millis(Math.max(1, input.timeoutMs))),
    );
    const waited = Option.flatten(yield* wait);
    if (Option.isSome(waited)) return settledResult(waited.value);
    // The run may have reached a terminal status while the timeout was
    // winning the race; the final projection read decides what actually
    // happened, so only a still-active run counts as timed out.
    return settledResult(yield* evaluate((yield* getProjectThreadRecords(input, ["runs"])).runs));
  });

  const settleAfterRun: ThreadManagementServiceShape["settleAfterRun"] = Effect.fn(
    "orchestrationV2.threadManagement.settleAfterRun",
  )(function* (input) {
    const { run } = yield* waitForThread({ ...input, timeoutMs: SETTLE_AFTER_RUN_WAIT_MS });
    if (run?.status !== "completed") return;
    const afterSequence = yield* orchestrator.getThreadEventSequence(input.threadId);
    const trySettle = Effect.gen(function* () {
      const sequence = yield* orchestrator.getThreadEventSequence(input.threadId);
      const records = yield* getProjectThreadRecords(input, ["runs"]);
      const later = records.runs.filter((candidate) => candidate.ordinal > run.ordinal);
      const cancelledMessageIds = later
        .filter((candidate) => candidate.status === "cancelled")
        .map((candidate) => candidate.userMessageId);
      // Send now cancels a queued run and moves its message into the running turn.
      const steeredMessageIds =
        cancelledMessageIds.length === 0
          ? new Set()
          : new Set(
              (yield* getProjectThreadRecords(input, ["messages"], {
                messageIds: cancelledMessageIds,
              })).messages
                .filter((message) => message.runId === run.id)
                .map((message) => message.id),
            );
      const following = later.filter(
        (candidate) =>
          candidate.status !== "cancelled" || !steeredMessageIds.has(candidate.userMessageId),
      );
      if (following.length > 0) {
        const { messages } = yield* getProjectThreadRecords(input, ["messages"], {
          messageRunIds: following.map((candidate) => candidate.id),
          messageRoles: ["user"],
        });
        const automaticMessageIds = new Set(
          messages
            .filter(
              (message) =>
                message.role === "user" &&
                (message.notification !== undefined || message.delegatedCompletion !== undefined),
            )
            .map((message) => message.id),
        );
        if (
          messages.some((message) => !automaticMessageIds.has(message.id)) ||
          following.some((candidate) => !automaticMessageIds.has(candidate.userMessageId))
        ) {
          return true;
        }
        if (
          following.some(
            (candidate) => candidate.status !== "queued" && !isTerminalRunStatus(candidate.status),
          )
        )
          return false;
        // A wake cancelled before it started (its result was already read in-turn) did nothing.
        if (
          following.some(
            (candidate) =>
              candidate.status !== "queued" &&
              candidate.status !== "completed" &&
              !cancelledBeforeStart(candidate),
          )
        )
          return true;
      }
      const latest = latestRun(records);
      if (latest === undefined) return true;
      return yield* dispatch({
        type: "thread.settle",
        commandId: CommandId.make(`server:settle-after-run:${input.runId}:${sequence}`),
        threadId: input.threadId,
        expectedLatestRunId: latest.id,
      }).pipe(
        Effect.as(true),
        // A notification can start between the projection read and the guarded dispatch.
        Effect.catchTags({
          OrchestratorDispatchError: () => Effect.succeed(false),
          OrchestratorCommandPreviouslyRejectedError: () => Effect.succeed(false),
        }),
      );
    });
    yield* Stream.fromEffect(trySettle).pipe(
      Stream.concat(
        orchestrator
          .streamStoredEventsFrom({
            threadId: input.threadId,
            afterSequence,
            eventType: "run.updated",
          })
          .pipe(Stream.mapEffect(() => trySettle)),
      ),
      Stream.filter((done) => done),
      Stream.runHead,
      Effect.timeoutOption(Duration.millis(SETTLE_AFTER_RUN_WAIT_MS)),
    );
  });

  const settleThread: ThreadManagementServiceShape["settleThread"] = Effect.fn(
    "orchestrationV2.threadManagement.settleThread",
  )(function* (input) {
    const shell = input.byOwnAgent ? yield* orchestrator.getThreadShell(input.threadId) : null;
    if (shell != null && shell.activeRunId !== null) {
      yield* settleAfterRun({
        projectId: shell.projectId,
        threadId: shell.id,
        runId: shell.activeRunId,
      }).pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(layerScope));
      return { settlesWhenTurnEnds: true } as const;
    }
    const result = yield* dispatch({
      type: "thread.settle",
      commandId: input.commandId,
      threadId: input.threadId,
    });
    return { sequence: result.sequence };
  });

  const interruptThread: ThreadManagementServiceShape["interruptThread"] = Effect.fn(
    "ThreadManagementService.interruptThread",
  )(function* (input) {
    const target = yield* getProjectThreadRecords(input, ["runs", "providerTurns"]);
    const explicitRun =
      input.runId === undefined
        ? undefined
        : target.runs.find((candidate) => candidate.id === input.runId);
    if (input.runId !== undefined && explicitRun === undefined) {
      return yield* new ThreadManagementRunNotFoundError({
        threadId: input.threadId,
        runId: input.runId,
      });
    }
    if (explicitRun !== undefined && isTerminalRunStatus(explicitRun.status)) {
      return {
        type: "already_terminal",
        run: explicitRun as OrchestrationV2Run & {
          readonly status: ThreadManagementTerminalRunStatus;
        },
      } as const;
    }
    if (explicitRun?.status === "queued") {
      const dispatch = yield* orchestrator.dispatch({
        type: "queued-run.cancel",
        commandId: input.commandId,
        threadId: input.threadId,
        runId: explicitRun.id,
        expectedRevision: explicitRun.queueRevision ?? 0,
      });
      return { type: "interrupt_requested", run: explicitRun, dispatch } as const;
    }
    const interruptibleRun = latestActiveRun(target);
    if (interruptibleRun === undefined) {
      if (input.runId === undefined) {
        return { type: "no_active_run" } as const;
      }
      return yield* new ThreadManagementThreadNotInterruptibleError({
        threadId: input.threadId,
        runId: input.runId,
      });
    }
    if (input.runId !== undefined && interruptibleRun.id !== input.runId) {
      return yield* new ThreadManagementThreadNotInterruptibleError({
        threadId: input.threadId,
        runId: input.runId,
      });
    }
    const dispatch = yield* orchestrator.dispatch({
      type: "run.interrupt",
      commandId: input.commandId,
      threadId: input.threadId,
      runId: interruptibleRun.id,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    });
    return { type: "interrupt_requested", run: interruptibleRun, dispatch } as const;
  });
  const forceStopThread: ThreadManagementServiceShape["forceStopThread"] = Effect.fn(
    "ThreadManagementService.forceStopThread",
  )(
    function* (input) {
      // Under the thread lock no new run can be created between the check and the kill. The
      // settlement below dispatches, which takes that lock itself, so it runs after release.
      const { records, target, killed } = yield* threadDispatch.withLock(
        input.threadId,
        Effect.gen(function* () {
          const records = yield* orchestrator.getThreadRecords(input.threadId, [
            "runs",
            "providerThreads",
            "providerTurns",
          ]);
          // The run Force stop acts on: the active one, else the latest that started. Queued
          // follow-ups never ran, so they neither count as targets nor supersede the request.
          const target =
            latestActiveRun(records) ??
            records.runs
              .filter((run) => run.status !== "queued")
              .reduce<OrchestrationV2Run | undefined>(
                (current, run) =>
                  current === undefined || run.ordinal > current.ordinal ? run : current,
                undefined,
              );
          if (input.runId !== undefined && input.runId !== target?.id) {
            return yield* new OrchestrationV2ForceStopThreadError({
              threadId: input.threadId,
              reason: "superseded",
            });
          }
          // Shared scopes are never tracked per thread, so this only kills the thread's own agent.
          const killed = yield* agentScope.kill(input.threadId);
          return { records, target, killed };
        }),
      );
      const sessionIds = new Set(
        records.providerThreads.flatMap((providerThread) =>
          providerThread.appThreadId === input.threadId && providerThread.providerSessionId !== null
            ? [providerThread.providerSessionId]
            : [],
        ),
      );
      // A run that already ended may still hold background work; settling it is a no-op otherwise.
      const run = target;
      if (run !== undefined) {
        const active = isActiveRun(run);
        const providerTurn = records.providerTurns.findLast(
          (turn) =>
            turn.runAttemptId === run.activeAttemptId && (!active || turn.status === "running"),
        );
        const commandId = CommandId.make(
          `server:force-stop:${run.id}:${yield* Clock.currentTimeMillis}`,
        );
        yield* providerTurn === undefined && !active
          ? Effect.void
          : providerTurn === undefined
            ? orchestrator
                .dispatch({
                  type: "run.interrupt",
                  commandId,
                  threadId: input.threadId,
                  runId: run.id,
                  reason: FORCE_STOP_REASON,
                })
                .pipe(
                  Effect.provideService(ForceStopSettlement, {
                    threadId: input.threadId,
                    runId: run.id,
                  }),
                )
            : orchestrator.dispatch({
                type: "thread.background-work.settle",
                commandId,
                threadId: input.threadId,
                providerThreadId: providerTurn.providerThreadId,
                providerTurnId: providerTurn.id,
                reason: FORCE_STOP_REASON,
              });
      }
      const ownProviderThreadIds = records.providerThreads.flatMap((providerThread) =>
        providerThread.appThreadId === input.threadId ? [providerThread.id] : [],
      );
      // Settling the target can promote a queued follow-up onto the same session; that run is
      // not Force stop's to end. Only a newer run bound to a provider thread on this session
      // counts. An unreadable thread counts as one, so its sessions are kept.
      const throughRunOrdinal = target?.ordinal ?? 0;
      const laterRunActive = (providerSessionId: ProviderSessionId) =>
        orchestrator.getThreadRecords(input.threadId, ["runs", "providerThreads"]).pipe(
          Effect.map(({ runs, providerThreads }) => {
            const onSession = new Set(
              providerThreads.flatMap((providerThread) =>
                providerThread.providerSessionId === providerSessionId ? [providerThread.id] : [],
              ),
            );
            return runs.some(
              (run) =>
                run.ordinal > throughRunOrdinal &&
                isActiveRun(run) &&
                run.providerThreadId !== null &&
                onSession.has(run.providerThreadId),
            );
          }),
          Effect.orElseSucceed(() => true),
        );
      const detach = (providerSessionId: ProviderSessionId) =>
        sessions
          .detach({ providerSessionId, threadId: input.threadId, detail: FORCE_STOP_REASON })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.force-stop-detach-failed", {
                threadId: input.threadId,
                cause,
              }),
            ),
            Effect.forkIn(layerScope),
          );
      let shared = false;
      const sharedWith = new Set<ThreadId>();
      const releases: Array<{
        readonly providerSessionId: ProviderSessionId;
        readonly fiber: Fiber.Fiber<boolean, ProviderSessionManager.ProviderSessionManagerV2Error>;
      }> = [];
      for (const providerSessionId of sessionIds) {
        if (!(yield* sessions.isLive(providerSessionId))) continue;
        // Decided just before teardown, so the reply matches what happens to the process.
        const others = yield* sessions.otherWorkingThreads({
          providerSessionId,
          threadId: input.threadId,
        });
        for (const threadId of others) sharedWith.add(threadId);
        if (others.length > 0) {
          shared = true;
          yield* detach(providerSessionId);
          continue;
        }
        // The session manager re-checks atomically with turn starts and keeps a session a
        // sibling began using in the meantime.
        const fiber = yield* sessions
          .releaseUnlessBusy({
            providerSessionId,
            ownProviderThreadIds,
            throughRunOrdinal,
            // A promoted follow-up may not have marked its turn busy yet.
            keepIf: laterRunActive(providerSessionId),
            reason: "manual_shutdown",
            detail: FORCE_STOP_REASON,
          })
          .pipe(Effect.forkIn(layerScope));
        releases.push({ providerSessionId, fiber });
      }
      // Teardown waits on the provider's own exit paths; past this bound it keeps going on its own.
      let releasing = false;
      for (const release of releases) {
        const released = yield* Fiber.join(release.fiber).pipe(
          Effect.timeoutOption(FORCE_STOP_RELEASE_WAIT),
        );
        if (Option.isNone(released)) {
          releasing = true;
        } else if (!released.value && !(yield* laterRunActive(release.providerSessionId))) {
          shared = true;
          yield* detach(release.providerSessionId);
        }
      }
      return {
        outcome: killed ? "killed" : shared ? "shared" : releasing ? "releasing" : "released",
        sharedWithThreadIds: [...sharedWith],
      } as const;
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isForceStopThreadError(cause)
            ? cause
            : new OrchestrationV2ForceStopThreadError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  return {
    waitForThread: withAssembledWait({ getProjectThreadRecords, orchestrator }, waitForThread),
    settleAfterRun,
    settleThread,
    interruptThread,
    forceStopThread,
  };
};
const SETTLE_AFTER_RUN_WAIT_MS = 24 * 60 * 60 * 1_000;
const FORCE_STOP_REASON = "Force stopped by user";
const FORCE_STOP_RELEASE_WAIT = "10 seconds";
const isForceStopThreadError = Schema.is(OrchestrationV2ForceStopThreadError);
