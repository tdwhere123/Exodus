import {
  makeRichViewCommandEnvelope,
  makeSubmitActionEnvelope,
  selectSubmitPayloadValues,
  type RichAnyView,
} from "@exodus/client-runtime/content";
import {
  RichActionId,
  type RichButtonProps,
  type RichPrimitiveStateValue,
  type RichViewActionCommand,
  type RichViewActionError,
  type RichViewActionReceipt,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { RequestId, type ConversationId } from "@exodus/contracts/protocol/identity";

import { randomUUID } from "~/host/identity/clientIds";
import type { MessageResolver } from "~/i18n/messages";

import { matchingActionReceipt } from "../richActionFeedback";
import { validateSubmitStateForView } from "../primitives/richPrimitiveSafety";
import { classifyRichActionError, type ClassifiedRichActionError } from "./richActionErrors";

export interface RichServerActionSubmission {
  readonly requestId: RequestId;
  readonly envelope: RichViewServerActionEnvelope;
  readonly commandEnvelope: CommandEnvelope<typeof RichViewActionCommand>;
}

export type RichServerActionOutcome =
  | { readonly status: "committed"; readonly receipt?: RichViewActionReceipt | undefined }
  | { readonly status: "error"; readonly error: unknown }
  | RichViewActionReceipt
  | void;

export type RichServerActionHandler = (
  submission: RichServerActionSubmission,
) => Promise<RichServerActionOutcome> | RichServerActionOutcome;

export type RichServerActionExecutionResult =
  | { readonly status: "blocked_in_flight" }
  | { readonly status: "committed"; readonly receipt: RichViewActionReceipt }
  | {
      readonly status: "error";
      readonly rawError: RichViewActionError | { readonly _tag: "unknown_outcome" };
      readonly classified: ClassifiedRichActionError;
    };

export { RichActionId };

export function defaultCreateActionIds(): {
  readonly actionId: RichActionId;
  readonly requestId: RequestId;
} {
  return {
    actionId: RichActionId.make(`act-${randomUUID()}`),
    requestId: RequestId.make(`req-${randomUUID()}`),
  };
}

export function buildPrimitiveSubmitSubmission(input: {
  readonly actionId: RichActionId;
  readonly requestId: RequestId;
  readonly view: RichAnyView;
  readonly button: RichButtonProps;
  readonly stateValues: Readonly<Record<string, RichPrimitiveStateValue>>;
  readonly conversationId?: ConversationId | undefined;
  readonly resolve?: MessageResolver | undefined;
}):
  | { readonly ok: true; readonly submission: RichServerActionSubmission }
  | { readonly ok: false; readonly fieldErrors: Readonly<Record<string, string>> } {
  const fieldErrors = validateSubmitStateForView(
    input.view,
    input.button,
    input.stateValues,
    input.resolve,
  );
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }
  const opts = input.button.action[0] === "@Submit" ? input.button.action[1] : undefined;
  const values = selectSubmitPayloadValues(input.view, input.button, input.stateValues);
  const envelope = makeSubmitActionEnvelope({
    actionId: input.actionId,
    viewId: input.view.viewId,
    sourceVersion: input.view.sourceVersion,
    componentId: input.button.id,
    actionKind: opts?.actionKind ?? "submit",
    values,
    ...(opts?.include !== undefined ? { include: opts.include } : {}),
    ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
  });
  return {
    ok: true,
    submission: {
      requestId: input.requestId,
      envelope,
      commandEnvelope: makeRichViewCommandEnvelope({
        requestId: input.requestId,
        envelope,
      }),
    },
  };
}

export async function executeRichServerAction(input: {
  readonly submission: RichServerActionSubmission;
  readonly isInFlight: boolean;
  readonly submitAction?: RichServerActionHandler | undefined;
  readonly resolve?: MessageResolver | undefined;
}): Promise<RichServerActionExecutionResult> {
  if (input.isInFlight) {
    return { status: "blocked_in_flight" };
  }
  try {
    const outcome = input.submitAction ? await input.submitAction(input.submission) : undefined;
    if (outcome !== undefined && outcome.status === "error") {
      return {
        status: "error",
        rawError:
          typeof outcome.error === "object" && outcome.error !== null && "_tag" in outcome.error
            ? (outcome.error as RichViewActionError)
            : ({ _tag: "unknown_outcome" } as const),
        classified: classifyRichActionError(outcome.error, input.resolve),
      };
    }
    const receipt = matchingActionReceipt(
      outcome !== undefined && "actionId" in outcome ? outcome : outcome?.receipt,
      input.submission.envelope,
    );
    if (!receipt) {
      return {
        status: "error",
        rawError: { _tag: "unknown_outcome" } as const,
        classified: classifyRichActionError({ _tag: "unknown_outcome" }, input.resolve),
      };
    }
    return { status: "committed", receipt };
  } catch (error) {
    return {
      status: "error",
      rawError:
        typeof error === "object" && error !== null && "_tag" in error
          ? (error as RichViewActionError)
          : ({ _tag: "unknown_outcome" } as const),
      classified: classifyRichActionError(error, input.resolve),
    };
  }
}
