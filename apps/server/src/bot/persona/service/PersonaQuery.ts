import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { PersonaCurrentQueryRequest, PersonaHistoryQueryRequest } from "@exodus/contracts/bot";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { PersonaDocuments } from "../storage/PersonaDocuments.ts";

const asFault = () =>
  Effect.logError("Exodus persona query failed").pipe(
    Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const satisfies InternalFault)),
  );

export const makePersonaQuery = Effect.fn("ExodusPersonaQuery.make")(function* (
  documents: PersonaDocuments["Service"],
) {
  const sql = yield* SqlClient.SqlClient;

  const current = Effect.fn("ExodusPersonaQuery.current")(function* (
    request: PersonaCurrentQueryRequest,
  ) {
    return yield* "selector" in request
      ? documents.readDocument(request.selector)
      : documents.readBotDocuments(request.botId);
  });

  const history = Effect.fn("ExodusPersonaQuery.history")(function* (
    request: PersonaHistoryQueryRequest,
  ) {
    return yield* documents.readHistory(request.selector, request);
  });

  type ReadFailure =
    | Effect.Error<ReturnType<PersonaDocuments["Service"]["readDocument"]>>
    | InternalFault;
  const run = <A>(
    effect: Effect.Effect<A, ReadFailure, SqlClient.SqlClient>,
    needsBaseline: boolean,
  ) =>
    (needsBaseline ? documents.ensurePublicBaseline() : Effect.void).pipe(
      Effect.andThen(sql.withTransaction(effect).pipe(NodeSqliteClient.readOnly)),
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catchIf((error) => error._tag !== "PersonaIntegrityError", asFault),
    );

  return {
    current: (request: PersonaCurrentQueryRequest) =>
      run(current(request), "botId" in request || request.selector.kind === "public_baseline"),
    history: (request: PersonaHistoryQueryRequest) =>
      run(history(request), request.selector.kind === "public_baseline"),
  };
});
