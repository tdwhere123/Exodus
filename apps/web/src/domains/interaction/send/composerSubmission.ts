import {
  classifyComposerDispatchResult,
  classifyComposerSendReceipt,
  executeComposerSubmission,
  getComposerSendScope,
  retryComposerSend,
  type ComposerSubmissionResult,
} from "@exodus/client-runtime/conversation/composer";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";

import { buildComposerSendEnvelope, mainDraftConflict } from "../composer/composerEnvelope";
import { roomDraftRecipients } from "../composer/composerRoomRecipients";
import type {
  ComposerDispatchHandler,
  ComposerSendDispositionPromptState,
  ComposerSendEnvelopeBuildInput,
  ComposerSendState,
} from "../composer/composerTypes";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type { ConversationDraft } from "../target/interactionTargetTypes";

export {
  classifyComposerDispatchResult,
  classifyComposerSendReceipt,
  getComposerSendScope,
  retryComposerSend,
};

interface ExecuteComposerSendInput extends Omit<
  ComposerSendEnvelopeBuildInput,
  "text" | "attachments"
> {
  readonly store: InteractionTargetStore;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly dispatchEnvelope: ComposerDispatchHandler;
  /** null sends a standalone command without reading or clearing the draft. */
  readonly submittedDraft?: ConversationDraft | null | undefined;
  readonly text?: string | undefined;
  readonly onPhaseChange?: ((state: ComposerSendState) => void) | undefined;
  readonly onDispositionRequired?:
    | ((prompt: ComposerSendDispositionPromptState) => void)
    | undefined;
  readonly onStalePauseVersion?: (() => void) | undefined;
}

export function executeComposerSend(
  input: ExecuteComposerSendInput,
): Promise<ComposerSubmissionResult> {
  const { target } = input;
  return executeComposerSubmission({
    store: input.store,
    environmentId: input.environmentId,
    conversationId: target.conversationId,
    requestId: input.requestId,
    dispatchEnvelope: input.dispatchEnvelope,
    submittedDraft: input.submittedDraft,
    activeRunPresent: input.queueState.activeRun !== null,
    pausedQueue: input.queueState.pausedQueue,
    steered: input.steerTargetRunId !== undefined,
    onPhaseChange: input.onPhaseChange,
    onDispositionRequired: input.onDispositionRequired,
    onStalePauseVersion: input.onStalePauseVersion,
    buildEnvelope: ({ currentDraft, submittedDraft, attachments }) => {
      if (mainDraftConflict(target, submittedDraft)) {
        return { kind: "error", reason: "version_conflict" };
      }
      const matterId = submittedDraft?.mainTarget?.matterId;
      if (
        matterId !== undefined &&
        (target.kind !== "main" || input.steerTargetRunId || input.queueState.pausedQueue.isPaused)
      ) {
        return { kind: "error", reason: "target_invalidated" };
      }
      // A storage update can reach the submit handler before the Room target is projected again.
      const submitTarget =
        target.kind === "room"
          ? {
              ...target,
              explicitRecipientBotIds: roomDraftRecipients(submittedDraft),
              roomRecipientSelectionInvalid:
                currentDraft?.roomRecipientSelectionInvalid ??
                submittedDraft?.roomRecipientSelectionInvalid ??
                target.roomRecipientSelectionInvalid,
            }
          : target;
      return buildComposerSendEnvelope({
        target: submitTarget,
        fileTaskReview: input.fileTaskReview,
        matterId,
        requestId: input.requestId,
        text: input.text ?? submittedDraft?.text ?? "",
        attachments,
        selection:
          input.selection !== undefined ? input.selection : (submittedDraft?.selection ?? null),
        queueState: input.queueState,
        chosenDisposition: input.chosenDisposition,
        roomRecipientQueues: input.roomRecipientQueues,
        roomRecipientChoices: input.roomRecipientChoices,
        knownBotIds: input.knownBotIds,
        botLabelsById: input.botLabelsById,
        composerContext: input.composerContext,
        explicitSources: input.explicitSources,
        steerTargetRunId: input.steerTargetRunId,
        recordOnly: submittedDraft?.recordOnly ?? input.recordOnly,
        replyToMessageId: submittedDraft?.replyToMessageId ?? input.replyToMessageId,
      });
    },
  });
}
