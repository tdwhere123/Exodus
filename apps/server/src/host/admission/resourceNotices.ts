import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DomainEvents from "../../platform/sqlite/DomainEvents.ts";
import type { PhysicalResourceOperationalNoticeKind } from "@exodus/contracts/host";
const PersistedNoticePayload = Schema.fromJsonString(
  Schema.Struct({
    sequence: Schema.Number,
    runId: Schema.optionalKey(Schema.String),
    operationId: Schema.String,
    phase: Schema.String,
    reason: Schema.String,
  }),
);
export const decodePersistedNotice = Schema.decodeUnknownOption(PersistedNoticePayload);
export type AdmissionNotice = typeof PersistedNoticePayload.Type & {
  readonly occurredAt: number;
  readonly runId: string;
};
const encodeAdmissionNotice = Schema.encodeEffect(PersistedNoticePayload);
export function mapOperationalNoticeKind(
  reason: string,
  phase: string,
): PhysicalResourceOperationalNoticeKind | null {
  if (phase === "cleanup_unknown") return "cleanup_unknown_quarantined";
  switch (reason) {
    case "pressure":
    case "pressure_threshold":
      return "pressure_threshold";
    case "confirmed_oom":
    case "oom_confirmed":
      return "oom_confirmed";
    case "wait_entry":
    case "wait_entered":
      return "wait_entered";
    case "wait_recovered":
      return "wait_recovered";
    case "workspace_conflict":
      return "workspace_conflict";
    default:
      return null;
  }
}

export const recordOperationalNotices = Effect.fn("PhysicalResourceAdmission.observeNotices")(
  function* (
    epoch: string,
    snapshots: Stream.Stream<{ readonly notices: readonly AdmissionNotice[] }>,
  ) {
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    if (sql !== undefined) {
      let written = 0;
      yield* snapshots.pipe(
        Stream.runForEach(
          Effect.fn("PhysicalResourceAdmission.recordNotices")(function* (value) {
            const pending = value.notices.filter((item) => item.sequence > written);
            if (pending.length === 0) return;
            const at = DateTime.formatIso(yield* DateTime.now);
            yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  yield* DomainEvents.appendHostResourceNotices(
                    sql,
                    yield* Effect.forEach(pending, (notice) =>
                      encodeAdmissionNotice(notice).pipe(
                        Effect.map((payloadJson) => ({
                          eventId: epoch + ":" + notice.sequence,
                          streamId: epoch,
                          streamVersion: notice.sequence,
                          occurredAt: DateTime.formatIso(DateTime.makeUnsafe(notice.occurredAt)),
                          payloadJson,
                        })),
                      ),
                    ),
                  );
                  yield* DomainEvents.pruneHostResourceNotices(sql, at);
                }),
              )
              .pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    written = pending[pending.length - 1]!.sequence;
                  }),
                ),
                Effect.catch((cause) =>
                  Effect.logError("Could not record resource admission notices", cause),
                ),
              );
          }),
        ),
        Effect.forkScoped,
      );
    }
  },
);
