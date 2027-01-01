import {
  WorkHistoryCursor,
  type WorkHistoryRequest,
  type WorkHistoryResponse,
} from "@exodus/contracts/work";
import { NonNegativeInt, WorkItemId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { ServerEnvironment } from "../../../platform/identity/ServerEnvironmentTag.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { canonicalJsonDigest } from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import { readVisibleWorkItemsByIdsInTx } from "../workReads.ts";
import { readWorkDetailForVisibleItemInTx } from "./workDetail.ts";
import { readWorkHistoryPageKeysInTx } from "./workHistoryPaging.ts";
import { readWorkHistoryBoundaryInTx } from "./workHistoryRevision.ts";

const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const CursorPayload = Schema.Struct({
  version: Schema.Literal(1),
  scopeDigest: digest,
  snapshotSequence: NonNegativeInt,
  pivot: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("id"), id: WorkItemId }),
    Schema.Struct({ kind: Schema.Literal("legacy"), digest }),
  ]),
});
type CursorPayload = typeof CursorPayload.Type;
const decodePayload = Schema.decodeUnknownOption(CursorPayload);

function decodeCursor(raw: WorkHistoryCursor) {
  try {
    const bytes = Buffer.from(raw, "base64url");
    if (bytes.toString("base64url") !== raw) return undefined;
    return Option.getOrUndefined(decodePayload(JSON.parse(bytes.toString("utf8"))));
  } catch {
    return undefined;
  }
}

const encodeCursor = (payload: CursorPayload) =>
  WorkHistoryCursor.make(Buffer.from(JSON.stringify(payload), "utf8").toString("base64url"));

/** Human-selected metadata only; each request rechecks the live scope and visible rows. */
export const readWorkHistory = Effect.fn("WorkHistory.read")(function* (
  input: WorkHistoryRequest,
  principal: VerifiedHumanPrincipal | undefined,
) {
  if (!isVerifiedHumanPrincipal(principal)) return { kind: "denied" } as const;
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  // Reuse the existing process-specific journal identity; no second cursor store.
  const streamId = yield* Effect.scoped(
    events.subscribeExodusCommits.pipe(Effect.map((s) => s.streamId)),
  );
  const scopeDigest = canonicalJsonDigest([
    environmentId,
    streamId,
    principal.sessionId,
    principal.subject,
    [...principal.scopes].sort(),
    input.filter ?? {},
    input.dispatcher,
    input.responsibleBotId ?? null,
    input.order,
    input.limit,
  ]);
  const cursor = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
  if (input.cursor !== undefined && (!cursor || cursor.scopeDigest !== scopeDigest))
    return { kind: "invalid_cursor" } as const;

  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const { head, stale } = yield* readWorkHistoryBoundaryInTx(sql, cursor?.snapshotSequence);
        if (stale) return { kind: "stale_cursor" } as const;
        const page = yield* readWorkHistoryPageKeysInTx(sql, input, cursor?.pivot);
        if (page === undefined) return { kind: "invalid_cursor" } as const;
        const rows = yield* readVisibleWorkItemsByIdsInTx(
          sql,
          page.keys.map(({ workItemId }) => workItemId),
        );
        const items = yield* Effect.forEach(rows, (row) =>
          readWorkDetailForVisibleItemInTx(sql, row),
        );
        const { keys: _, nextPivot, ...counts } = page;
        return {
          kind: "page",
          items,
          ...counts,
          asOfSequence: head,
          nextCursor:
            nextPivot === null
              ? null
              : encodeCursor({
                  version: 1,
                  scopeDigest,
                  snapshotSequence: cursor?.snapshotSequence ?? head,
                  pivot: nextPivot,
                }),
        } satisfies WorkHistoryResponse;
      }),
    )
    .pipe(NodeSqliteClient.readOnly);
});
