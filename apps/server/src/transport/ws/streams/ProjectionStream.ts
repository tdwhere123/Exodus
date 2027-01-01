import type { ServerProvider } from "@exodus/contracts/host";
import {
  ProjectionCursor,
  type DomainProjectionDelta,
  type DomainProjectionStreamItem,
  type DomainProjectionChange,
  type DomainProjectionSubscribeRequest,
} from "@exodus/contracts/protocol/projection";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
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
import { readSnapshotPages } from "../../../protocol/projection/ProjectionSnapshot.ts";
import { readQueueNeutralBindingDeltaInTx } from "../../../protocol/projection/ExecutionQueueProjection.ts";
import { readMainQueueDeltaInTx } from "../../../protocol/projection/MainQueueProjection.ts";
import { readVisibleAutomationReportIdsInTx } from "../../../protocol/projection/ProjectionSnapshotPages.ts";
import { evaluateBotModelReadiness } from "../../../bot/readiness/botModelReadiness.ts";
import { readManagedSkillPackages } from "../../../host/settings/managedSkillPackages.ts";
import { readForkSnapshotBatchInTx } from "../../../conversation/fork/forkStore.ts";
import { readConversationReadStatesPageInTx } from "../../../conversation/read-cursor/readCursorQuery.ts";
import {
  readWorkAttemptProjectionPageInTx,
  readWorkItemPageInTx,
  readHotWorkDeliveryPageInTx,
} from "../../../work/item/workReads.ts";

import { createProjectionWorkScope, needsWorkSnapshotInTx } from "./projectionWorkScope.ts";

const PROJECTION_STREAM_PAGE_SIZE = 128;
type SnapshotItem = Extract<DomainProjectionStreamItem, { kind: "snapshot" }>;
type SnapshotRequired = Extract<DomainProjectionStreamItem, { kind: "snapshot_required" }>;
type ReplayCursorState = { readonly sequence: number; readonly replayHead: number | null };
type WaitForWakeup = Effect.Effect<ReadonlyArray<ServerProvider> | undefined, never>;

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
  // SQLite is authoritative for ordered commits; one pending hint is enough to reread it.
  const wakeups = yield* Queue.dropping<void>(1);
  const latestProviders = yield* Ref.make<ReadonlyArray<ServerProvider> | undefined>(undefined);
  const signal = Queue.offer(wakeups, undefined);
  yield* Effect.forever(PubSub.take(commits).pipe(Effect.andThen(signal))).pipe(Effect.forkScoped);
  yield* Stream.runForEach(providerChanges, (providers) =>
    Ref.set(latestProviders, providers).pipe(Effect.andThen(signal)),
  ).pipe(Effect.forkScoped({ startImmediately: true }));

  // Store before signaling and take the token before clearing. A commit cannot overwrite
  // a provider-only update, and a subsequent provider update either joins this read or wakes us again.
  return Queue.take(wakeups).pipe(Effect.andThen(Ref.getAndSet(latestProviders, undefined)));
});

// Tiny helper already enclosed by traced page/snapshot read boundaries.
const readStreamBoundsInTx = Effect.fnUntraced(function* (
  events: OrchestrationEventStore["Service"],
) {
  const watermark = yield* events.prunedThroughSequence;
  const latest = yield* events.latestExodusSequence;
  return { watermark, head: Math.max(watermark, latest) };
});

const readEventLogPage = Effect.fn("ExodusProjection.readEventLogPage")(function* (
  events: OrchestrationEventStore["Service"],
  sequence: number,
  replayHead: number | null,
) {
  const { watermark, head } = yield* readStreamBoundsInTx(events);
  if (sequence < watermark) return { expired: true } as const;
  const through = replayHead ?? head;
  const rows = yield* events.readExodusEventsPage({
    afterSequence: sequence,
    throughSequence: through,
    limit: PROJECTION_STREAM_PAGE_SIZE,
  });
  return { expired: false, through, rows } as const;
});

function changesQueueBinding(change: DomainProjectionChange) {
  const key =
    change.kind === "upsert" ? change.entity : change.kind === "remove" ? change.key : null;
  return key?.entity === "binding" || key?.entity === "current_binding";
}

// Keep one existing journal event/cursor. Only an exact Main transition carries
// the bounded authoritative queue; all other visibility changes resynchronize.
const projectBindingEventInTx = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  event: DomainProjectionDelta["event"],
  cursor: ProjectionCursor,
) {
  if (event.change.kind !== "upsert") return undefined;
  if (event.change.entity.entity === "current_binding") {
    const mainQueue = yield* readMainQueueDeltaInTx(sql, event, cursor.sequence).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (!mainQueue) return undefined;
    return {
      kind: "main_queue_delta",
      delta: { cursor, event },
      ...mainQueue,
    } satisfies DomainProjectionStreamItem;
  }
  if (event.change.entity.entity !== "binding") return undefined;
  const binding = yield* readQueueNeutralBindingDeltaInTx(sql, event.change.entity.value);
  if (binding === undefined) return undefined;
  return {
    kind: "delta",
    delta: {
      cursor,
      event: {
        ...event,
        change: { kind: "upsert", entity: { entity: "binding", value: binding } },
      },
    },
  } satisfies DomainProjectionStreamItem;
});

const reportIdsFromEvents = (
  rows: ReadonlyArray<{ readonly event: { readonly change: DomainProjectionChange } }>,
) =>
  rows.flatMap(({ event: { change } }) =>
    change.kind === "upsert" && change.entity.entity === "automation_report"
      ? [change.entity.value.reportId]
      : [],
  );

const createReplayTailStream = (deps: {
  readonly sql: SqlClient.SqlClient;
  readonly events: OrchestrationEventStore["Service"];
  readonly waitForWakeup: WaitForWakeup;
  readonly makeCursor: (sequence: number) => ProjectionCursor;
  readonly readinessTracker: BotReadinessDeltaTracker;
  readonly initialProviders: ReadonlyArray<ServerProvider>;
  readonly workScope: ReturnType<typeof createProjectionWorkScope>;
}) => {
  let currentProviders = deps.initialProviders;
  let pendingProviders: ReadonlyArray<ServerProvider> | undefined;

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
          const page = yield* readEventLogPage(deps.events, sequence, replayHead);
          if (page.expired) return page;
          const reportIds = reportIdsFromEvents(page.rows);
          const visibleReportIds =
            reportIds.length === 0
              ? undefined
              : yield* readVisibleAutomationReportIdsInTx(deps.sql, reportIds);
          const items: Array<DomainProjectionStreamItem> = [];
          for (const { sequence: rowSequence, event } of page.rows) {
            const cursor = deps.makeCursor(rowSequence);
            const change = event.change;
            const needsFreshWork = yield* needsWorkSnapshotInTx(deps.sql, deps.workScope, change);
            const projected = needsFreshWork
              ? undefined
              : changesQueueBinding(change)
                ? yield* projectBindingEventInTx(deps.sql, event, cursor)
                : ({ kind: "delta", delta: { cursor, event } } as const);
            if (projected === undefined) {
              // Never acknowledge this cursor before the replacement snapshot. A
              // disconnect between two frames must replay the same resync barrier.
              items.push({ kind: "snapshot_required", reason: "gap" });
              return {
                expired: false as const,
                nextSequence: rowSequence,
                items,
                hasMore: false,
              };
            }
            if (
              change.kind === "upsert" &&
              change.entity.entity === "automation_report" &&
              visibleReportIds?.has(change.entity.value.reportId) !== true
            ) {
              continue;
            }
            items.push(projected);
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
            hasMore:
              page.rows.length === PROJECTION_STREAM_PAGE_SIZE && nextSequence < page.through,
          };
        }),
      )
      .pipe(NodeSqliteClient.readOnly);

    if (step.expired) {
      return [[{ kind: "snapshot_required", reason: "cursor_expired" }], Option.none()] as const;
    }
    if (step.items.at(-1)?.kind === "snapshot_required")
      return [step.items, Option.none()] as const;
    if (replayHead === null && step.items.length === 0 && !step.hasMore) {
      const updatedProviders = yield* deps.waitForWakeup;
      if (updatedProviders !== undefined) pendingProviders = updatedProviders;
    }
    return [step.items, Option.some({ sequence: step.nextSequence, replayHead })] as const;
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
        // Materialize one SQLite view before a backpressured offer can pin the WAL reader.
        const pages = yield* deps.sql
          .withTransaction(
            Effect.gen(function* () {
              const { head } = yield* readStreamBoundsInTx(deps.events);
              yield* deps.readinessTracker.seedFromDatabaseInTx(deps.sql, head, deps.providers);
              return yield* readSnapshotPages(
                deps.sql,
                deps.makeCursor(head),
                PROJECTION_STREAM_PAGE_SIZE,
                {
                  providers: deps.providers,
                  evaluateBotModelReadiness,
                  readManagedSkillPackages,
                  readWorkItemPageInTx: (sql, after, pageSize) =>
                    readWorkItemPageInTx(sql, after, pageSize, true),
                  readWorkAttemptProjectionPageInTx: (sql, after, pageSize) =>
                    readWorkAttemptProjectionPageInTx(sql, after, pageSize, true),
                  readHotWorkDeliveryPageInTx,
                  readForkSnapshotBatchInTx,
                  readConversationReadStatesPageInTx,
                },
              );
            }),
          )
          .pipe(NodeSqliteClient.readOnly);
        for (const page of pages) yield* Queue.offer(queue, page);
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
          const waitForWakeup = yield* openStreamWakeups(
            commits,
            readProviderChangesStream(registry),
          );
          const initialProviders = yield* readInitialProviders(registry);
          const readinessTracker = createBotReadinessDeltaTracker(streamId, events);
          const makeCursor = (sequence: number) => ProjectionCursor.make({ streamId, sequence });
          const workScope = createProjectionWorkScope();
          const tailEventStream = createReplayTailStream({
            sql,
            events,
            waitForWakeup,
            makeCursor,
            readinessTracker,
            initialProviders,
            workScope,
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
                workScope.seed(item.snapshot, item.last);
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
