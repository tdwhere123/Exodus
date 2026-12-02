import { describe, expect, it } from "@effect/vitest";
import { BotId } from "@exodus/contracts/protocol/identity";
import {
  BotArchiveCommand,
  BotDeletionJobId,
  BotPermanentDeleteCommand,
  BotRestoreCommand,
  BotResumeDeletionCleanupCommand,
} from "@exodus/contracts/bot";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Schema from "effect/Schema";

import {
  makeArchiveBotEnvelope,
  makePermanentDeleteBotEnvelope,
  makeRestoreBotEnvelope,
  makeResumeDeletionCleanupEnvelope,
} from "../../../src/bot/lifecycle/envelopes.ts";

const bot1Id = BotId.make("bot-1");
const bot2Id = BotId.make("bot-2");
const job1Id = BotDeletionJobId.make("job-1");

const decodeEnvelope = Schema.decodeSync(CommandEnvelope);

describe("Bot lifecycle client-runtime projections", () => {
  it("builds valid lifecycle command envelopes", () => {
    const envelopes = [
      makeArchiveBotEnvelope({
        requestId: "req-archive",
        expectedVersion: 1,
        botId: bot1Id,
        successorMainBotId: bot2Id,
      }),
      makeRestoreBotEnvelope({
        requestId: "req-restore",
        expectedVersion: 2,
        botId: bot1Id,
      }),
      makePermanentDeleteBotEnvelope({
        requestId: "req-delete",
        expectedVersion: 2,
        botId: bot1Id,
      }),
      makeResumeDeletionCleanupEnvelope({
        requestId: "req-resume",
        botId: bot1Id,
        jobId: job1Id,
      }),
    ];

    expect(envelopes.map((item) => item.command)).toEqual([
      BotArchiveCommand,
      BotRestoreCommand,
      BotPermanentDeleteCommand,
      BotResumeDeletionCleanupCommand,
    ]);
    for (const envelope of envelopes) {
      expect(decodeEnvelope(envelope)).toEqual(envelope);
    }
  });
});
