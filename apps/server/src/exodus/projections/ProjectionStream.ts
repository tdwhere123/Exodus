import {
  ProjectionCursor,
  type DomainProjectionStreamItem,
  type DomainProjectionSubscribeRequest,
} from "@t3tools/contracts/exodus";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { OrchestrationEventStore } from "../../persistence/OrchestrationEventStore.ts";
import type { OrchestrationEventStoreError } from "../../persistence/Errors.ts";
import { rpcInitialItems } from "../../rpcInitialItems.ts";
import { readSnapshot } from "./ProjectionSnapshot.ts";

const PAGE_SIZE = 128;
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
    const readInitial = Effect.fn("ExodusProjection.readInitial")(function* (
      after: ProjectionCursor | null,
      streamId: string,
    ) {
      const { watermark, head } = yield* readBounds;
      if (after === null) {
        const snapshot = yield* readSnapshot(
          sql,
          ProjectionCursor.make({ streamId, sequence: head }),
        );
        return { head, sequence: head, items: [{ kind: "snapshot", snapshot }] } as const;
      }
      const reason: SnapshotRequired["reason"] | undefined =
        after.streamId !== streamId
          ? "stream_changed"
          : after.sequence < watermark
            ? "cursor_expired"
            : after.sequence > head
              ? "gap"
              : undefined;
      return reason === undefined
        ? ({ head, sequence: after.sequence, items: [] } as const)
        : ({ reason } as const);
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

    return (request: DomainProjectionSubscribeRequest) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe first. Notifications only wake the stream; all ordering comes from SQLite.
          const { commits, streamId } = yield* events.subscribeExodusCommits;
          const cursor = (sequence: number) => ProjectionCursor.make({ streamId, sequence });
          const initial = yield* sql
            .withTransaction(readInitial(request.after, streamId))
            .pipe(NodeSqliteClient.readOnly);
          if ("reason" in initial) {
            return Stream.succeed<DomainProjectionStreamItem>({
              kind: "snapshot_required",
              reason: initial.reason,
            });
          }

          const tail = Stream.paginate<
            PageState,
            DomainProjectionStreamItem,
            OrchestrationEventStoreError | SqlError
          >({ sequence: initial.sequence, replayHead: initial.head }, ({ sequence, replayHead }) =>
            Effect.gen(function* () {
              if (replayHead === sequence) {
                return [
                  [{ kind: "synchronized", cursor: cursor(sequence) }],
                  Option.some({
                    sequence,
                    replayHead: null,
                  }),
                ] as const;
              }
              const page = yield* sql
                .withTransaction(readPage(sequence, replayHead))
                .pipe(NodeSqliteClient.readOnly);
              if (page.expired)
                return [
                  [{ kind: "snapshot_required", reason: "cursor_expired" }],
                  Option.none(),
                ] as const;

              const items = page.rows.map(
                ({ sequence, event }) =>
                  ({
                    kind: "delta",
                    delta: { cursor: cursor(sequence), event },
                  }) as const,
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
          return Stream.concat(rpcInitialItems(initial.items), tail);
        }),
      ).pipe(Stream.mapError(() => ({ _tag: "internal_fault" }) as const));
  },
);
