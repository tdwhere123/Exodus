import { projectComposerContextForProvider } from "@exodus/shared/composerContextReferences";
import {
  withMessageSenderNote,
  parseGoalCommand,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import {
  DEFAULT_HANDOFF_TOKEN_CAP,
  handoffTokenCapConfig,
} from "@exodus/provider-core/server/handoffBudget";
import { isSlashCommandMessage } from "../../continuity/ContextHandoffDelivery.ts";
import { isProviderCommand, outputInstructions } from "../../policy/messages/runOutput.ts";
import {
  isRestartNoteContinuation,
  pendingRestartCancelledBackgroundWork,
  pendingStoppedDelegatedTasks,
  restartCancelledBackgroundWorkNote,
  stoppedDelegatedTasksNote,
} from "../../policy/messages/RestartBackgroundNote.ts";
import { makeHandoffContextForThread } from "../turnHandoffContext.ts";
import type { freezeTurnStartInput } from "./freezeTurnStartInput.ts";
import {
  loadTurnStartProviderThread,
  type TurnStartLoadArgs,
} from "./loadTurnStartProviderThread.ts";
import {
  makePrepareRecoveryHandoff,
  makePrepareRetryHandoff,
  type TurnStartLoadState,
} from "./prepareTurnStartHandoffs.ts";

type PrepareTurnStartContextInput = Omit<
  TurnStartLoadArgs,
  "slashCommand" | "handoffContextForThread" | "prepareRetryHandoff" | "recoveryHandoff" | "state"
> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof freezeTurnStartInput>>>,
    "providerMessage"
  >;

const prepareTurnStartPrompt = Effect.fnUntraced(function* ({
  providerMessage,
  run,
  projection,
  session,
  projectionStore,
}: Pick<
  PrepareTurnStartContextInput,
  "providerMessage" | "run" | "projection" | "session" | "projectionStore"
>) {
  const messageText = withMessageSenderNote(
    providerMessage,
    projectComposerContextForProvider({
      text: providerMessage.text,
      records: providerMessage.context?.records ?? [],
    }),
  );
  const slashCommand = isSlashCommandMessage(providerMessage);
  const goalDriver = session.providerSession?.capabilities?.turns.supportsNativeGoals === true;
  const goalCommand = goalDriver && parseGoalCommand(providerMessage) !== null;
  // Part of the user text, so every way a turn starts carries it, after the user's own words.
  const userText =
    run.outputSchema === undefined || goalCommand || isProviderCommand(providerMessage)
      ? messageText
      : `${messageText}\n\n${outputInstructions(run.outputSchema)}`;
  // The provider turn marks cancellation work delivered; restart continuations use their own text or resume natively.
  const noteContinuation = isRestartNoteContinuation(
    run,
    projection.runs,
    projection.providerTurns,
    projection.attempts,
  );
  let compactionMessageIdSet: ReadonlySet<string> | undefined;
  const compactionMessageIds = () =>
    (compactionMessageIdSet ??= new Set(
      projection.messages.filter(isSlashCommandMessage).map((candidate) => candidate.id),
    ));
  const restartCancelledWork = pendingRestartCancelledBackgroundWork({
    runs: projection.runs,
    providerTurns: projection.providerTurns,
    compactionMessageIds,
    run,
    attempts: projection.attempts,
  });
  // The turn start context omits settled tasks, so read them only after a Stop disposed some.
  // A failed read fails the start: a turn that ran without the note would count as telling it.
  const stoppedRunIds = projection.runs
    .filter(
      (source) =>
        source.providerThreadId === run.providerThreadId &&
        source.delegatedCompletion?.disposition === "stopped",
    )
    .map((source) => source.id);
  const stoppedTasks =
    stoppedRunIds.length === 0 || compactionMessageIds().has(run.userMessageId)
      ? []
      : pendingStoppedDelegatedTasks({
          providerThreadId: run.providerThreadId,
          runs: projection.runs,
          providerTurns: projection.providerTurns,
          attempts: projection.attempts,
          compactionMessageIds: compactionMessageIds(),
          subagents: (yield* projectionStore.getThreadRecords(projection.thread.id, ["subagents"], {
            subagentRunIds: stoppedRunIds,
          })).subagents,
        });
  const restartNote = [
    restartCancelledWork.length === 0
      ? ""
      : restartCancelledBackgroundWorkNote(restartCancelledWork),
    stoppedTasks.length === 0 ? "" : stoppedDelegatedTasksNote(stoppedTasks),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  return { slashCommand, userText, noteContinuation, restartNote };
});

export const prepareTurnStartContext = Effect.fnUntraced(function* (
  args: PrepareTurnStartContextInput,
) {
  const { slashCommand, userText, noteContinuation, restartNote } =
    yield* prepareTurnStartPrompt(args);
  const tokenCap = yield* handoffTokenCapConfig.pipe(
    Effect.orElseSucceed(() => DEFAULT_HANDOFF_TOKEN_CAP),
  );
  const handoffContextForThread = makeHandoffContextForThread({
    projection: args.projection,
    run: args.run,
    projectionStore: args.projectionStore,
    session: args.session,
    providerThread: args.providerThread,
    cwd: args.resolvedRuntimePolicy.cwd,
    threadId: args.input.threadId,
    tokenCap,
    userText,
    restartNote,
    attachments: args.providerMessage.attachments,
  });
  const prepareRetryHandoff = makePrepareRetryHandoff({
    projectionStore: args.projectionStore,
    contextHandoffService: args.contextHandoffService,
    projection: args.projection,
    run: args.run,
    providerThread: args.providerThread,
    threadId: args.input.threadId,
  });
  const prepareRecoveryHandoff = makePrepareRecoveryHandoff({
    idAllocator: args.idAllocator,
    projectionStore: args.projectionStore,
    contextHandoffService: args.contextHandoffService,
    projection: args.projection,
    run: args.run,
    providerThread: args.providerThread,
    threadId: args.input.threadId,
  });
  const recoveryHandoff = yield* Effect.cached(prepareRecoveryHandoff());
  const state: TurnStartLoadState = {
    effectiveHandoffs: [...args.handoffs],
    resumeFellBack: false,
    resumedRetryHandoff: undefined,
    resumedHandoffContext: undefined,
    portableForkFallback: undefined,
    recoveryTurnItem: undefined,
  };
  const loadedProviderThread = yield* loadTurnStartProviderThread({
    ...args,
    slashCommand,
    handoffContextForThread,
    prepareRetryHandoff,
    recoveryHandoff,
    state,
  });
  if (loadedProviderThread === undefined) return;
  if (!(yield* args.isCurrentAttemptInStatus("starting"))) {
    return;
  }
  return {
    effectiveHandoffs: state.effectiveHandoffs,
    slashCommand,
    userText,
    noteContinuation,
    restartNote,
    handoffContextForThread,
    prepareRetryHandoff: (context: Parameters<typeof prepareRetryHandoff>[0]) =>
      prepareRetryHandoff(context, state.resumeFellBack),
    resumedRetryHandoff: state.resumedRetryHandoff,
    resumedHandoffContext: state.resumedHandoffContext,
    portableForkFallback: state.portableForkFallback,
    recoveryTurnItem: state.recoveryTurnItem,
    loadedProviderThread,
  };
});
