import type {
  InboxNotificationArchiveListRequest,
  InboxNotificationSetArchivedRequest,
} from "@exodus/contracts/observation";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import { EXODUS_INBOX_NOTIFICATION_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type { AuthenticatedSession } from "../../../protocol/auth/EnvironmentAuthTag.ts";
import {
  listInboxNotificationArchive,
  setInboxNotificationArchived,
} from "../../../observation/awareness/inboxNotificationArchive.ts";
import { ServerConfig } from "../../../platform/config/ServerConfig.ts";

const unavailable = { kind: "unavailable" } as const;
const internalFault: InternalFault = { _tag: "internal_fault" };

export const makeInboxNotificationArchiveHandlers = Effect.fn(
  "ws.handlers.inboxNotificationArchive",
)(function* (verifiedSession: Effect.Effect<AuthenticatedSession | undefined>) {
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  return {
    [EXODUS_INBOX_NOTIFICATION_METHODS.list]: Effect.fn(
      "ws.handlers.inboxNotificationArchive.list",
    )(function* (input: InboxNotificationArchiveListRequest) {
      if (config === undefined || sql === undefined) return unavailable;
      return yield* listInboxNotificationArchive(config, yield* verifiedSession, input).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => internalFault),
      );
    }),
    [EXODUS_INBOX_NOTIFICATION_METHODS.setArchived]: Effect.fn(
      "ws.handlers.inboxNotificationArchive.setArchived",
    )(function* (input: InboxNotificationSetArchivedRequest) {
      if (config === undefined || sql === undefined) return unavailable;
      return yield* setInboxNotificationArchived(config, yield* verifiedSession, input).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => internalFault),
      );
    }),
  };
});
