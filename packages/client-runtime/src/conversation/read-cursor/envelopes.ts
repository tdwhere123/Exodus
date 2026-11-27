import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import {
  ConversationMarkAllReadCommand,
  ConversationMarkReadCommand,
  type ConversationReadAnchor,
} from "@exodus/contracts/conversation";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

export const makeConversationMarkReadEnvelope = (input: {
  readonly requestId: string;
  readonly conversationId: ConversationId;
  readonly anchor: ConversationReadAnchor;
  readonly deviceSource?: string | null;
}): CommandEnvelope<typeof ConversationMarkReadCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ConversationMarkReadCommand,
    payload: {
      conversationId: input.conversationId,
      anchor: input.anchor,
      ...(input.deviceSource === undefined ? {} : { deviceSource: input.deviceSource }),
    },
  });

export const makeConversationMarkAllReadEnvelope = (input: {
  readonly requestId: string;
  readonly conversationId?: ConversationId | null;
  readonly deviceSource?: string | null;
}): CommandEnvelope<typeof ConversationMarkAllReadCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ConversationMarkAllReadCommand,
    payload: {
      ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      ...(input.deviceSource === undefined ? {} : { deviceSource: input.deviceSource }),
    },
  });
