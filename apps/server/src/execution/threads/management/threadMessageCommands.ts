import type * as Schema from "effect/Schema";
import type { InternalCommandWrites } from "../../kernel/writeAuthority.ts";
import type { ExecutionCommand, ExecutionTurnItem } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type * as CommandReceiptStore from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import { DispatchTargetProject } from "../../kernel/commandScope.ts";
import { cancelledBeforeStart } from "../../policy/messages/RestartBackgroundNote.ts";
import { contextBoundaryOrdinal } from "../../policy/messages/contextBoundary.ts";
import type { ThreadWorktreeRestore } from "../../../workspace/files/leases/restoreMissingWorktree.ts";
import { checkOutput, outputRequestProblem } from "../../policy/messages/runOutput.ts";
import {
  type ThreadManagementSendResult,
  ThreadManagementThreadArchivedError,
  ThreadManagementNoSteerableRunError,
  ThreadManagementRunOutputRejectedError,
  ThreadManagementDurableRunProjectionError,
  ThreadManagementWorktreeRestoreError,
  type ThreadManagementServiceShape,
} from "./threadManagementTypes.ts";
import { latestActiveRun, latestSteerableRun } from "./threadManagementProjection.ts";

type MessageDependencies = Pick<
  ThreadManagementServiceShape,
  "getThreadRecords" | "getProjectThreadRecords" | "hasReceipt" | "dispatch"
> & {
  readonly writeCommand: InternalCommandWrites["Service"];
  readonly receipts: CommandReceiptStore.UnifiedCommandReceiptStore["Service"];
  readonly worktreeRestore: ThreadWorktreeRestore["Service"];
};

// Admission and workspace restoration share the sendToThread span.
const prepareSend = Effect.fnUntraced(function* (
  { getProjectThreadRecords, hasReceipt, receipts, worktreeRestore }: MessageDependencies,
  input: Parameters<ThreadManagementServiceShape["sendToThread"]>[0],
) {
  const target = yield* getProjectThreadRecords(input, ["runs", "providerTurns"]);
  if (target.thread.archivedAt !== null) {
    return yield* new ThreadManagementThreadArchivedError({
      threadId: input.threadId,
    });
  }
  const schemaProblem =
    input.outputSchema === undefined ? null : outputRequestProblem(input.outputSchema, input);
  if (schemaProblem !== null) {
    return yield* new ThreadManagementRunOutputRejectedError({
      threadId: input.threadId,
      problem: schemaProblem,
    });
  }
  const steerableRun = latestSteerableRun(target);
  // A fresh send, or one that asks for a result, never joins a running turn.
  const mode =
    (input.freshContext || input.outputSchema !== undefined) &&
    (input.mode === "steer" || input.mode === "restart")
      ? "queue"
      : input.mode;
  const explicitSteer = mode === "steer" || mode === "restart";
  const missingSteeringTarget = explicitSteer && steerableRun === undefined;
  // A command receipt outlives its target turn. Dispatch validates and replays it.
  const existingReceipt = missingSteeringTarget
    ? yield* receipts
        .getByCommandId(input.commandId)
        .pipe(Effect.orElseSucceed(() => Option.none()))
    : Option.none();
  if (missingSteeringTarget && Option.isNone(existingReceipt)) {
    return yield* new ThreadManagementNoSteerableRunError({
      threadId: input.threadId,
      mode,
    });
  }
  const replayedSteerTargetRunId =
    Option.isSome(existingReceipt) && existingReceipt.value.commandType === "message.dispatch"
      ? existingReceipt.value.resultProof?.affectedRunIds[0]
      : undefined;

  let dispatchMode: Extract<
    ExecutionCommand,
    { readonly type: "message.dispatch" }
  >["dispatchMode"];
  if ((explicitSteer || mode === "auto") && steerableRun !== undefined) {
    dispatchMode = {
      type: mode === "restart" ? "restart_active" : "steer_active",
      targetRunId: steerableRun.id,
    };
  } else if (missingSteeringTarget && replayedSteerTargetRunId !== undefined) {
    dispatchMode = {
      type: mode === "restart" ? "restart_active" : "steer_active",
      targetRunId: replayedSteerTargetRunId,
    };
  } else {
    dispatchMode = {
      type: mode === "queue" ? "queue_after_active" : "start_immediately",
    };
  }

  // Turn start would fail on its own after the send reported success; a replay keeps its answer.
  // A live steer and a receipt replay without a target turn need no workspace.
  if (!missingSteeringTarget && dispatchMode.type !== "steer_active") {
    yield* worktreeRestore
      .restore(target.thread)
      .pipe(
        Effect.catch((cause) =>
          hasReceipt(input.commandId).pipe(
            Effect.flatMap((replay) =>
              replay
                ? Effect.void
                : Effect.fail(
                    new ThreadManagementWorktreeRestoreError({ threadId: input.threadId, cause }),
                  ),
            ),
          ),
        ),
      );
  }

  return { mode, dispatchMode };
});

const makeSendToThread = (deps: MessageDependencies) => {
  const { getProjectThreadRecords, dispatch } = deps;
  const sendToThread: ThreadManagementServiceShape["sendToThread"] = Effect.fn(
    "ThreadManagementService.sendToThread",
  )(function* (input) {
    const { mode, dispatchMode } = yield* prepareSend(deps, input);
    const dispatched = yield* dispatch({
      type: "message.dispatch",
      commandId: input.commandId,
      threadId: input.threadId,
      messageId: input.messageId,
      ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
      ...(input.linkedSender === undefined ? {} : { linkedSender: input.linkedSender }),
      text: input.text,
      attachments: input.attachments,
      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      ...(input.freshContext ? { freshContext: true } : {}),
      ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
      dispatchMode,
      ...(mode === "auto" ? { deliveryIntent: "auto" } : {}),
      createdBy: input.createdBy,
      creationSource: input.creationSource,
    }).pipe(Effect.provideService(DispatchTargetProject, input.projectId));
    const projection = yield* getProjectThreadRecords(input, ["runs", "messages", "turnItems"], {
      messageIds: [input.messageId],
      turnItemTypes: ["user_message"],
    });
    const message = projection.messages.find((candidate) => candidate.id === input.messageId);
    const run =
      message?.runId === null || message?.runId === undefined
        ? undefined
        : projection.runs.find((candidate) => candidate.id === message.runId);
    const turnItem =
      projection.turnItems.find(
        (candidate): candidate is Extract<ExecutionTurnItem, { readonly type: "user_message" }> =>
          candidate.type === "user_message" && candidate.messageId === input.messageId,
      ) ?? null;
    if (
      message === undefined ||
      run === undefined ||
      (turnItem === null && run.status !== "queued")
    ) {
      return yield* new ThreadManagementDurableRunProjectionError({
        threadId: input.threadId,
        messageId: input.messageId,
      });
    }
    // An explicit restart requests Stop and queues the next turn. Only this command’s
    // own interrupt record proves it requested Stop, including on receipt replay.
    const restartedAsNextTurn =
      mode === "restart" &&
      dispatched.storedEvents.some(
        ({ event }) =>
          event.type === "turn-item.updated" &&
          event.payload.type === "run_interrupt_request" &&
          event.payload.runId !== run.id,
      );
    const delivery: ThreadManagementSendResult["delivery"] = restartedAsNextTurn
      ? "restarted"
      : turnItem === null || turnItem.inputIntent === "queued_turn"
        ? "queued"
        : turnItem.inputIntent === "turn_start"
          ? "started"
          : "steered";
    return { dispatch: dispatched, projection, message, run, turnItem, delivery };
  });
  return sendToThread;
};

export const makeThreadMessageCommands = (deps: MessageDependencies) => {
  const { getThreadRecords, dispatch, writeCommand, receipts } = deps;
  const submitRunOutput: ThreadManagementServiceShape["submitRunOutput"] = Effect.fn(
    "ThreadManagementService.submitRunOutput",
  )(function* (input) {
    const records = yield* getThreadRecords(input.threadId, ["runs"]);
    const active = latestActiveRun(records);
    if (input.expectedRunId !== undefined && active?.id !== input.expectedRunId) {
      return yield* new ThreadManagementRunOutputRejectedError({
        threadId: input.threadId,
        problem: "The authenticated turn is no longer active.",
      });
    }
    // A retry of a submission already taken answers for the run it went to, which a run asked for
    // a result since may have followed. Replay with the target run and validated payload so command
    // idempotency still rejects payload mismatches.
    const receipt = yield* receipts
      .getByCommandId(input.commandId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const anyRun = records.runs[0];
    if (
      Option.isSome(receipt) &&
      receipt.value.status === "accepted" &&
      receipt.value.commandType === "run.output.submit" &&
      receipt.value.threadId === input.threadId
    ) {
      const recordedRunId = receipt.value.resultProof?.affectedRunIds[0] ?? anyRun?.id;
      if (recordedRunId !== undefined) {
        const targetRun = records.runs.find((candidate) => candidate.id === recordedRunId);
        let replayedValue: Schema.Json = null;
        if (targetRun?.outputSchema !== undefined) {
          const checked = yield* checkOutput(targetRun.outputSchema, input.json);
          if (Result.isFailure(checked)) {
            return yield* new ThreadManagementRunOutputRejectedError({
              threadId: input.threadId,
              problem: checked.failure.problem,
              ...(checked.failure.cause === undefined ? {} : { cause: checked.failure.cause }),
            });
          }
          replayedValue = checked.success;
        }
        const replayed = yield* writeCommand({
          type: "run.output.submit",
          commandId: input.commandId,
          threadId: input.threadId,
          runId: recordedRunId,
          value: replayedValue,
          ...(input.expectedRunId === undefined ? {} : { requireActiveRun: true }),
        });
        const runId =
          replayed.storedEvents.find(({ event }) => event.type === "run.output-submitted")?.event
            .runId ?? receipt.value.resultProof?.affectedRunIds[0];
        if (runId !== undefined) {
          if (input.expectedRunId !== undefined && runId !== input.expectedRunId) {
            return yield* new ThreadManagementRunOutputRejectedError({
              threadId: input.threadId,
              problem: "This submission belongs to a different turn.",
            });
          }
          return { runId };
        }
      }
    }
    // A turn that ended without its result still owes it: the agent may have ended it to wait
    // for something, and answer from the turn that woke it. Only the newest started run asked for
    // one can owe it, and only while the agent's conversation still reaches it.
    const asked = records.runs
      .filter(
        (candidate) =>
          candidate.outputSchema !== undefined &&
          candidate.status !== "queued" &&
          !cancelledBeforeStart(candidate),
      )
      .toSorted((left, right) => right.ordinal - left.ordinal)[0];
    const owing = asked?.status === "completed" && asked.output === undefined ? asked : undefined;
    const forgotten =
      owing !== undefined &&
      records.runs.some((later) => later.freshContext === true && later.ordinal > owing.ordinal) &&
      contextBoundaryOrdinal(yield* getThreadRecords(input.threadId, ["runs", "turnItems"])) >
        owing.ordinal;
    const owed = forgotten ? undefined : owing;
    const run =
      input.expectedRunId !== undefined || active?.outputSchema !== undefined ? active : owed;
    if (active === undefined || run?.outputSchema === undefined) {
      return yield* new ThreadManagementRunOutputRejectedError({
        threadId: input.threadId,
        problem: "This turn was not asked for a result. Reply in your message instead.",
      });
    }
    const checked = yield* checkOutput(run.outputSchema, input.json);
    if (Result.isFailure(checked)) {
      return yield* new ThreadManagementRunOutputRejectedError({
        threadId: input.threadId,
        problem: checked.failure.problem,
        ...(checked.failure.cause === undefined ? {} : { cause: checked.failure.cause }),
      });
    }
    yield* dispatch({
      type: "run.output.submit",
      commandId: input.commandId,
      threadId: input.threadId,
      runId: run.id,
      value: checked.success,
      ...(input.expectedRunId === undefined ? {} : { requireActiveRun: true }),
    });
    return { runId: run.id };
  });

  return { sendToThread: makeSendToThread(deps), submitRunOutput };
};
