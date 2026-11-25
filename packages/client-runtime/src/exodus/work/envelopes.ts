import type { IsoDateTime, ProjectId, RunId, RuntimeRequestId, ThreadId } from "@exodus/contracts";
import {
  AnswerWorkRuntimeRequestPayload,
  type BotId,
  CancelWorkPayload,
  type CommandEnvelope,
  type DeliveryId,
  EXODUS_WS_METHODS,
  type EntityVersion,
  MarkWorkDeliveryUiDeliveredPayload,
  MarkWorkDeliveryUserViewedPayload,
  type PiModelSelection,
  RetryWorkPayload,
  type SkillId,
  type SourceRevisionRef,
  StartWorkerPayload,
  type ToolId,
  WorkAnswerRuntimeRequestCommand,
  type WorkAttemptId,
  WorkCancelCommand,
  type WorkItemId,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  type WorkOrigin,
  WorkRetryCommand,
  type WorkRuntimeRequestResponse,
  WorkStartWorkerCommand,
} from "@exodus/contracts/exodus";
import * as Schema from "effect/Schema";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../../state/runtime.ts";
import { makeCommandEnvelope } from "../command.ts";

const encodeStartWorkerPayload = Schema.encodeSync(StartWorkerPayload);
const encodeCancelWorkPayload = Schema.encodeSync(CancelWorkPayload);
const encodeRetryWorkPayload = Schema.encodeSync(RetryWorkPayload);
const encodeMarkUiDeliveredPayload = Schema.encodeSync(MarkWorkDeliveryUiDeliveredPayload);
const encodeMarkUserViewedPayload = Schema.encodeSync(MarkWorkDeliveryUserViewedPayload);
const encodeAnswerRuntimeRequestPayload = Schema.encodeSync(AnswerWorkRuntimeRequestPayload);

export function createWorkDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:work",
    tag: EXODUS_WS_METHODS.dispatchCommand,
  });
}

export const makeStartWorkerEnvelope = (input: {
  readonly requestId: string;
  readonly origin: WorkOrigin;
  readonly responsibleBotId: BotId;
  readonly projectId: ProjectId | null;
  readonly goal: string;
  readonly completionCondition: string;
  readonly prompt: string;
  readonly title?: string | null;
  readonly modelSelection?: PiModelSelection;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
  readonly allowedToolIds?: ReadonlyArray<ToolId>;
  readonly allowedSkillIds?: ReadonlyArray<SkillId>;
  readonly grantProjectAccessOnConfirm?: boolean;
  readonly parentRunId?: RunId | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: null,
    command: WorkStartWorkerCommand,
    payload: encodeStartWorkerPayload({
      origin: input.origin,
      responsibleBotId: input.responsibleBotId,
      projectId: input.projectId,
      goal: input.goal,
      completionCondition: input.completionCondition,
      prompt: input.prompt,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      ...(input.explicitSources === undefined
        ? {}
        : { explicitSources: [...input.explicitSources] }),
      ...(input.allowedToolIds === undefined ? {} : { allowedToolIds: [...input.allowedToolIds] }),
      ...(input.allowedSkillIds === undefined
        ? {}
        : { allowedSkillIds: [...input.allowedSkillIds] }),
      ...(input.grantProjectAccessOnConfirm === undefined
        ? {}
        : { grantProjectAccessOnConfirm: input.grantProjectAccessOnConfirm }),
      ...(input.parentRunId === undefined ? {} : { parentRunId: input.parentRunId }),
    }) as CommandEnvelope["payload"],
  });

export const makeCancelWorkEnvelope = (input: {
  readonly requestId: string;
  readonly workItemId: WorkItemId;
  readonly expectedVersion: EntityVersion;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: WorkCancelCommand,
    payload: encodeCancelWorkPayload({
      workItemId: input.workItemId,
      expectedVersion: input.expectedVersion,
    }) as CommandEnvelope["payload"],
  });

export const makeRetryWorkEnvelope = (input: {
  readonly requestId: string;
  readonly workItemId: WorkItemId;
  readonly expectedVersion: EntityVersion;
  readonly prompt?: string;
  readonly modelSelection?: PiModelSelection;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: WorkRetryCommand,
    payload: encodeRetryWorkPayload({
      workItemId: input.workItemId,
      expectedVersion: input.expectedVersion,
      ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
    }) as CommandEnvelope["payload"],
  });

export const makeMarkWorkUiDeliveredEnvelope = (input: {
  readonly requestId: string;
  readonly deliveryId: DeliveryId;
  readonly expectedVersion?: EntityVersion | null;
  readonly deliveredAt?: IsoDateTime;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: WorkMarkUiDeliveredCommand,
    payload: encodeMarkUiDeliveredPayload({
      deliveryId: input.deliveryId,
      ...(input.expectedVersion === undefined || input.expectedVersion === null
        ? {}
        : { expectedVersion: input.expectedVersion }),
      ...(input.deliveredAt === undefined ? {} : { deliveredAt: input.deliveredAt }),
    }) as CommandEnvelope["payload"],
  });

export const makeMarkWorkUserViewedEnvelope = (input: {
  readonly requestId: string;
  readonly deliveryId: DeliveryId;
  readonly expectedVersion?: EntityVersion | null;
  readonly viewedAt?: IsoDateTime;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: WorkMarkUserViewedCommand,
    payload: encodeMarkUserViewedPayload({
      deliveryId: input.deliveryId,
      ...(input.expectedVersion === undefined || input.expectedVersion === null
        ? {}
        : { expectedVersion: input.expectedVersion }),
      ...(input.viewedAt === undefined ? {} : { viewedAt: input.viewedAt }),
    }) as CommandEnvelope["payload"],
  });

export const makeAnswerWorkRuntimeRequestEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: EntityVersion | null;
  readonly workItemId: WorkItemId;
  readonly attemptId: WorkAttemptId;
  readonly childThreadId: ThreadId;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly response: WorkRuntimeRequestResponse;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: WorkAnswerRuntimeRequestCommand,
    payload: encodeAnswerRuntimeRequestPayload({
      workItemId: input.workItemId,
      attemptId: input.attemptId,
      childThreadId: input.childThreadId,
      runtimeRequestId: input.runtimeRequestId,
      response: input.response,
      actor: "user",
    }) as CommandEnvelope["payload"],
  });
