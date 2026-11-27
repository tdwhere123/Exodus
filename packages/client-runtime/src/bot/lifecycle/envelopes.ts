import {
  BotArchiveCommand,
  BotPermanentDeleteCommand,
  BotRestoreCommand,
  BotResumeDeletionCleanupCommand,
  type BotDeletionJobId,
} from "@exodus/contracts/bot";
import type { BotId } from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

export const makeArchiveBotEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: number | null;
  readonly botId: BotId;
  readonly successorMainBotId?: BotId | null;
}): CommandEnvelope<typeof BotArchiveCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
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
}): CommandEnvelope<typeof BotRestoreCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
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
}): CommandEnvelope<typeof BotPermanentDeleteCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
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
}): CommandEnvelope<typeof BotResumeDeletionCleanupCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: BotResumeDeletionCleanupCommand,
    payload: {
      botId: input.botId,
      ...(input.jobId === undefined ? {} : { jobId: input.jobId }),
    },
  });
