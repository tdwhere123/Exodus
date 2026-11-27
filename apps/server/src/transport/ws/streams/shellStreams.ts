import type { ApplicationStoredEvent } from "@exodus/contracts/protocol/projection";
import type { OrchestrationProjectShell } from "@exodus/contracts/workspace";
import {
  OrchestrationV2GetShellSnapshotError,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
} from "@exodus/contracts/execution";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";
import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "../../../execution/engine/projection/ProjectionStore.ts";
import {
  bufferShellLiveStream,
  canResumeShellFrom,
  coalesceShellApplicationEvents,
  composeShellStreamWithEnrichment,
  dedupeShellEnrichment,
  loadSubscriberShellSnapshot,
  resumeIdentityRoots,
  shellStreamItemFromEnrichmentRefresh,
  shellStreamItemFromThreadShell,
  shellStreamItemsFromInitialSnapshot,
  shellStreamItemsFromResumeSnapshot,
  shouldPublishShellApplicationEvent,
  skipUnchangedThreadShells,
  toShellApplicationEvent,
  type ShellApplicationEvent,
} from "../../../execution/engine/streams/ShellStream.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../../../platform/sqlite/OrchestrationEventStore.ts";
import * as ProjectEnrichmentService from "../../../workspace/project/store/ProjectEnrichmentService.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import { rpcInitialItems } from "../session/rpcInitialItems.ts";

export interface SubscribeOrchestrationV2ShellInput {
  readonly afterSequence?: number | undefined;
  readonly httpSnapshotFallback?: true | undefined;
  readonly knownProjectIdentities?: string | undefined;
  readonly requestCompletionMarker?: boolean | undefined;
  readonly omitIdleSubagents?: boolean | undefined;
  readonly omitOlderSettled?: boolean | undefined;
}

interface LoadedShellSnapshot {
  readonly snapshot: OrchestrationV2ShellSnapshot;
  readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string>;
}

export const enrichProjectShells = Effect.fn("ws.orchestrationV2.enrichProjectShells")(
  (projects: ReadonlyArray<OrchestrationProjectShell>) =>
    Effect.flatMap(ProjectEnrichmentService.ProjectEnrichmentService, (projectEnrichment) =>
      Effect.forEach(
        projects,
        (project) =>
          projectEnrichment.getAvailable(project.workspaceRoot).pipe(
            Effect.map((enrichment) => ({
              project: {
                ...project,
                repositoryIdentity: enrichment.repositoryIdentity,
              },
              repositoryIdentityResolved: enrichment.repositoryIdentityResolved,
            })),
          ),
        { concurrency: 16 },
      ).pipe(
        Effect.map((enriched) => ({
          projects: enriched.map((entry) => entry.project),
          resolvedRepositoryIdentityRoots: enriched
            .filter((entry) => entry.repositoryIdentityResolved)
            .map((entry) => entry.project.workspaceRoot),
        })),
      ),
    ),
);

const projectShellItem = Effect.fn("ws.orchestrationV2.projectShellItem")(function* (
  projectService: ProjectService.ProjectService["Service"],
  stored: Extract<ShellApplicationEvent, { readonly aggregateKind: "project" }>,
) {
  if (stored.type === "project.deleted") {
    return {
      kind: "project.removed" as const,
      sequence: stored.sequence,
      projectId: stored.aggregateId,
    };
  }
  const project = yield* projectService.getShell(stored.aggregateId);
  return Option.match(project, {
    onNone: () => ({
      kind: "project.removed" as const,
      sequence: stored.sequence,
      projectId: stored.aggregateId,
    }),
    onSome: (value) => ({
      kind: "project.updated" as const,
      sequence: stored.sequence,
      project: value,
    }),
  });
});

const projectShellItems = Effect.fn("ws.orchestrationV2.projectShellItems")(function* (
  threadManagement: ThreadManagementService.ThreadManagementService["Service"],
  projectService: ProjectService.ProjectService["Service"],
  events: ReadonlyArray<ShellApplicationEvent>,
) {
  const coalesced = coalesceShellApplicationEvents(events);
  const threadIds = coalesced.flatMap((stored) =>
    "aggregateKind" in stored ? [] : [stored.event.threadId],
  );
  // A failed batch can't name its thread, so the scalar reads below report which one is bad.
  const batch =
    threadIds.length > 1
      ? yield* threadManagement
          .getShellSnapshot({ threadIds })
          .pipe(Effect.orElseSucceed(() => null))
      : null;
  const batchedShells =
    batch === null
      ? null
      : new Map(
          [...batch.threads, ...batch.archivedThreads].map((shell) => [shell.id, shell] as const),
        );
  return yield* Effect.forEach(
    coalesced,
    (stored) =>
      Effect.gen(function* () {
        if ("aggregateKind" in stored) {
          return yield* projectShellItem(projectService, stored);
        }
        const threadId = stored.event.threadId;
        const shell =
          batchedShells === null
            ? yield* threadManagement.getThreadShell(threadId)
            : (batchedShells.get(threadId) ?? null);
        return shellStreamItemFromThreadShell({ stored, shell });
      }),
    { concurrency: 8 },
  );
});

const loadProjectMetadataSnapshot = Effect.fn("ws.orchestrationV2.loadProjectMetadataSnapshot")(
  function* (projects: ProjectStore.ProjectStoreV2["Service"], snapshotSequence: number) {
    const enriched = yield* enrichProjectShells(yield* projects.listShells());
    return {
      snapshot: {
        schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
        snapshotSequence,
        projects: enriched.projects,
        threads: [],
        archivedThreads: [],
      } as OrchestrationV2ShellSnapshot,
      resolvedRepositoryIdentityRoots: enriched.resolvedRepositoryIdentityRoots,
    };
  },
);

const loadShellSnapshot = Effect.fn("ws.orchestrationV2.loadShellSnapshot")(function* (deps: {
  readonly sql: SqlClient.SqlClient;
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly input: SubscribeOrchestrationV2ShellInput;
  readonly subagentState: { threadIds: Set<string> };
}) {
  const forSubscriber = yield* loadSubscriberShellSnapshot({
    sql: deps.sql,
    listShellIndex: deps.threadManagement.listActiveShellIndex(),
    readThreads: (threadIds) =>
      deps.threadManagement.readShellSnapshot({
        location: "active",
        ...(threadIds === undefined ? {} : { threadIds }),
      }),
    listProjects: deps.projects.listShells(),
    latestSequence: deps.applicationEvents.latestApplicationSequence,
    options: {
      omitIdleSubagents: deps.input.omitIdleSubagents === true,
      omitOlderSettled: deps.input.omitOlderSettled === true,
    },
  });
  deps.subagentState.threadIds = forSubscriber.subagentThreadIds;
  const enriched = yield* enrichProjectShells(forSubscriber.snapshot.projects);
  return {
    snapshot: {
      ...forSubscriber.snapshot,
      projects: enriched.projects,
    } as OrchestrationV2ShellSnapshot,
    resolvedRepositoryIdentityRoots: enriched.resolvedRepositoryIdentityRoots,
  };
});

function initialSnapshotItems(loaded: LoadedShellSnapshot) {
  return rpcInitialItems(
    shellStreamItemsFromInitialSnapshot({
      snapshot: loaded.snapshot,
      resolvedRepositoryIdentityRoots: loaded.resolvedRepositoryIdentityRoots,
    }),
  );
}

function initialEnrichmentItems(loaded: LoadedShellSnapshot) {
  return rpcInitialItems(
    shellStreamItemsFromResumeSnapshot({
      snapshot: loaded.snapshot,
      resolvedRepositoryIdentityRoots: loaded.resolvedRepositoryIdentityRoots,
    }),
  );
}

// Resume path runs inside the ws.orchestrationV2.subscribeShell span.
const resolveShellResumeStream = Effect.fnUntraced(function* <
  EReplay,
  EProject,
  ELive,
  EEnrich,
  EFromEffect,
  EFromStream,
  RFrom,
>(deps: {
  readonly input: SubscribeOrchestrationV2ShellInput;
  readonly afterSequence: number;
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly subagentState: { threadIds: Set<string> };
  readonly toShellStream: <E, R>(
    stream: Stream.Stream<ShellApplicationEvent, E, R>,
  ) => Stream.Stream<
    Extract<OrchestrationV2ShellStreamItem, { readonly sequence: number }>,
    E | EProject,
    R
  >;
  readonly liveFrom: (
    afterSequence: number,
  ) => Stream.Stream<OrchestrationV2ShellStreamItem, ELive>;
  readonly enrichmentRefreshes: Stream.Stream<OrchestrationV2ShellStreamItem, EEnrich>;
  readonly completionMarker: Stream.Stream<OrchestrationV2ShellStreamItem>;
  readonly fromSnapshot: Effect.Effect<
    Stream.Stream<OrchestrationV2ShellStreamItem, EFromStream>,
    EFromEffect,
    RFrom
  >;
  readonly readReplay: (
    afterSequence: number,
    highWater: number,
  ) => Effect.Effect<ReadonlyArray<ShellApplicationEvent>, EReplay>;
}) {
  const highWater = yield* deps.applicationEvents.latestApplicationSequence;
  if (!(yield* canResumeShellFrom(deps.applicationEvents, deps.afterSequence, highWater))) {
    return yield* deps.fromSnapshot;
  }

  deps.subagentState.threadIds = new Set(
    yield* deps.threadManagement.listActiveSubagentThreadIds(),
  );

  const loaded = yield* loadProjectMetadataSnapshot(deps.projects, highWater);
  // Read before replying: the range is budgeted above, and a prune pass during the read
  // publishes its boundary first, so the recheck below catches deleted rows.
  const replayed = yield* deps.readReplay(deps.afterSequence, highWater);
  if (
    deps.afterSequence < highWater &&
    deps.afterSequence < (yield* deps.applicationEvents.prunedThroughSequence)
  ) {
    return yield* deps.fromSnapshot;
  }
  const replay = deps.toShellStream(Stream.fromIterable(replayed));
  return composeShellStreamWithEnrichment({
    initial: initialEnrichmentItems({
      snapshot: loaded.snapshot,
      resolvedRepositoryIdentityRoots: resumeIdentityRoots({
        projects: loaded.snapshot.projects,
        resolvedRepositoryIdentityRoots: loaded.resolvedRepositoryIdentityRoots,
        knownProjectIdentities: deps.input.knownProjectIdentities,
      }),
    }),
    tail: Stream.concat(Stream.concat(replay, deps.completionMarker), deps.liveFrom(highWater)),
    enrichment: deps.enrichmentRefreshes,
  });
});

export const subscribeOrchestrationV2Shell = Effect.fn("ws.orchestrationV2.subscribeShell")(
  function* (input: SubscribeOrchestrationV2ShellInput) {
    const sql = yield* SqlClient.SqlClient;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const projectService = yield* ProjectService.ProjectService;
    const projectEnrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
    const subagentState = { threadIds: new Set<string>() };
    const filterSubagentTranscript = (stored: ApplicationStoredEvent) =>
      shouldPublishShellApplicationEvent(stored, subagentState.threadIds);

    const enrichmentChanges = yield* projectEnrichment.subscribeChanges;

    const toShellStream = <E, R>(stream: Stream.Stream<ShellApplicationEvent, E, R>) =>
      stream.pipe(
        Stream.groupedWithin(512, Duration.millis(50)),
        Stream.mapEffect((events) =>
          projectShellItems(threadManagement, projectService, Array.from(events)),
        ),
        Stream.flatMap(Stream.fromIterable),
        skipUnchangedThreadShells,
      );

    const liveFrom = (afterSequence: number) =>
      bufferShellLiveStream(
        toShellStream(
          applicationEvents.streamProjectedApplicationEvents({
            afterSequence,
            project: toShellApplicationEvent,
            filter: filterSubagentTranscript,
          }),
        ),
      );

    const enrichmentRefreshes = Stream.fromSubscription(enrichmentChanges).pipe(
      Stream.filter((change) => change.repositoryIdentityResolved),
      Stream.groupedWithin(64, Duration.millis(25)),
      Stream.mapEffect((changes) =>
        Effect.gen(function* () {
          const identities = new Map(
            Array.from(changes, (change) => [
              change.workspaceRoot,
              change.enrichment.repositoryIdentity,
            ]),
          );
          const snapshotSequence = yield* applicationEvents.latestApplicationSequence;
          const changedProjects = (yield* projects.listShells()).flatMap((project) =>
            identities.has(project.workspaceRoot)
              ? [{ ...project, repositoryIdentity: identities.get(project.workspaceRoot) ?? null }]
              : [],
          );
          return shellStreamItemFromEnrichmentRefresh({
            snapshot: {
              schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
              snapshotSequence,
              projects: changedProjects,
              threads: [],
              archivedThreads: [],
            } as OrchestrationV2ShellSnapshot,
            changes: Array.from(changes),
          });
        }),
      ),
    );

    // Subscribe before loading for racing enrichments; initial refresh covers pre-subscription completions and cold HTTP snapshots.
    const completionMarker =
      input.requestCompletionMarker === true
        ? Stream.make({ kind: "synchronized" as const })
        : Stream.empty;
    // Drain initial frames before merging enrichment with live events so marked refreshes cannot precede the initial frame.
    const completionThenLive = (afterSequence: number) =>
      Stream.concat(completionMarker, liveFrom(afterSequence));

    const loadFullSnapshotStream = () =>
      loadShellSnapshot({
        sql,
        threadManagement,
        applicationEvents,
        projects,
        input,
        subagentState,
      }).pipe(
        Effect.map((loaded) =>
          composeShellStreamWithEnrichment({
            initial: initialSnapshotItems(loaded),
            tail: completionThenLive(loaded.snapshot.snapshotSequence),
            enrichment: enrichmentRefreshes,
          }),
        ),
      );

    const snapshotRequired: Stream.Stream<OrchestrationV2ShellStreamItem> = Stream.make({
      kind: "snapshot-required",
    });

    const stream = yield* (
      input.afterSequence === undefined
        ? loadFullSnapshotStream()
        : resolveShellResumeStream({
            input,
            afterSequence: input.afterSequence,
            threadManagement,
            applicationEvents,
            projects,
            subagentState,
            toShellStream,
            liveFrom,
            enrichmentRefreshes,
            completionMarker,
            fromSnapshot:
              input.httpSnapshotFallback === true
                ? Effect.succeed(snapshotRequired)
                : loadFullSnapshotStream(),
            readReplay: (afterSequence, throughSequence) =>
              applicationEvents
                .readApplicationEvents({
                  afterSequence,
                  throughSequence,
                  // A row a newer build wrote (e.g. after a downgrade) must not fail
                  // every shell resubscribe. The live tail below resumes from
                  // highWater, so a dropped row never hides later events.
                  skipUnknownEventTypes: true,
                })
                .pipe(Stream.filter(filterSubagentTranscript), Stream.runCollect),
          })
    ).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetShellSnapshotError({
            message: "Failed to prepare the application shell stream",
            cause,
          }),
      ),
    );

    return stream.pipe(
      dedupeShellEnrichment,
      Stream.mapError(
        (cause) =>
          new OrchestrationV2GetShellSnapshotError({
            message: "Failed while streaming the application shell",
            cause,
          }),
      ),
    );
  },
);
