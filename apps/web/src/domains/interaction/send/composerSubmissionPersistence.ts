import { MainHeldQueueDisposition } from "@exodus/contracts/conversation";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { ConversationId, NonNegativeInt } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";

import {
  decodeConversationDraft,
  type ComposerSendState,
  type ConversationDraft,
} from "../target/interactionTargetTypes";

const decodeSubmission = Schema.decodeUnknownSync(
  Schema.Struct({
    envelope: CommandEnvelope,
    conversationId: ConversationId,
    submittedDraft: Schema.optionalKey(Schema.Unknown),
    activeRunPresent: Schema.Boolean,
    pausedQueue: Schema.Struct({
      isPaused: Schema.Boolean,
      pauseVersion: NonNegativeInt,
      heldCount: NonNegativeInt,
    }),
    heldQueueDisposition: Schema.optionalKey(MainHeldQueueDisposition),
    steered: Schema.Boolean,
  }),
  { onExcessProperty: "error" },
);

export const COMPOSER_SUBMISSION_KEY_PREFIX = "exodus:interaction-send:v1:";

export function restoreComposerSubmission(
  raw: string,
  getDraft: (id: ConversationId) => ConversationDraft | undefined,
): ComposerSendState {
  const saved = decodeSubmission(JSON.parse(raw));
  const current = getDraft(saved.conversationId);
  const submittedDraft =
    saved.submittedDraft === undefined ? undefined : decodeConversationDraft(saved.submittedDraft);
  return {
    phase: "unknown",
    requestId: saved.envelope.requestId,
    submission: {
      ...saved,
      heldQueueDisposition: saved.heldQueueDisposition,
      submittedDraft:
        JSON.stringify(current) === JSON.stringify(submittedDraft) ? current : undefined,
    },
  };
}
