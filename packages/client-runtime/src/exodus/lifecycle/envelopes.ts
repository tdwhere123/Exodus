import type { EnvironmentAuthorizationError } from "@exodus/contracts";
import {
  type BotArchiveImpact,
  type BotArchiveImpactRequest,
  BotArchiveCommand,
  BotPermanentDeleteCommand,
  BotRestoreCommand,
  BotResumeDeletionCleanupCommand,
  type BotDeletionJobId,
  type BotDeletionJobQueryRequest,
  type BotDeletionJobQueryResponse,
  type BotId,
  type CommandEnvelope,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  type InternalFault,
  type LifecycleArchiveImpactError,
} from "@exodus/contracts/exodus";
import type * as Effect from "effect/Effect";

import { makeCommandEnvelope } from "../command.ts";

export const makeArchiveBotEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly successorMainBotId?: BotId | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: BotArchiveCommand,
    payload: {
      botId: input.botId,
      ...(input.successorMainBotId === undefined
        ? {}
        : { successorMainBotId: input.successorMainBotId }),
      ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
    },
  });

export const makeRestoreBotEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: BotRestoreCommand,
    payload: {
      botId: input.botId,
      ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
    },
  });

export const makePermanentDeleteBotEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly successorMainBotId?: BotId | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: BotPermanentDeleteCommand,
    payload: {
      botId: input.botId,
      ...(input.successorMainBotId === undefined
        ? {}
        : { successorMainBotId: input.successorMainBotId }),
      ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
    },
  });

export const makeResumeDeletionCleanupEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly jobId?: BotDeletionJobId | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: BotResumeDeletionCleanupCommand,
    payload: {
      botId: input.botId,
      ...(input.jobId === undefined ? {} : { jobId: input.jobId }),
    },
  });

export type LifecycleQueryRpcFailure =
  | LifecycleArchiveImpactError
  | EnvironmentAuthorizationError
  | InternalFault;

export interface LifecycleQueryTransport<E = LifecycleQueryRpcFailure> {
  readonly archiveImpact: (
    request: BotArchiveImpactRequest,
  ) => Effect.Effect<BotArchiveImpact, E>;
  readonly deletionJob: (
    request: BotDeletionJobQueryRequest,
  ) => Effect.Effect<BotDeletionJobQueryResponse, E>;
}

export function createLifecycleQueryInvoker<E = LifecycleQueryRpcFailure>(
  request: <Req, Res>(method: string, payload: Req) => Effect.Effect<Res, E>,
): LifecycleQueryTransport<E> {
  return {
    archiveImpact: (payload) => request(EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact, payload),
    deletionJob: (payload) => request(EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob, payload),
  };
}
