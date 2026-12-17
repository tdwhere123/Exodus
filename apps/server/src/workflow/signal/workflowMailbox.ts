import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export type SignalAddress =
  | { readonly runId: string; readonly wait: string }
  | { readonly workflow: string; readonly channel: string };

interface SignalMail {
  readonly signalId: string;
  readonly address: SignalAddress;
  readonly valueJson: string;
  readonly expiresAt: string;
}

const now = Effect.map(DateTime.now, DateTime.formatIso);
const SIGNAL_IDS_KEPT = Duration.days(7);
export const idsKeptUntil = (at: DateTime.Utc) =>
  DateTime.formatIso(DateTime.addDuration(at, SIGNAL_IDS_KEPT));
const encodeSignal = Schema.encodeSync(Schema.fromJsonString(Schema.Json));
const decodeMail = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
type MailRow = { ordinal: number | bigint; signalId: string; valueJson: string; expiresAt: string };
// A tuple, so no name or key can be read as part of the other.
const mailAddress = (address: SignalAddress) =>
  JSON.stringify(
    "runId" in address
      ? ["run", address.runId, address.wait]
      : ["key", address.workflow, address.channel],
  );

/** The SQLite mailbox belongs to the workflow store; only the caller's codec decides a match. */
export function workflowMailbox(
  sql: SqlClient.SqlClient,
  onDelivery: (runId: string, name: string, woke: Schema.Json, at: string) => Effect.Effect<void>,
) {
  return {
    signalSeen: Effect.fn("WorkflowStore.signalSeen")(function* (signalId: string) {
      const at = yield* now;
      return (
        (yield* sql`SELECT 1 FROM workflow_signals WHERE signal_id = ${signalId} AND kept_until > ${at}`)
          .length > 0
      );
    }, Effect.orDie),
    mailPut: Effect.fn("WorkflowStore.mailPut")(function* (mail: SignalMail) {
      const at = yield* now;
      yield* sql.withTransaction(
        Effect.andThen(
          sql`DELETE FROM workflow_mail WHERE signal_id = ${mail.signalId} AND expires_at <= ${at}`,
          sql`
          INSERT INTO workflow_mail (signal_id, address, value_json, expires_at)
          VALUES (${mail.signalId}, ${mailAddress(mail.address)}, ${mail.valueJson}, ${mail.expiresAt})
          ON CONFLICT (signal_id) DO NOTHING
        `,
        ),
      );
    }, Effect.orDie),
    mailBatch: Effect.fn("WorkflowStore.mailBatch")(function* (
      address: SignalAddress,
      after: number | bigint = 0,
    ) {
      const at = yield* now;
      return yield* sql<MailRow>`
        SELECT rowid AS ordinal, signal_id AS signalId, value_json AS valueJson, expires_at AS expiresAt FROM workflow_mail
        WHERE address = ${mailAddress(address)} AND rowid > ${after} AND expires_at > ${at}
        ORDER BY rowid LIMIT 64
      `;
    }, Effect.orDie),
    mailDelete: Effect.fn("WorkflowStore.mailDelete")(function* (
      signalId: string,
      expiresAt: string,
    ) {
      yield* sql`DELETE FROM workflow_mail WHERE signal_id = ${signalId} AND expires_at = ${expiresAt}`;
    }, Effect.orDie),
    mailDeliver: Effect.fn("WorkflowStore.mailDeliver")(function* (
      signalId: string,
      runId: string,
      name: string,
      woke: Schema.Json,
      expectedExpiry?: string,
    ) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const current = yield* DateTime.now;
            const at = DateTime.formatIso(current);
            // A kept copy of an id that already woke a wait straight is spent: it is dropped, so
            // it wakes no second wait and is not offered again.
            const seen = yield* sql`
              SELECT 1 FROM workflow_signals WHERE signal_id = ${signalId} AND kept_until > ${at}
            `;
            if (seen.length > 0) {
              yield* sql`DELETE FROM workflow_mail WHERE signal_id = ${signalId}`;
              return "gone" as const;
            }
            const claimed = yield* sql`
              UPDATE workflow_waits SET signalled_at = ${at}, woke_json = ${encodeSignal(woke)}
              WHERE run_id = ${runId} AND name = ${name} AND signalled_at IS NULL
              RETURNING name
            `;
            if (claimed.length === 0) return "claimed" as const;
            const taken = yield* sql<{ expires_at: string }>`
              DELETE FROM workflow_mail WHERE signal_id = ${signalId} AND expires_at > ${at}
                AND (${expectedExpiry ?? null} IS NULL OR expires_at = ${expectedExpiry ?? null})
              RETURNING expires_at
            `;
            // Failing undoes the claim: the wait stays open for a signal that is still there.
            const copy = taken[0];
            if (copy === undefined) return yield* Effect.fail("gone" as const);
            const keep = idsKeptUntil(current);
            const receipt = yield* sql`
              INSERT INTO workflow_signals (signal_id, kept_until)
              VALUES (${signalId}, ${copy.expires_at > keep ? copy.expires_at : keep})
              ON CONFLICT (signal_id) DO UPDATE SET kept_until = excluded.kept_until
                WHERE workflow_signals.kept_until <= ${at}
              RETURNING signal_id
            `;
            // Delivered straight in the meantime: undone, and the next look drops the copy above.
            if (receipt.length === 0) return yield* Effect.fail("gone" as const);
            yield* onDelivery(runId, name, woke, at);
            return "delivered" as const;
          }),
        )
        .pipe(
          Effect.catchIf(
            (error) => error === "gone",
            () => Effect.succeed("gone" as const),
          ),
        );
    }, Effect.orDie),
    mailExpire: Effect.gen(function* () {
      const at = yield* DateTime.now;
      yield* sql`DELETE FROM workflow_mail WHERE expires_at <= ${DateTime.formatIso(at)}`;
      yield* sql`DELETE FROM workflow_signals WHERE kept_until <= ${DateTime.formatIso(at)}`;
    }).pipe(Effect.orDie),
  };
}

export const claimBufferedSignal = Effect.fn("Workflows.claimBufferedSignal")(function* (
  store: Pick<ReturnType<typeof workflowMailbox>, "mailBatch" | "mailDelete" | "mailDeliver">,
  addresses: ReadonlyArray<SignalAddress>,
  runId: string,
  name: string,
  fits: (value: Schema.Json) => Effect.Effect<Result.Result<unknown, unknown>>,
) {
  for (const address of addresses) {
    let after: number | bigint = 0;
    while (true) {
      const page: ReadonlyArray<MailRow> = yield* store.mailBatch(address, after);
      if (page.length === 0) break;
      for (const early of page) {
        after = early.ordinal;
        const value = yield* decodeMail(early.valueJson).pipe(Effect.orDie);
        if (Result.isFailure(yield* fits(value))) {
          // A channel signal may still fit the next waiter; a named wait has no other recipient.
          if ("runId" in address) yield* store.mailDelete(early.signalId, early.expiresAt);
          continue;
        }
        const woke = { expired: false, value };
        const outcome = yield* store.mailDeliver(
          early.signalId,
          runId,
          name,
          woke,
          early.expiresAt,
        );
        if (outcome === "gone") continue;
        return outcome === "delivered" ? woke : undefined;
      }
    }
  }
  return undefined;
});
