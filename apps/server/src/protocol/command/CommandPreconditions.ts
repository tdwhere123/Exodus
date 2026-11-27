import type { BotId } from "@exodus/contracts/protocol/identity";
import type { CommandError } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const requireExpectedVersion = Effect.fn(
  "ExodusCommandPreconditions.requireExpectedVersion",
)(function* (expectedVersion: number | null, actualVersion: number) {
  if (expectedVersion !== null && expectedVersion !== actualVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion,
      actualVersion,
    } satisfies CommandError);
  }
});

export const requireActiveBot = Effect.fn("ExodusCommandPreconditions.requireActiveBot")(function* (
  botId: BotId,
  expectedVersion: number | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const [bot] = yield* sql<{ readonly version: number }>`
    SELECT version FROM exodus_bots
    WHERE bot_id = ${botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
  `;
  if (bot === undefined) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  yield* requireExpectedVersion(expectedVersion, bot.version);
});
