import {
  BotArchiveCommand,
  BotPermanentDeleteCommand,
  BotRestoreCommand,
  BotResumeDeletionCleanupCommand,
  type BotDeletionJobId,
  type BotId,
  type CommandEnvelope,
} from "@exodus/contracts/exodus";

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
