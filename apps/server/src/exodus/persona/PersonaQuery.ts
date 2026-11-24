import {
  type InternalFault,
  type PersonaCurrentQueryRequest,
  type PersonaHistoryQueryRequest,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { PersonaDocuments } from "./PersonaDocuments.ts";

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
    if (request.selector !== undefined) {
      return yield* documents.readDocument(request.selector);
    }
    if (request.botId !== undefined) {
      return yield* documents.readBotDocuments(request.botId);
    }
    return yield* Effect.fail({ _tag: "internal_fault" } as const satisfies InternalFault);
  });

  const history = Effect.fn("ExodusPersonaQuery.history")(function* (
    request: PersonaHistoryQueryRequest,
  ) {
    return yield* documents.readHistory(request.selector);
  });

  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    sql
      .withTransaction(effect)
      .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.catch(asFault));

  return {
    current: (request: PersonaCurrentQueryRequest) => run(current(request)),
    history: (request: PersonaHistoryQueryRequest) => run(history(request)),
  };
});
