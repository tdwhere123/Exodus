import type {
  IsoDateTime,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  BotId,
  DeliveryId,
  EntityVersion,
  PiModelSelection,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  AnswerWorkRuntimeRequestPayload,
  CancelWorkPayload,
  MarkWorkDeliveryUiDeliveredPayload,
  MarkWorkDeliveryUserViewedPayload,
  RetryWorkPayload,
  StartWorkerPayload,
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkRetryCommand,
  WorkStartWorkerCommand,
  type WorkOrigin,
  type WorkRuntimeRequestResponse,
} from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { SkillId, ToolId } from "@exodus/contracts/execution";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const encodeStartWorkerPayload = Schema.encodeSync(StartWorkerPayload);
const encodeCancelWorkPayload = Schema.encodeSync(CancelWorkPayload);
const encodeRetryWorkPayload = Schema.encodeSync(RetryWorkPayload);
const encodeMarkUiDeliveredPayload = Schema.encodeSync(MarkWorkDeliveryUiDeliveredPayload);
const encodeMarkUserViewedPayload = Schema.encodeSync(MarkWorkDeliveryUserViewedPayload);
const encodeAnswerRuntimeRequestPayload = Schema.encodeSync(AnswerWorkRuntimeRequestPayload);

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
}): CommandEnvelope<typeof WorkStartWorkerCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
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
    }),
  });

export const makeCancelWorkEnvelope = (input: {
  readonly requestId: string;
  readonly workItemId: WorkItemId;
  readonly expectedVersion: EntityVersion;
}): CommandEnvelope<typeof WorkCancelCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: WorkCancelCommand,
    payload: encodeCancelWorkPayload({
      workItemId: input.workItemId,
      expectedVersion: input.expectedVersion,
    }),
  });

export const makeRetryWorkEnvelope = (input: {
  readonly requestId: string;
  readonly workItemId: WorkItemId;
  readonly expectedVersion: EntityVersion;
  readonly prompt?: string;
  readonly modelSelection?: PiModelSelection;
}): CommandEnvelope<typeof WorkRetryCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: WorkRetryCommand,
    payload: encodeRetryWorkPayload({
      workItemId: input.workItemId,
      expectedVersion: input.expectedVersion,
      ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
    }),
  });

export const makeMarkWorkUiDeliveredEnvelope = (input: {
  readonly requestId: string;
  readonly deliveryId: DeliveryId;
  readonly expectedVersion?: EntityVersion | null;
  readonly deliveredAt?: IsoDateTime;
}): CommandEnvelope<typeof WorkMarkUiDeliveredCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: WorkMarkUiDeliveredCommand,
    payload: encodeMarkUiDeliveredPayload({
      deliveryId: input.deliveryId,
      ...(input.expectedVersion === undefined || input.expectedVersion === null
        ? {}
        : { expectedVersion: input.expectedVersion }),
      ...(input.deliveredAt === undefined ? {} : { deliveredAt: input.deliveredAt }),
    }),
  });

export const makeMarkWorkUserViewedEnvelope = (input: {
  readonly requestId: string;
  readonly deliveryId: DeliveryId;
  readonly expectedVersion?: EntityVersion | null;
  readonly viewedAt?: IsoDateTime;
}): CommandEnvelope<typeof WorkMarkUserViewedCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: WorkMarkUserViewedCommand,
    payload: encodeMarkUserViewedPayload({
      deliveryId: input.deliveryId,
      ...(input.expectedVersion === undefined || input.expectedVersion === null
        ? {}
        : { expectedVersion: input.expectedVersion }),
      ...(input.viewedAt === undefined ? {} : { viewedAt: input.viewedAt }),
    }),
  });

export const makeAnswerWorkRuntimeRequestEnvelope = (input: {
  readonly requestId: string;
  readonly workItemId: WorkItemId;
  readonly attemptId: WorkAttemptId;
  readonly childThreadId: ThreadId;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly response: WorkRuntimeRequestResponse;
}): CommandEnvelope<typeof WorkAnswerRuntimeRequestCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: WorkAnswerRuntimeRequestCommand,
    payload: encodeAnswerRuntimeRequestPayload({
      workItemId: input.workItemId,
      attemptId: input.attemptId,
      childThreadId: input.childThreadId,
      runtimeRequestId: input.runtimeRequestId,
      response: input.response,
    }),
  });
