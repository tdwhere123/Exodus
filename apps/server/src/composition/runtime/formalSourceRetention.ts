import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import { associateExecutionRun } from "../../execution/binding/executionSnapshots.ts";
import { invalidatePromotedScratchBindings } from "../../access/project-grants/scratchBindingPromotion.ts";
import { EventSinkTransactionParticipants } from "../../execution/engine/commit/EventSinkParticipants.ts";
import { describeManagedAttachment } from "../../content/attachment/attachmentSources.ts";
import {
  attachmentRetentionPlans,
  updateMainUserMessageSource,
} from "../../source/reader/mainMessageSources.ts";
import { createFormalSource } from "../../source/reader/sourceStore.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { isSqlError } from "effect/sql/SqlError";

/** Keep message sources and their managed attachments in the event transaction. */
export const retainFormalSources = Effect.fn("FormalSourceRetention.retain")(function* (
  sql: SqlClient.SqlClient,
  event: OrchestrationV2DomainEvent,
) {
  yield* updateMainUserMessageSource(sql, event);
  const plans = yield* attachmentRetentionPlans(event).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  for (const plan of plans) {
    const described = yield* describeManagedAttachment(plan).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.orElseSucceed(() => Option.none()),
    );
    if (Option.isNone(described)) continue;
    yield* createFormalSource(described.value).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.ignore,
    );
  }
});

export const layerFormalSourceParticipants = Layer.effect(
  EventSinkTransactionParticipants,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    return {
      onEventApplied: Effect.fn("EventSinkTransactionParticipants.onEventApplied")(
        (sql, event) =>
          retainFormalSources(sql, event).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(ServerConfig.ServerConfig, config),
            Effect.catchIf(
              (cause) => !isSqlError(cause),
              (cause) => Effect.die(cause),
            ),
          ),
      ),
      onCommandExecutionAssociate: Effect.fn(
        "EventSinkTransactionParticipants.onCommandExecutionAssociate",
      )((sql, execution) =>
        associateExecutionRun(execution).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
      ),
      onProjectPromoted: Effect.fn("EventSinkTransactionParticipants.onProjectPromoted")(
        (sql, threadId, commandId, acceptedAt) =>
          invalidatePromotedScratchBindings(threadId, commandId, acceptedAt).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          ),
      ),
    };
  }),
);
