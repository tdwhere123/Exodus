import { isCompactionCommandMessage } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import { withInlineContext } from "../../continuity/ContextHandoffDelivery.ts";
import { RESUME_PROMPT } from "./turnStartTypes.ts";
import {
  ProviderAdapterTurnStartError,
  ProviderCompactionUnsupportedError,
  ProviderResumeUnsupportedError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import type {
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2TurnInput,
} from "../../policy/runtime/providerRuntimeTypes.ts";

export type ProviderTurnOperation = "prompt" | "resume" | "compact";

export function requestedProviderTurn(turn: ProviderAdapterV2TurnInput): ProviderTurnOperation {
  if (turn.resume === true) return "resume";
  return isCompactionCommandMessage({ role: "user", ...turn.message }) ? "compact" : "prompt";
}

export function prepareProviderPrompt(
  turn: ProviderAdapterV2TurnInput,
  requested: ProviderTurnOperation,
  {
    context,
    userText,
    slashCommand,
    protectedExecution,
    noteContinuation,
    retryAttachments,
  }: {
    readonly context: string;
    readonly userText: string;
    readonly slashCommand: boolean;
    readonly protectedExecution: boolean;
    readonly noteContinuation: boolean;
    readonly retryAttachments: ProviderAdapterV2TurnInput["message"]["attachments"];
  },
) {
  const { restartContinuationOfRunId: _resumedRunId, ...promptedInput } = turn;
  const startInput = noteContinuation ? promptedInput : turn;
  const missedAttachments =
    requested === "compact" || slashCommand || protectedExecution
      ? []
      : retryAttachments.filter(
          (missed) => !turn.message.attachments.some((current) => current.id === missed.id),
        );
  // A continuation needs a real payload. A bare resume must not become an empty prompt.
  const prompted =
    context !== "" ||
    missedAttachments.length > 0 ||
    (protectedExecution && requested !== "compact");
  if (requested === "resume" && !prompted) {
    return { operation: "resume", turn: startInput } as const;
  }

  const requestText =
    requested === "resume" && prompted && userText === "" ? RESUME_PROMPT : userText;
  const text = slashCommand ? userText : withInlineContext(context, requestText);
  const { resume: _resume, ...contextInput } = startInput;
  return {
    operation: requested === "compact" ? "compact" : "prompt",
    turn: {
      ...(prompted ? contextInput : startInput),
      message: {
        ...turn.message,
        text,
        ...(missedAttachments.length === 0
          ? {}
          : { attachments: [...missedAttachments, ...turn.message.attachments] }),
      },
      ...(text === userText ? {} : { inlineContextLength: text.length - userText.length }),
    },
  } as const;
}

export const submitNativeProviderTurn = Effect.fn("submitNativeProviderTurn")(function (
  session: Pick<ProviderAdapterV2SessionRuntime, "driver" | "startTurn">,
  turn: ProviderAdapterV2TurnInput,
  operation: ProviderTurnOperation,
) {
  // Pi owns /compact dispatch. It uses the same admission, authorization and
  // busy-turn lifecycle as a prompt; bare resume remains a separate operation.
  if (operation === "prompt" || (operation === "compact" && session.driver === "pi"))
    return session.startTurn(turn);

  const { driver } = session;
  const providerThreadId = turn.providerThread.id;
  return Effect.fail(
    new ProviderAdapterTurnStartError({
      driver,
      providerThreadId,
      threadId: turn.threadId,
      runId: turn.runId,
      cause:
        operation === "resume"
          ? new ProviderResumeUnsupportedError({ driver, providerThreadId })
          : new ProviderCompactionUnsupportedError({ driver, providerThreadId }),
    }),
  );
});
