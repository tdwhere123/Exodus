import type { EditorDisclosure } from "@exodus/contracts/observation";
import type {
  BotId,
  PiModelSelection,
  RunAttemptId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  MainCancelQueuedItemCommand,
  MainCancelQueuedItemPayload,
  MainClearQueueCommand,
  MainClearQueuePayload,
  MainEditQueuedItemCommand,
  MainEditQueuedItemPayload,
  MainPromoteQueuedItemToSteerCommand,
  MainPromoteQueuedItemToSteerPayload,
  MainResumeQueueCommand,
  MainResumeQueuePayload,
  MainSendCommand,
  MainSendPayload,
  MainStopRunCommand,
  MainStopRunPayload,
  MainUpdateModelCommand,
  MainUpdateModelPayload,
  type MainHeldQueueDisposition,
} from "@exodus/contracts/conversation";
import type { ChatAttachment, OrchestrationMessageContext } from "@exodus/contracts/content";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const encodeSendPayload = Schema.encodeSync(MainSendPayload);
const encodeStopRunPayload = Schema.encodeSync(MainStopRunPayload);
const encodeEditQueuedItemPayload = Schema.encodeSync(MainEditQueuedItemPayload);
const encodeCancelQueuedItemPayload = Schema.encodeSync(MainCancelQueuedItemPayload);
const encodePromoteQueuedItemToSteerPayload = Schema.encodeSync(
  MainPromoteQueuedItemToSteerPayload,
);
const encodeUpdateModelPayload = Schema.encodeSync(MainUpdateModelPayload);
const decodeResumeQueuePayload = Schema.decodeUnknownSync(MainResumeQueuePayload);
const encodeResumeQueuePayload = Schema.encodeSync(MainResumeQueuePayload);
const decodeClearQueuePayload = Schema.decodeUnknownSync(MainClearQueuePayload);
const encodeClearQueuePayload = Schema.encodeSync(MainClearQueuePayload);

type MainQueueControlInput = {
  readonly requestId: string;
  readonly botId: BotId;
  readonly expectedPauseVersion: number;
};

export const makeMainResumeQueueEnvelope = ({
  requestId,
  botId,
  expectedPauseVersion,
}: MainQueueControlInput) =>
  makeCommandEnvelope<typeof MainResumeQueueCommand>({
    requestId,
    command: MainResumeQueueCommand,
    payload: encodeResumeQueuePayload(decodeResumeQueuePayload({ botId, expectedPauseVersion })),
  });

export const makeMainClearQueueEnvelope = ({
  requestId,
  botId,
  expectedPauseVersion,
}: MainQueueControlInput) =>
  makeCommandEnvelope<typeof MainClearQueueCommand>({
    requestId,
    command: MainClearQueueCommand,
    payload: encodeClearQueuePayload(decodeClearQueuePayload({ botId, expectedPauseVersion })),
  });

export const makeMainSendEnvelope = (input: {
  readonly matterId?: string | null;
  readonly matterWork?: NonNullable<MainSendPayload["matterWork"]>;
  readonly publicFeedRequest?: NonNullable<MainSendPayload["publicFeedRequest"]>;
  readonly editorDisclosure?: EditorDisclosure;
  readonly documentDraft?: true;
  readonly fileTaskReview?: true;
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly composerContext?: OrchestrationMessageContext;
  readonly heldQueueDisposition?: MainHeldQueueDisposition;
  readonly steerTargetRunId?: RunId;
}): CommandEnvelope<typeof MainSendCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: MainSendCommand,
    payload: encodeSendPayload({
      ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
      ...(input.matterWork === undefined ? {} : { matterWork: input.matterWork }),
      ...(input.publicFeedRequest === undefined
        ? {}
        : { publicFeedRequest: input.publicFeedRequest }),
      ...(input.editorDisclosure === undefined ? {} : { editorDisclosure: input.editorDisclosure }),
      ...(input.documentDraft ? { documentDraft: true as const } : {}),
      ...(input.fileTaskReview ? { fileTaskReview: true as const } : {}),
      botId: input.botId,
      text: input.text,
      ...(input.attachments === undefined ? {} : { attachments: [...input.attachments] }),
      ...(input.composerContext === undefined ? {} : { composerContext: input.composerContext }),
      ...(input.heldQueueDisposition === undefined
        ? {}
        : { heldQueueDisposition: input.heldQueueDisposition }),
      ...(input.steerTargetRunId === undefined ? {} : { steerTargetRunId: input.steerTargetRunId }),
    }),
  });

export const makeMainStopRunEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly runId: RunId;
  readonly runAttemptVersion: RunAttemptId;
  readonly reason?: string;
}): CommandEnvelope<typeof MainStopRunCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: MainStopRunCommand,
    payload: encodeStopRunPayload({
      botId: input.botId,
      runId: input.runId,
      expectedVersion: input.runAttemptVersion,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    }),
  });

export const makeMainEditQueuedItemEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly runId: RunId;
  readonly expectedRevision: number;
  readonly text: string;
}): CommandEnvelope<typeof MainEditQueuedItemCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: MainEditQueuedItemCommand,
    payload: encodeEditQueuedItemPayload({
      botId: input.botId,
      runId: input.runId,
      expectedRevision: input.expectedRevision,
      text: input.text,
    }),
  });

export const makeMainCancelQueuedItemEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly runId: RunId;
  readonly expectedRevision: number;
}): CommandEnvelope<typeof MainCancelQueuedItemCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: MainCancelQueuedItemCommand,
    payload: encodeCancelQueuedItemPayload({
      botId: input.botId,
      runId: input.runId,
      expectedRevision: input.expectedRevision,
    }),
  });

export const makeMainPromoteQueuedItemToSteerEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly queuedRunId: RunId;
  readonly targetRunId: RunId;
  readonly expectedRevision: number;
}): CommandEnvelope<typeof MainPromoteQueuedItemToSteerCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: MainPromoteQueuedItemToSteerCommand,
    payload: encodePromoteQueuedItemToSteerPayload({
      botId: input.botId,
      queuedRunId: input.queuedRunId,
      targetRunId: input.targetRunId,
      expectedRevision: input.expectedRevision,
    }),
  });

export const makeMainUpdateModelEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly defaultModel: PiModelSelection;
}): CommandEnvelope<typeof MainUpdateModelCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: MainUpdateModelCommand,
    payload: encodeUpdateModelPayload({
      botId: input.botId,
      defaultModel: input.defaultModel,
    }),
  });
