import type { ChatAttachment, OrchestrationMessageContext } from "@exodus/contracts/content";
import type {
  ProjectId,
  RunId,
  BindingId,
  ConversationId,
  EntityVersion,
  PiModelSelection,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  ForkBringBackConclusionCommand,
  ForkBringBackConclusionPayload,
  ForkClearQueueCommand,
  ForkCreateNativeCommand,
  ForkCreateNativePayload,
  ForkCreateSummaryContinuationCommand,
  ForkCreateSummaryContinuationPayload,
  ForkResumeQueueCommand,
  ForkResumeQueuePayload,
  ForkSendMessageCommand,
  ForkSendMessagePayload,
  ForkStopRunCommand,
  ForkStopRunPayload,
  ForkUpdateModelOverrideCommand,
  ForkUpdateModelOverridePayload,
  type CompactionId,
  type MainHeldQueueDisposition,
} from "@exodus/contracts/conversation";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const encodeCreateNative = Schema.encodeSync(ForkCreateNativePayload);
const encodeCreateSummaryContinuation = Schema.encodeSync(ForkCreateSummaryContinuationPayload);
const encodeUpdateModelOverride = Schema.encodeSync(ForkUpdateModelOverridePayload);
const encodeSendMessage = Schema.encodeSync(ForkSendMessagePayload);
const encodeBringBackConclusion = Schema.encodeSync(ForkBringBackConclusionPayload);
const encodeStopRun = Schema.encodeSync(ForkStopRunPayload);
const decodeQueueControl = Schema.decodeUnknownSync(ForkResumeQueuePayload);
const encodeQueueControl = Schema.encodeSync(ForkResumeQueuePayload);

type ForkQueueControlInput = {
  readonly requestId: string;
  readonly forkConversationId: ConversationId;
  readonly expectedPauseVersion: number;
};

export const makeForkStopRunEnvelope = ({
  requestId,
  forkConversationId,
  runId,
  expectedVersion,
  reason,
}: ForkStopRunPayload & { readonly requestId: string }) =>
  makeCommandEnvelope<typeof ForkStopRunCommand>({
    requestId,
    command: ForkStopRunCommand,
    payload: encodeStopRun({
      forkConversationId,
      runId,
      expectedVersion,
      ...(reason === undefined ? {} : { reason }),
    }),
  });

export const makeForkResumeQueueEnvelope = ({
  requestId,
  forkConversationId,
  expectedPauseVersion,
}: ForkQueueControlInput) =>
  makeCommandEnvelope<typeof ForkResumeQueueCommand>({
    requestId,
    command: ForkResumeQueueCommand,
    payload: encodeQueueControl(decodeQueueControl({ forkConversationId, expectedPauseVersion })),
  });

export const makeForkClearQueueEnvelope = ({
  requestId,
  forkConversationId,
  expectedPauseVersion,
}: ForkQueueControlInput) =>
  makeCommandEnvelope<typeof ForkClearQueueCommand>({
    requestId,
    command: ForkClearQueueCommand,
    payload: encodeQueueControl(decodeQueueControl({ forkConversationId, expectedPauseVersion })),
  });

export const makeCreateNativeForkEnvelope = (input: {
  readonly requestId: string;
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly originCutRunId: RunId;
  readonly targetProjectId?: ProjectId | null;
  readonly title?: string;
  readonly modelOverride?: PiModelSelection | null;
}): CommandEnvelope<typeof ForkCreateNativeCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ForkCreateNativeCommand,
    payload: encodeCreateNative({
      originConversationId: input.originConversationId,
      originBindingId: input.originBindingId,
      originCutRunId: input.originCutRunId,
      ...(input.targetProjectId === undefined ? {} : { targetProjectId: input.targetProjectId }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
    }),
  });

export const makeCreateSummaryContinuationEnvelope = (input: {
  readonly requestId: string;
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly targetProjectId: ProjectId | null;
  readonly title?: string;
  readonly modelOverride?: PiModelSelection | null;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
  readonly confirmedCompactionId?: CompactionId | null;
}): CommandEnvelope<typeof ForkCreateSummaryContinuationCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ForkCreateSummaryContinuationCommand,
    payload: encodeCreateSummaryContinuation({
      originConversationId: input.originConversationId,
      originBindingId: input.originBindingId,
      targetProjectId: input.targetProjectId,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
      ...(input.explicitSources === undefined
        ? {}
        : { explicitSources: [...input.explicitSources] }),
      ...(input.confirmedCompactionId === undefined
        ? {}
        : { confirmedCompactionId: input.confirmedCompactionId }),
    }),
  });

export const makeUpdateForkModelOverrideEnvelope = (input: {
  readonly requestId: string;
  readonly forkConversationId: ConversationId;
  readonly modelOverride: PiModelSelection | null;
  readonly expectedVersion: EntityVersion;
}): CommandEnvelope<typeof ForkUpdateModelOverrideCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ForkUpdateModelOverrideCommand,
    payload: encodeUpdateModelOverride({
      forkConversationId: input.forkConversationId,
      modelOverride: input.modelOverride,
      expectedVersion: input.expectedVersion,
    }),
  });

export const makeSendForkMessageEnvelope = (input: {
  readonly requestId: string;
  readonly forkConversationId: ConversationId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly composerContext?: OrchestrationMessageContext;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
  readonly heldQueueDisposition?: MainHeldQueueDisposition;
}): CommandEnvelope<typeof ForkSendMessageCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ForkSendMessageCommand,
    payload: encodeSendMessage({
      forkConversationId: input.forkConversationId,
      text: input.text,
      ...(input.attachments === undefined ? {} : { attachments: [...input.attachments] }),
      ...(input.composerContext === undefined ? {} : { composerContext: input.composerContext }),
      ...(input.explicitSources === undefined
        ? {}
        : { explicitSources: [...input.explicitSources] }),
      ...(input.heldQueueDisposition === undefined
        ? {}
        : { heldQueueDisposition: input.heldQueueDisposition }),
    }),
  });

export const makeBringBackForkConclusionEnvelope = (input: {
  readonly requestId: string;
  readonly forkConversationId: ConversationId;
  readonly citedSource: SourceRevisionRef;
  readonly note?: string;
}): CommandEnvelope<typeof ForkBringBackConclusionCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ForkBringBackConclusionCommand,
    payload: encodeBringBackConclusion({
      forkConversationId: input.forkConversationId,
      citedSource: input.citedSource,
      ...(input.note === undefined ? {} : { note: input.note }),
    }),
  });
