import type { ServerProvider } from "@exodus/contracts/host";
import {
  ProjectionCursor,
  type DomainProjectionStreamItem,
  type DomainProjectionSubscribeRequest,
} from "@exodus/contracts/protocol/projection";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import type { OrchestrationEventStoreError } from "../../../platform/sqlite/Errors.ts";
import * as ProviderRegistry from "../../../execution/provider/registry/ProviderRegistry.ts";
import {
  createBotReadinessDeltaTracker,
  type BotReadinessDeltaTracker,
} from "../../../bot/readiness/BotReadinessDeltaTracker.ts";
import { readSnapshotPages } from "./ProjectionSnapshot.ts";
import { readVisibleAutomationReportIdsInTx } from "./ProjectionSnapshotPages.ts";

const PROJECTION_STREAM_PAGE_SIZE = 128;
type SnapshotItem = Extract<DomainProjectionStreamItem, { kind: "snapshot" }>;
type SnapshotRequired = Extract<DomainProjectionStreamItem, { kind: "snapshot_required" }>;
type ReplayCursorState = { readonly sequence: number; readonly replayHead: number | null };
type StreamWakeupSignal =
  | { readonly kind: "commit" }
  | { readonly kind: "providers"; readonly providers: ReadonlyArray<ServerProvider> };

const readProviderChangesStream = (
  registry: ProviderRegistry.ProviderRegistry["Service"] | undefined,
): Stream.Stream<ReadonlyArray<ServerProvider>> => {
  if (registry === undefined) return Stream.empty;
  // Partial ProviderRegistry mocks in unrelated tests implement getProviders without streamChanges.
  try {
    return registry.streamChanges ?? Stream.empty;
  } catch {
    return Stream.empty;
  }
};

const readInitialProviders = Effect.fn("ExodusProjection.readInitialProviders")(function* (
  registry: ProviderRegistry.ProviderRegistry["Service"] | undefined,
) {
  if (registry === undefined) return [] as ReadonlyArray<ServerProvider>;
  const getter = yield* Effect.try({
    try: () => registry.getProviders,
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
  return getter === undefined ? ([] as ReadonlyArray<ServerProvider>) : yield* getter;
});

const openStreamWakeups = Effect.fn("ExodusProjection.openWakeups")(function* (
  commits: PubSub.Subscription<void>,
  providerChanges: Stream.Stream<ReadonlyArray<ServerProvider>>,
) {
  const wakeups = yield* Queue.unbounded<StreamWakeupSignal>();
  yield* Effect.forever(
    PubSub.take(commits).pipe(Effect.andThen(Queue.offer(wakeups, { kind: "commit" }))),
  ).pipe(Effect.forkScoped);
  yield* Stream.runForEach(providerChanges, (providers) =>
    Queue.offer(wakeups, { kind: "providers", providers }),
  ).pipe(Effect.forkScoped);
  return wakeups;
});

// Hot wakeup drain inside the stream pagination loop; per-tick spans duplicate stream tracing.
const waitAndDrainWakeups = Effect.fnUntraced(function* (wakeups: Queue.Queue<StreamWakeupSignal>) {
  const first = yield* Queue.take(wakeups);
  const rest = yield* Queue.clear(wakeups).pipe(
    Effect.orElseSucceed((): ReadonlyArray<StreamWakeupSignal> => []),
  );
  let latestProviders: ReadonlyArray<ServerProvider> | undefined;
  for (const signal of [first, ...rest]) {
    if (signal.kind === "providers") latestProviders = signal.providers;
  }
  return latestProviders;
});

// Tiny helper already enclosed by traced page/snapshot read boundaries.
const readStreamBoundsInTx = Effect.fnUntraced(function* (
  events: OrchestrationEventStore["Service"],
) {
  const watermark = yield* events.prunedThroughSequence;
  const latest = yield* events.latestExodusSequence;
  return { watermark, head: Math.max(watermark, latest) };
});

const createReplayTailStream = (deps: {
  readonly sql: SqlClient.SqlClient;
  readonly events: OrchestrationEventStore["Service"];
  readonly wakeups: Queue.Queue<StreamWakeupSignal>;
  readonly makeCursor: (sequence: number) => ProjectionCursor;
  readonly readinessTracker: BotReadinessDeltaTracker;
  readonly initialProviders: ReadonlyArray<ServerProvider>;
}) => {
  let currentProviders = deps.initialProviders;
  let pendingProviders: ReadonlyArray<ServerProvider> | undefined;

  const readEventLogPage = Effect.fn("ExodusProjection.readEventLogPage")(function* (
    sequence: number,
    replayHead: number | null,
  ) {
    const { watermark, head } = yield* readStreamBoundsInTx(deps.events);
    if (sequence < watermark) return { expired: true } as const;
    const through = replayHead ?? head;
    const rows = yield* deps.events.readExodusEventsPage({
      afterSequence: sequence,
      throughSequence: through,
      limit: PROJECTION_STREAM_PAGE_SIZE,
    });
    return { expired: false, through, rows } as const;
  });

  // Stream.paginate hot step; inner readEventLogPage carries the span boundary.
  const advanceTailStep = Effect.fnUntraced(function* (state: ReplayCursorState) {
    const { sequence, replayHead } = state;
    if (replayHead === sequence) {
      const readinessDeltas = yield* deps.sql
        .withTransaction(
          deps.readinessTracker.reconcileOnResumeInTx(deps.sql, sequence, currentProviders),
        )
        .pipe(NodeSqliteClient.readOnly);
      const resumeItems: Array<DomainProjectionStreamItem> = [
        ...readinessDeltas.map((delta): DomainProjectionStreamItem => ({ kind: "delta", delta })),
        { kind: "synchronized", cursor: deps.makeCursor(sequence) },
      ];
      return [resumeItems, Option.some({ sequence, replayHead: null })] as const;
    }

    const step = yield* deps.sql
      .withTransaction(
        Effect.gen(function* () {
          const page = yield* readEventLogPage(sequence, replayHead);
          if (page.expired) return page;
          const reportIds = page.rows.flatMap(({ event: { change } }) =>
            change.kind === "upsert" && change.entity.entity === "automation_report"
              ? [change.entity.value.reportId]
              : [],
          );
          const visibleReportIds =
            reportIds.length === 0
              ? undefined
              : yield* readVisibleAutomationReportIdsInTx(deps.sql, reportIds);
          const items: Array<DomainProjectionStreamItem> = [];
          for (const { sequence: rowSequence, event } of page.rows) {
            const change = event.change;
            if (
              change.kind === "upsert" &&
              change.entity.entity === "automation_report" &&
              visibleReportIds?.has(change.entity.value.reportId) !== true
            ) {
              continue;
            }
            items.push({
              kind: "delta",
              delta: { cursor: deps.makeCursor(rowSequence), event },
            });
            const readinessDeltas = yield* deps.readinessTracker.projectEventInTx(
              deps.sql,
              rowSequence,
              event,
              currentProviders,
              replayHead !== null,
            );
            for (const delta of readinessDeltas) items.push({ kind: "delta", delta });
          }
          const lastSequence = page.rows.at(-1)?.sequence ?? sequence;
          const nextSequence =
            page.rows.length < PROJECTION_STREAM_PAGE_SIZE ? page.through : lastSequence;
          if (replayHead === null && pendingProviders !== undefined) {
            currentProviders = pendingProviders;
            pendingProviders = undefined;
            const providerDeltas = yield* deps.readinessTracker.reconcileProviders(
              nextSequence,
              currentProviders,
            );
            for (const delta of providerDeltas) items.push({ kind: "delta", delta });
          }
          return {
            expired: false as const,
            nextSequence,
            items,
            hasMore: page.rows.length === PROJECTION_STREAM_PAGE_SIZE && nextSequence < page.through,
          };
        }),
      )
      .pipe(NodeSqliteClient.readOnly);

    if (step.expired) {
      return [
        [{ kind: "snapshot_required", reason: "cursor_expired" }],
        Option.none(),
      ] as const;
    }
    if (replayHead === null && step.items.length === 0 && !step.hasMore) {
      const updatedProviders = yield* waitAndDrainWakeups(deps.wakeups);
      if (updatedProviders !== undefined) pendingProviders = updatedProviders;
    }
    return [
      step.items,
      Option.some({ sequence: step.nextSequence, replayHead }),
    ] as const;
  });

  return (initial: ReplayCursorState) =>
    Stream.paginate<
      ReplayCursorState,
      DomainProjectionStreamItem,
      OrchestrationEventStoreError | SqlError | Schema.SchemaError
    >(initial, advanceTailStep);
};

const createInitialSnapshotStream = (deps: {
  readonly sql: SqlClient.SqlClient;
  readonly events: OrchestrationEventStore["Service"];
  readonly makeCursor: (sequence: number) => ProjectionCursor;
  readonly readinessTracker: BotReadinessDeltaTracker;
  readonly providers: ReadonlyArray<ServerProvider>;
}) =>
  Stream.callback<SnapshotItem, SqlError | Schema.SchemaError | OrchestrationEventStoreError>(
    (queue) =>
      Effect.gen(function* () {
        const finalSnapshotPage = yield* deps.sql
          .withTransaction(
            Effect.gen(function* () {
              const { head } = yield* readStreamBoundsInTx(deps.events);
              yield* deps.readinessTracker.seedFromDatabaseInTx(deps.sql, head, deps.providers);
              return yield* readSnapshotPages(
                deps.sql,
                deps.makeCursor(head),
                PROJECTION_STREAM_PAGE_SIZE,
                (item) => Queue.offer(queue, item),
              );
            }),
          )
          .pipe(NodeSqliteClient.readOnly);
        yield* Queue.offer(queue, finalSnapshotPage);
        yield* Queue.end(queue);
      }),
    { bufferSize: 1 },
  );

export const makeProjectionSubscription = Effect.fn("ExodusProjection.makeSubscription")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const events = yield* OrchestrationEventStore;

    return ({ after }: DomainProjectionSubscribeRequest) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading bounds so neither SQLite commits nor provider changes drop across snapshot boundary.
          const { commits, streamId } = yield* events.subscribeExodusCommits;
          const registry = Option.getOrUndefined(
            yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
          );
          const wakeups = yield* openStreamWakeups(commits, readProviderChangesStream(registry));
          const initialProviders = yield* readInitialProviders(registry);
          const readinessTracker = createBotReadinessDeltaTracker(streamId, events);
          const makeCursor = (sequence: number) => ProjectionCursor.make({ streamId, sequence });
          const tailEventStream = createReplayTailStream({
            sql,
            events,
            wakeups,
            makeCursor,
            readinessTracker,
            initialProviders,
          });

          if (after === null) {
            return createInitialSnapshotStream({
              sql,
              events,
              makeCursor,
              readinessTracker,
              providers: initialProviders,
            }).pipe(
              Stream.flatMap((item) => {
                if (!item.last) return Stream.succeed<DomainProjectionStreamItem>(item);
                const { sequence } = item.snapshot.cursor;
                return Stream.concat(
                  Stream.succeed(item),
                  tailEventStream({ sequence, replayHead: sequence }),
                );
              }),
            );
          }

          const { watermark, head } = yield* sql
            .withTransaction(readStreamBoundsInTx(events))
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
            ? tailEventStream({ sequence: after.sequence, replayHead: head })
            : Stream.succeed<DomainProjectionStreamItem>({ kind: "snapshot_required", reason });
        }),
      ).pipe(
        Stream.tapError((cause) => Effect.logError("Exodus projection subscription failed", cause)),
        Stream.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
  },
);
