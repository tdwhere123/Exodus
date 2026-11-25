import type { ChatAttachment, ProjectId, RunId } from "@exodus/contracts";
import {
  type BindingId,
  type CommandEnvelope,
  type CompactionId,
  type ConversationId,
  type EntityVersion,
  EXODUS_WS_METHODS,
  ForkBringBackConclusionCommand,
  ForkBringBackConclusionPayload,
  ForkCreateNativeCommand,
  ForkCreateNativePayload,
  ForkCreateSummaryContinuationCommand,
  ForkCreateSummaryContinuationPayload,
  ForkSendMessageCommand,
  ForkSendMessagePayload,
  ForkUpdateModelOverrideCommand,
  ForkUpdateModelOverridePayload,
  type MainHeldQueueDisposition,
  type PiModelSelection,
  type SourceRevisionRef,
} from "@exodus/contracts/exodus";
import * as Schema from "effect/Schema";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../../state/runtime.ts";
import { makeCommandEnvelope } from "../command.ts";

const encodeCreateNative = Schema.encodeSync(ForkCreateNativePayload);
const encodeCreateSummaryContinuation = Schema.encodeSync(ForkCreateSummaryContinuationPayload);
const encodeUpdateModelOverride = Schema.encodeSync(ForkUpdateModelOverridePayload);
const encodeSendMessage = Schema.encodeSync(ForkSendMessagePayload);
const encodeBringBackConclusion = Schema.encodeSync(ForkBringBackConclusionPayload);

export function createForkDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:fork",
    tag: EXODUS_WS_METHODS.dispatchCommand,
  });
}

export const makeCreateNativeForkEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: EntityVersion | null;
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly originCutRunId: RunId;
  readonly targetProjectId?: ProjectId | null;
  readonly title?: string;
  readonly modelOverride?: PiModelSelection | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: ForkCreateNativeCommand,
    payload: encodeCreateNative({
      originConversationId: input.originConversationId,
      originBindingId: input.originBindingId,
      originCutRunId: input.originCutRunId,
      ...(input.targetProjectId === undefined ? {} : { targetProjectId: input.targetProjectId }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
    }) as CommandEnvelope["payload"],
  });

export const makeCreateSummaryContinuationEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: EntityVersion | null;
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly targetProjectId: ProjectId | null;
  readonly title?: string;
  readonly modelOverride?: PiModelSelection | null;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
  readonly confirmedCompactionId?: CompactionId | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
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
    }) as CommandEnvelope["payload"],
  });

export const makeUpdateForkModelOverrideEnvelope = (input: {
  readonly requestId: string;
  readonly forkConversationId: ConversationId;
  readonly modelOverride: PiModelSelection | null;
  readonly expectedVersion: EntityVersion;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: ForkUpdateModelOverrideCommand,
    payload: encodeUpdateModelOverride({
      forkConversationId: input.forkConversationId,
      modelOverride: input.modelOverride,
      expectedVersion: input.expectedVersion,
    }) as CommandEnvelope["payload"],
  });

export const makeSendForkMessageEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: EntityVersion | null;
  readonly forkConversationId: ConversationId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
  readonly heldQueueDisposition?: MainHeldQueueDisposition;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: ForkSendMessageCommand,
    payload: encodeSendMessage({
      forkConversationId: input.forkConversationId,
      text: input.text,
      ...(input.attachments === undefined ? {} : { attachments: [...input.attachments] }),
      ...(input.explicitSources === undefined
        ? {}
        : { explicitSources: [...input.explicitSources] }),
      ...(input.heldQueueDisposition === undefined
        ? {}
        : { heldQueueDisposition: input.heldQueueDisposition }),
    }) as CommandEnvelope["payload"],
  });

export const makeBringBackForkConclusionEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: EntityVersion | null;
  readonly forkConversationId: ConversationId;
  readonly citedSource: SourceRevisionRef;
  readonly note?: string;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: ForkBringBackConclusionCommand,
    payload: encodeBringBackConclusion({
      forkConversationId: input.forkConversationId,
      citedSource: input.citedSource,
      ...(input.note === undefined ? {} : { note: input.note }),
    }) as CommandEnvelope["payload"],
  });
