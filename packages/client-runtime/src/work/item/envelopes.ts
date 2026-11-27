import type {
  IsoDateTime,
  RuntimeRequestId,
  ThreadId,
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
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkRetryCommand,
  type RuntimeRequestAnswerActor,
  type WorkRuntimeRequestResponse,
} from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const encodeCancelWorkPayload = Schema.encodeSync(CancelWorkPayload);
const encodeRetryWorkPayload = Schema.encodeSync(RetryWorkPayload);
const encodeMarkUiDeliveredPayload = Schema.encodeSync(MarkWorkDeliveryUiDeliveredPayload);
const encodeMarkUserViewedPayload = Schema.encodeSync(MarkWorkDeliveryUserViewedPayload);
const encodeAnswerRuntimeRequestPayload = Schema.encodeSync(AnswerWorkRuntimeRequestPayload);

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
  readonly answeredBy?: RuntimeRequestAnswerActor | null;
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
      ...(input.answeredBy === undefined ? {} : { answeredBy: input.answeredBy }),
    }),
  });
