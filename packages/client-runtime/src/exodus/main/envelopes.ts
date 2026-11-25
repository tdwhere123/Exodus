import {
  type BotId,
  type CommandEnvelope,
  EXODUS_WS_METHODS,
  MainCancelQueuedItemCommand,
  MainCancelQueuedItemPayload,
  MainEditQueuedItemCommand,
  MainEditQueuedItemPayload,
  type MainHeldQueueDisposition,
  MainPromoteQueuedItemToSteerCommand,
  MainPromoteQueuedItemToSteerPayload,
  MainSendCommand,
  MainSendPayload,
  MainStopRunCommand,
  MainStopRunPayload,
  MainUpdateModelCommand,
  MainUpdateModelPayload,
  type PiModelSelection,
} from "@exodus/contracts/exodus";
import type {
  ChatAttachment,
  OrchestrationMessageContext,
  RunAttemptId,
  RunId,
} from "@exodus/contracts";
import * as Schema from "effect/Schema";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../../state/runtime.ts";
import { makeCommandEnvelope } from "../command.ts";

const encodeSendPayload = Schema.encodeSync(MainSendPayload);
const encodeStopRunPayload = Schema.encodeSync(MainStopRunPayload);
const encodeEditQueuedItemPayload = Schema.encodeSync(MainEditQueuedItemPayload);
const encodeCancelQueuedItemPayload = Schema.encodeSync(MainCancelQueuedItemPayload);
const encodePromoteQueuedItemToSteerPayload = Schema.encodeSync(
  MainPromoteQueuedItemToSteerPayload,
);
const encodeUpdateModelPayload = Schema.encodeSync(MainUpdateModelPayload);

export function createMainDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:main",
    tag: EXODUS_WS_METHODS.dispatchCommand,
  });
}

export const makeMainSendEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly composerContext?: OrchestrationMessageContext;
  readonly heldQueueDisposition?: MainHeldQueueDisposition;
  readonly steerTargetRunId?: RunId;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: MainSendCommand,
    payload: encodeSendPayload({
      botId: input.botId,
      text: input.text,
      ...(input.attachments === undefined ? {} : { attachments: [...input.attachments] }),
      ...(input.composerContext === undefined ? {} : { composerContext: input.composerContext }),
      ...(input.heldQueueDisposition === undefined
        ? {}
        : { heldQueueDisposition: input.heldQueueDisposition }),
      ...(input.steerTargetRunId === undefined ? {} : { steerTargetRunId: input.steerTargetRunId }),
    }) as CommandEnvelope["payload"],
  });

export const makeMainStopRunEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly runId: RunId;
  readonly runAttemptVersion: RunAttemptId;
  readonly reason?: string;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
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
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly runId: RunId;
  readonly expectedRevision: number;
  readonly text: string;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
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
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly runId: RunId;
  readonly expectedRevision: number;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: MainCancelQueuedItemCommand,
    payload: encodeCancelQueuedItemPayload({
      botId: input.botId,
      runId: input.runId,
      expectedRevision: input.expectedRevision,
    }),
  });

export const makeMainPromoteQueuedItemToSteerEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly queuedRunId: RunId;
  readonly targetRunId: RunId;
  readonly expectedRevision: number;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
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
  readonly expectedVersion: number;
  readonly botId: BotId;
  readonly defaultModel: PiModelSelection;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: MainUpdateModelCommand,
    payload: encodeUpdateModelPayload({
      botId: input.botId,
      defaultModel: input.defaultModel,
    }),
  });
