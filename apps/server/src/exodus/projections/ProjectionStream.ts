import {
  ProjectionCursor,
  type DomainProjectionStreamItem,
  type DomainProjectionSubscribeRequest,
} from "@t3tools/contracts/exodus";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { OrchestrationEventStore } from "../../persistence/OrchestrationEventStore.ts";
import type { OrchestrationEventStoreError } from "../../persistence/Errors.ts";
import { readSnapshotPages } from "./ProjectionSnapshot.ts";

const PAGE_SIZE = 128;
type SnapshotItem = Extract<DomainProjectionStreamItem, { kind: "snapshot" }>;
type SnapshotRequired = Extract<DomainProjectionStreamItem, { kind: "snapshot_required" }>;
type PageState = { readonly sequence: number; readonly replayHead: number | null };

export const makeProjectionSubscription = Effect.fn("ExodusProjection.makeSubscription")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const events = yield* OrchestrationEventStore;
    const readBounds = Effect.gen(function* () {
      const watermark = yield* events.prunedThroughSequence;
      const latest = yield* events.latestExodusSequence;
      return { watermark, head: Math.max(watermark, latest) };
    });

    const readPage = Effect.fn("ExodusProjection.readPage")(function* (
      sequence: number,
      replayHead: number | null,
    ) {
      const { watermark, head } = yield* readBounds;
      if (sequence < watermark) return { expired: true } as const;
      const through = replayHead ?? head;
      const rows = yield* events.readExodusEventsPage({
        afterSequence: sequence,
        throughSequence: through,
        limit: PAGE_SIZE,
      });
      return { expired: false, through, rows } as const;
    });

    return ({ after }: DomainProjectionSubscribeRequest) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe first. Notifications only wake the stream; all ordering comes from SQLite.
          const { commits, streamId } = yield* events.subscribeExodusCommits;
          const cursor = (sequence: number) => ProjectionCursor.make({ streamId, sequence });
          const tail = (initial: PageState) =>
            Stream.paginate<
              PageState,
              DomainProjectionStreamItem,
              OrchestrationEventStoreError | SqlError
            >(initial, ({ sequence, replayHead }) =>
              Effect.gen(function* () {
                if (replayHead === sequence) {
                  return [
                    [{ kind: "synchronized", cursor: cursor(sequence) }],
                    Option.some({ sequence, replayHead: null }),
                  ] as const;
                }
                const page = yield* sql
                  .withTransaction(readPage(sequence, replayHead))
                  .pipe(NodeSqliteClient.readOnly);
                if (page.expired) {
                  return [
                    [{ kind: "snapshot_required", reason: "cursor_expired" }],
                    Option.none(),
                  ] as const;
                }
                const items = page.rows.map(
                  ({ sequence, event }) =>
                    ({ kind: "delta", delta: { cursor: cursor(sequence), event } }) as const,
                );
                const last = page.rows.at(-1)?.sequence ?? sequence;
                if (replayHead === null && last === sequence) yield* PubSub.take(commits);
                return [
                  items,
                  Option.some({
                    sequence: page.rows.length < PAGE_SIZE ? page.through : last,
                    replayHead,
                  }),
                ] as const;
              }),
            );

          if (after === null) {
            const snapshot = Stream.callback<
              SnapshotItem,
              SqlError | Schema.SchemaError | OrchestrationEventStoreError
            >(
              (queue) =>
                Effect.gen(function* () {
                  const last = yield* sql
                    .withTransaction(
                      Effect.gen(function* () {
                        const { head } = yield* readBounds;
                        return yield* readSnapshotPages(sql, cursor(head), PAGE_SIZE, (item) =>
                          Queue.offer(queue, item),
                        );
                      }),
                    )
                    .pipe(NodeSqliteClient.readOnly);
                  yield* Queue.offer(queue, last);
                  yield* Queue.end(queue);
                }),
              { bufferSize: 1 },
            );
            return snapshot.pipe(
              Stream.flatMap((item) => {
                if (!item.last) return Stream.succeed<DomainProjectionStreamItem>(item);
                const { sequence } = item.snapshot.cursor;
                return Stream.concat(
                  Stream.succeed(item),
                  tail({ sequence, replayHead: sequence }),
                );
              }),
            );
          }

          const { watermark, head } = yield* sql
            .withTransaction(readBounds)
            .pipe(NodeSqliteClient.readOnly);
          const reason: SnapshotRequired["reason"] | undefined =
            after.streamId !== streamId
              ? "stream_changed"
              : after.sequence < watermark
                ? "cursor_expired"
                : after.sequence > head
                  ? "gap"
                  : undefined;
          return reason === undefined
            ? tail({ sequence: after.sequence, replayHead: head })
            : Stream.succeed<DomainProjectionStreamItem>({ kind: "snapshot_required", reason });
        }),
      ).pipe(
        Stream.tapError((cause) => Effect.logError("Exodus projection subscription failed", cause)),
        Stream.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
  },
);
