import type { DelegationRecovery } from "../../recovery/DelegationRecovery.ts";
import {
  isTerminalRunStatus,
  type TerminalRunStatus,
} from "../../../protocol/command/rpcCommandPolicy.ts";
import type { ExecutionRun } from "@exodus/contracts/execution";
import { CommandId, type NodeId, type ThreadId } from "@exodus/contracts/protocol/identity";
import { delegatedTaskProgress } from "@exodus/provider-core/server/subagentProjection";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { InternalCommandWrites } from "../../kernel/writeAuthority.ts";
import type { EventSinkV2Shape } from "../../commit/EventSink.ts";
import type { ExecutionOutbox } from "../../outbox/EffectOutbox.ts";
import { restartContinuationEffectId } from "../../outbox/effectRequests.ts";
import {
  mapProjectionError,
  OrchestratorDomainEventStreamError,
} from "../../kernel/commandErrors.ts";
import { isWorkerDelegationId } from "../../binding/workerCausality.ts";
import { cancelledBeforeStart, runOutcome } from "../../policy/messages/RestartBackgroundNote.ts";
import {
  ThreadManagementRunNotFoundError,
  ThreadManagementThreadNotInterruptibleError,
  ThreadManagementProjectionLoadError,
  type ThreadManagementError,
  type ThreadManagementServiceShape,
  type ThreadManagementWaitInput,
  type ThreadManagementWaitResult,
} from "./threadManagementTypes.ts";
import {
  latestRun,
  latestRestartContinuation,
  latestActiveRun,
} from "./threadManagementProjection.ts";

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

function waitWakeEvents(
  sink: Pick<EventSinkV2Shape, "stream">,
  input: ThreadManagementWaitInput,
  runId: ExecutionRun["id"],
  afterSequence: number,
) {
  const types = [
    "run.updated",
    "thread.deleted",
    ...(input.untilOutput ? (["run.output-submitted"] as const) : []),
    // Delegated work may settle when its task, delivery, or provider background state changes.
    ...(input.untilDelegatedWorkSettled
      ? (["subagent.updated", "provider-thread.updated"] as const)
      : []),
  ] as const;
  return Stream.mergeAll(
    types.map((eventType) =>
      sink.stream({ threadId: input.threadId, afterSequence, eventType, bounded: true }),
    ),
    { concurrency: "unbounded" },
  ).pipe(
    Stream.filter(
      ({ event }) =>
        input.untilDelegatedWorkSettled === true ||
        event.type !== "run.updated" ||
        event.payload.id === runId ||
        event.payload.restartContinuationOfRunId !== undefined,
    ),
  );
}

type WaitDependencies = {
  readonly getProjectThreadRecords: ThreadManagementServiceShape["getProjectThreadRecords"];
  readonly dispatch: ThreadManagementServiceShape["dispatch"];
  readonly getThreadRecords: ThreadManagementServiceShape["getThreadRecords"];
  readonly getThreadShell: ThreadManagementServiceShape["getThreadShell"];
  readonly writeCommand: InternalCommandWrites["Service"];
  readonly delegatedTaskResultPending: DelegationRecovery["Service"]["delegatedTaskResultPending"];
  readonly outbox: Pick<ExecutionOutbox["Service"], "isUnsettled" | "awaitSettled">;
  readonly eventSink: Pick<EventSinkV2Shape, "latestSequence" | "stream">;
  readonly layerScope: Scope.Scope;
};

function makeWaitEvaluator(
  { outbox, getProjectThreadRecords, delegatedTaskResultPending }: WaitDependencies,
  input: ThreadManagementWaitInput,
  selectedRun: ExecutionRun,
  loadError: (cause: unknown) => ThreadManagementProjectionLoadError,
) {
  // A restart cuts a run and continues it as a new run. Follow that chain,
  // so a cut run is not the answer while its continuation is pending.
  // Runs per matching event and is already covered by the waitForThread span.
  const outcome = Effect.fnUntraced(function* (runs: ReadonlyArray<ExecutionRun>) {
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
      (yield* outbox
        .isUnsettled(restartContinuationEffectId(run.id))
        .pipe(Effect.mapError(loadError)));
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
    const pending = yield* delegatedTaskResultPending(input.threadId).pipe(
      Effect.mapError(loadError),
    );
    return pending ? undefined : progress.resultRun;
  });
  const evaluate = Effect.fn("execution.threadManagement.evaluate")(function* (
    runs: ReadonlyArray<ExecutionRun>,
  ) {
    const current = yield* outcome(runs);
    if (!current.settled || !untilDelegatedWorkSettled) {
      return { ...current, resultRun: undefined };
    }
    const resultRun = yield* delegatedWorkResult;
    return { ...current, settled: resultRun !== undefined, resultRun };
  });
  return evaluate;
}

function makeRunWait(deps: WaitDependencies) {
  const { eventSink, getProjectThreadRecords, outbox } = deps;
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
    const afterSequence = yield* eventSink
      .latestSequence({ threadId: input.threadId })
      .pipe(mapProjectionError(input.threadId), Effect.mapError(loadError));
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
    const evaluate = makeWaitEvaluator(deps, input, selectedRun, loadError);
    const settledResult = (current: Effect.Success<ReturnType<typeof evaluate>>) => ({
      threadId: input.threadId,
      run: current.run,
      timedOut: !current.settled,
      ...(current.resultRun === undefined ? {} : { resultRun: current.resultRun }),
    });
    const initial = yield* evaluate(target.runs);
    if (initial.settled) return settledResult(initial);
    const reload = () =>
      getProjectThreadRecords(input, ["runs"]).pipe(
        Effect.flatMap((current) => evaluate(current.runs)),
      );
    // A cut can arrive after subscription. Follow the current run's outbox
    // settlement even if declining its continuation produces no thread event.
    const followContinuation = Effect.fn("ThreadManagementService.followContinuation")(function* (
      current: typeof initial,
    ) {
      while (current.pending) {
        yield* outbox
          .awaitSettled(restartContinuationEffectId(current.run.id))
          .pipe(Effect.mapError(loadError));
        current = yield* reload();
      }
      return current;
    });
    const updates = waitWakeEvents(eventSink, input, selectedRun.id, afterSequence).pipe(
      Stream.mapError((cause) => loadError(new OrchestratorDomainEventStreamError({ cause }))),
      Stream.mapEffect(reload),
    );
    const wait = Stream.make(initial).pipe(
      Stream.concat(updates),
      Stream.switchMap((current) => Stream.fromEffect(followContinuation(current))),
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
  return waitForThread;
}

function makeSettleAfterRun(
  { eventSink, getProjectThreadRecords, dispatch }: WaitDependencies,
  waitForThread: ThreadManagementServiceShape["waitForThread"],
) {
  const settleAfterRun: ThreadManagementServiceShape["settleAfterRun"] = Effect.fn(
    "execution.threadManagement.settleAfterRun",
  )(function* (input) {
    const { run } = yield* waitForThread({ ...input, timeoutMs: SETTLE_AFTER_RUN_WAIT_MS });
    if (run?.status !== "completed") return;
    const afterSequence = yield* eventSink
      .latestSequence({ threadId: input.threadId })
      .pipe(mapProjectionError(input.threadId));
    const trySettle = Effect.gen(function* () {
      const sequence = yield* eventSink
        .latestSequence({ threadId: input.threadId })
        .pipe(mapProjectionError(input.threadId));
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
        eventSink
          .stream({
            threadId: input.threadId,
            afterSequence,
            eventType: "run.updated",
            bounded: true,
          })
          .pipe(
            Stream.mapError((cause) => new OrchestratorDomainEventStreamError({ cause })),
            Stream.mapEffect(() => trySettle),
          ),
      ),
      Stream.filter((done) => done),
      Stream.runHead,
      Effect.timeoutOption(Duration.millis(SETTLE_AFTER_RUN_WAIT_MS)),
    );
  });
  return settleAfterRun;
}

function makeInterruptThread({ getProjectThreadRecords, writeCommand }: WaitDependencies) {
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
        run: explicitRun as ExecutionRun & {
          readonly status: TerminalRunStatus;
        },
      } as const;
    }
    if (explicitRun?.status === "queued") {
      const dispatch = yield* writeCommand({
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
    const dispatch = yield* writeCommand({
      type: "run.interrupt",
      commandId: input.commandId,
      threadId: input.threadId,
      runId: interruptibleRun.id,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    });
    return { type: "interrupt_requested", run: interruptibleRun, dispatch } as const;
  });
  return interruptThread;
}

export const makeThreadCommandWaiter = (deps: WaitDependencies) => {
  const { getThreadShell, getProjectThreadRecords, getThreadRecords, dispatch, layerScope } = deps;
  const waitForThread = makeRunWait(deps);
  const settleAfterRun = makeSettleAfterRun(deps, waitForThread);
  const settleThread: ThreadManagementServiceShape["settleThread"] = Effect.fn(
    "execution.threadManagement.settleThread",
  )(function* (input) {
    const shell = input.byOwnAgent ? yield* getThreadShell(input.threadId) : null;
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

  return {
    waitForThread: withAssembledWait(
      { getProjectThreadRecords, orchestrator: { getThreadRecords } },
      waitForThread,
    ),
    settleAfterRun,
    settleThread,
    interruptThread: makeInterruptThread(deps),
  };
};
const SETTLE_AFTER_RUN_WAIT_MS = 24 * 60 * 60 * 1_000;
