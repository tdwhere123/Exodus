import type { ForkConclusionSourceReadRequest } from "@exodus/contracts/conversation";
import { Revision, SourceId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { openHumanBodyReader } from "../../source/reader/UnifiedSourceReader.ts";

/** Only a recorded conclusion can select a source; the client cannot substitute its ID or revision. */
export const readForkConclusionSource = Effect.fn("ForkConclusionSource.read")(function* (
  principal: VerifiedHumanPrincipal,
  input: ForkConclusionSourceReadRequest,
) {
  if (!isVerifiedHumanPrincipal(principal)) return { kind: "unauthorized" } as const;
  const sql = yield* SqlClient.SqlClient;
  const [record] = yield* sql<{ readonly sourceId: string; readonly revision: number }>`
    SELECT cited_source_id AS sourceId, cited_source_revision AS revision
    FROM exodus_fork_bring_backs WHERE bring_back_id = ${input.bringBackId}
  `.pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const));
  if (!record) return { kind: "not_found" } as const;
  const reader = yield* openHumanBodyReader(principal);
  return yield* reader.read({
    sourceRef: SourceId.make(record.sourceId),
    revision: Revision.make(record.revision),
    cursor: input.cursor,
    limit: input.limit,
  });
});
