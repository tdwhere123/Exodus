import type { PersonalReadFolderRequest } from "@exodus/contracts/access";
import { EXODUS_PERSONAL_READ_FOLDER_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerConfig } from "../../../../platform/config/ServerConfig.ts";
import { ServerEnvironment } from "../../../../platform/identity/ServerEnvironmentTag.ts";
import { CommandAdmission } from "../../../../execution/binding/CommandAdmission.ts";
import type { AuthenticatedSession } from "../../../../protocol/auth/EnvironmentAuthTag.ts";
import { managePersonalReadFolders } from "../../../../conversation/segment/personal-read/personalReadFolders.ts";

export const makePersonalReadFolderHandlers = Effect.fn("ws.handlers.personalReadFolders")(
  function* (session: Effect.Effect<AuthenticatedSession | undefined>) {
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
    const server = Option.getOrUndefined(yield* Effect.serviceOption(ServerEnvironment));
    const admission = Option.getOrUndefined(yield* Effect.serviceOption(CommandAdmission));
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
    const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
    const handle = Effect.fn("ws.personalReadFolders.manage")(function* (
      input: PersonalReadFolderRequest,
    ) {
      if (!config || !server || !admission || !sql || !fs || !path) {
        return { kind: "rejected", reason: "unavailable" } as const;
      }
      return yield* managePersonalReadFolders(yield* session, input).pipe(
        Effect.provideService(ServerConfig, config),
        Effect.provideService(ServerEnvironment, server),
        Effect.provideService(CommandAdmission, admission),
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    });
    return {
      [EXODUS_PERSONAL_READ_FOLDER_METHODS.list]: ({
        botId,
      }: {
        botId: PersonalReadFolderRequest["botId"];
      }) => handle({ action: "list", botId }),
      [EXODUS_PERSONAL_READ_FOLDER_METHODS.manage]: (
        input: Exclude<PersonalReadFolderRequest, { action: "list" }>,
      ) => handle(input),
    };
  },
);
