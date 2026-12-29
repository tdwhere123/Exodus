import type { ObservationRuleId } from "@exodus/contracts/protocol/identity";
import type { SourceRef } from "@exodus/contracts/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceReadPrincipal } from "../../access/disclosure/SourceAuthorization.ts";
import { openSourceReader } from "../../source/reader/SourceReader.ts";
import { readUnifiedBodyPage } from "../../source/reader/UnifiedSourceReader.ts";

export const readObservationEventBody = Effect.fn("ObservationSourceReader.readBody")(function* (
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
) {
  const page = yield* readUnifiedBodyPage(source, range).pipe(NodeSqliteClient.readOnly);
  if (page.kind === "digest_mismatch" || page.kind === "deleted") {
    return { kind: "revision_mismatch" } as const;
  }
  return page;
});

export const openObservationSourceReader = Effect.fn("ObservationSourceReader.open")(function* (
  caller: SourceReadPrincipal,
  ruleId?: ObservationRuleId,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* openSourceReader({
    caller,
    ...(ruleId === undefined ? {} : { ruleId }),
    readBodyPage: (source, range) =>
      readObservationEventBody(source, range).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
  });
});
