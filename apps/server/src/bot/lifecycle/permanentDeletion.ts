import { BotDeletionJobId } from "@exodus/contracts/bot";
import type { BotId, EntityVersion } from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { cancelPendingProjectGrantRequestsForBotInTx } from "../../access/project-grants/projectGrantRequestStore.ts";
import { readBotById } from "../identity/botStore.ts";
import {
  BotArchiveBlockedError,
  BotLifecycleTargetError,
  bindingChange,
  botChange,
  buildArchiveImpact,
  checkBotExpectedVersion,
  resolveArchiveSuccessor,
} from "./archiveLifecycle.ts";
import {
  insertDeletionJobInTx,
  invalidateBotBindingsInTx,
  listDeletionStepsForJobInTx,
  promoteSuccessorMainBotInTx,
  readDeletionJobInTx,
  revokeDeletionGrantsInTx,
  setDeletionBarrierInTx,
} from "./lifecycleStore.ts";
import { BotLifecycleParticipants } from "./botLifecycleParticipants.ts";

/** @public Lifecycle admission persists the returned projection changes with its command receipt. */
export const establishDeletionBarrierInTx = Effect.fn("ExodusLifecycle.establishDeletionBarrier")(
  function* (input: {
    readonly botId: BotId;
    readonly successorMainBotId?: BotId | null;
    readonly expectedVersion?: EntityVersion | null;
  }) {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const bot = yield* readBotById(input.botId);
        if (bot === undefined) {
          return yield* new BotLifecycleTargetError({
            botId: input.botId,
            reason: "bot_not_found",
          });
        }
        if (bot.deletionBarrierAt !== null) {
          const job = yield* readDeletionJobInTx({ botId: bot.botId });
          if (job === undefined)
            return yield* Effect.die("Bot deletion barrier has no durable job");
          return {
            result: { job, steps: yield* listDeletionStepsForJobInTx(job.jobId) },
            changes: [],
          };
        }
        yield* checkBotExpectedVersion(input.expectedVersion, bot.version);
        const impact = yield* buildArchiveImpact(bot);
        const successor = yield* resolveArchiveSuccessor(
          bot,
          impact.isSoleActiveBot,
          input.successorMainBotId,
        );
        const blockers = impact.blockers.filter(
          (blocker) =>
            blocker.kind === "room_coordinator_assigned" ||
            (blocker.kind === "main_bot_successor_required" && successor === undefined),
        );
        if (blockers.length > 0) {
          return yield* new BotArchiveBlockedError({ botId: bot.botId, blockers, impact });
        }

        const now = DateTime.formatIso(yield* DateTime.now);
        const deletingBot = yield* setDeletionBarrierInTx(bot.botId, now);
        const changes: Array<DomainProjectionChange> = [botChange(deletingBot)];
        if (successor !== undefined) {
          const promoted = yield* promoteSuccessorMainBotInTx(successor.botId, now);
          if (promoted === undefined) {
            return yield* new BotLifecycleTargetError({
              botId: successor.botId,
              reason: "invalid_main_successor",
            });
          }
          changes.push(botChange(promoted));
        }
        const bindings = yield* invalidateBotBindingsInTx(bot.botId, "bot_deleted", now);
        changes.push(...bindings.map(bindingChange));
        for (const value of yield* revokeDeletionGrantsInTx(bot.botId, now)) {
          changes.push({ kind: "upsert", entity: { entity: "grant", value } });
        }
        const participants = yield* BotLifecycleParticipants;
        const workChanges = yield* participants.onDeleteInTx.cancelDeletionWork(bot.botId, now);
        const grantRequestChanges = yield* cancelPendingProjectGrantRequestsForBotInTx(
          bot.botId,
          "Bot deleted",
          now,
        );
        changes.push(...workChanges, ...grantRequestChanges);
        const job = yield* insertDeletionJobInTx(
          BotDeletionJobId.make(uuidV4Unsafe()),
          bot.botId,
          now,
        );
        return { result: { job, steps: yield* listDeletionStepsForJobInTx(job.jobId) }, changes };
      }),
    );
  },
);
