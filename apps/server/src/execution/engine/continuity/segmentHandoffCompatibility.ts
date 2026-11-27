import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../access/disclosure/SourceAuthorization.ts";
import type { getExodusTurnServices } from "../../context/turnSession.ts";
import type { ContextHandoffPort } from "./ContextHandoffPort.ts";

// Remove when the conversation layer provides ContextHandoffPort in production and test layers.
export const loadSegmentHandoffCompatibility = Effect.fnUntraced(function* (
  services: Effect.Success<ReturnType<typeof getExodusTurnServices>>,
) {
  const { authorization, sql, fileSystem, path } = services;
  if (authorization === undefined || sql === undefined) return undefined;
  const { prepareSegmentHandoffDelivery } = yield* Effect.promise(
    () => import("../../../conversation/handoff/handoffService.ts"),
  );
  const { reserveHandoffDelivery, settleHandoffDelivery } = yield* Effect.promise(
    () => import("../../../conversation/handoff/handoffEvidence.ts"),
  );

  return {
    forTurn: ({ snapshot, threadId, runId }) => {
      type PreparedHandoff = Effect.Success<
        ReturnType<typeof prepareSegmentHandoffDelivery>
      >["handoffs"][number];
      let handoffs: ReadonlyArray<PreparedHandoff> = [];
      const references = Effect.gen(function* () {
        const caller = yield* authorization.readLiveCallerByThread(threadId);
        if (
          caller?.bindingId !== snapshot.bindingId ||
          (caller.kind !== "bot_main" && caller.kind !== "bot_fork")
        ) {
          return [];
        }
        let deliver = prepareSegmentHandoffDelivery(caller, runId, snapshot).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(SourceAuthorization, authorization),
        );
        if (fileSystem !== undefined) {
          deliver = deliver.pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
        }
        if (path !== undefined) {
          deliver = deliver.pipe(Effect.provideService(Path.Path, path));
        }
        const prepared = yield* deliver;
        handoffs = prepared.handoffs;
        return prepared.references;
      });

      return {
        prepareReferences: references,
        reserve: (assemblyId: string) =>
          Effect.suspend(() =>
            reserveHandoffDelivery(snapshot.bindingId, runId, assemblyId, handoffs),
          ).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        settle: Effect.suspend(() => settleHandoffDelivery(runId, handoffs)).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        ),
      };
    },
  } satisfies ContextHandoffPort["Service"];
});
