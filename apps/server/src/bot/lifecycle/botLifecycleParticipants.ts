import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type {
  BotId,
  IsoDateTime,
  ObservationRuleId,
  ObservationSubscriptionId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

export interface BotObservationDependencies {
  readonly subscriptions: ReadonlyArray<{
    readonly subscriptionId: ObservationSubscriptionId;
    readonly status: "active";
  }>;
  readonly rules: ReadonlyArray<{
    readonly ruleId: ObservationRuleId;
    readonly status: "active";
  }>;
}

export interface BotLifecycleParticipantsShape {
  readonly onArchiveInTx: {
    readonly inspectObservationDependencies: (
      botId: BotId,
    ) => Effect.Effect<BotObservationDependencies, SqlError, SqlClient.SqlClient>;
    readonly pauseObservationRules: (
      botId: BotId,
    ) => Effect.Effect<void, SqlError, SqlClient.SqlClient>;
  };
  readonly onDeleteInTx: {
    readonly cleanupObservations: (
      botId: BotId,
    ) => Effect.Effect<void, SqlError, SqlClient.SqlClient>;
    readonly cleanupScheduledTasks: (
      threadIds: ReadonlyArray<ThreadId>,
      now: string,
    ) => Effect.Effect<void, SqlError, SqlClient.SqlClient>;
    readonly cancelDeletionWork: (
      botId: BotId,
      now: IsoDateTime,
    ) => Effect.Effect<ReadonlyArray<DomainProjectionChange>, SqlError, SqlClient.SqlClient>;
  };
  readonly onDeleteResources: {
    readonly resolveSessionDirectories: (
      baseDir: string,
      path: Pick<Path.Path, "join">,
    ) => ReadonlyArray<string>;
  };
}

export const defaultBotLifecycleParticipants: BotLifecycleParticipantsShape = {
  onArchiveInTx: {
    inspectObservationDependencies: () => Effect.succeed({ subscriptions: [], rules: [] }),
    pauseObservationRules: () => Effect.void,
  },
  onDeleteInTx: {
    cleanupObservations: () => Effect.void,
    cleanupScheduledTasks: () => Effect.void,
    cancelDeletionWork: () => Effect.succeed([]),
  },
  onDeleteResources: {
    resolveSessionDirectories: () => [],
  },
};

export class BotLifecycleParticipants extends Context.Reference<BotLifecycleParticipantsShape>(
  "@exodus/server/bot/lifecycle/botLifecycleParticipants",
  { defaultValue: () => defaultBotLifecycleParticipants },
) {}
