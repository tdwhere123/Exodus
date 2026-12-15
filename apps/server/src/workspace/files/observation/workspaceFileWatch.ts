// @effect-diagnostics nodeBuiltinImport:off -- the watch handle and inotify ceiling are host filesystem operations
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ObservationInstant,
  type ObservationSubscription,
  type WorkspaceFileWatchFailure,
  type WorkspaceFileWatchMount,
} from "@exodus/contracts/observation";
import type { EntityVersion, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { NormalizedObservationFactInput } from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import type { ObservationCursor, ObservationHistoryGap } from "@exodus/observation-core/source";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readWorkspaceFileDelta } from "./workspaceFileDelta.ts";
import { classifyWorkspaceFileChanges, workspaceEntityKey } from "./workspaceFileChanges.ts";
import { readIgnorePolicy, pathIsUnread, scanWorkspaceFileRoot } from "./workspaceFileSnapshot.ts";
import {
  WORKSPACE_FILE_DIRECTORY_BUDGET,
  WORKSPACE_FILE_FACT_LIMIT,
  WORKSPACE_FILE_SCAN_BUDGET,
  buildWorkspaceFileBatch,
  pathWithinRoot,
  readWorkspaceFileEntityState,
  workspaceFileCollectionConfig,
  workspaceFileSourceDefinition,
  type WorkspaceFileEntityState,
} from "./workspaceFileSource.ts";
import {
  resolveWorkspaceFileWatchRoot,
  WorkspaceFileWatchRejected,
} from "./workspaceFileWatchRoot.ts";
import {
  NATIVE_WATCH_INTERRUPTED,
  openWorkspaceWatchGap,
  recordNativeWatchLoss,
} from "./workspaceFileWatchLoss.ts";

import { mountFsWatch, type NativeWatchEvent, type WatchMount } from "./workspaceNativeWatch.ts";

import type { WorkspaceFileObservationReads } from "./workspaceFileWatchReads.ts";

const decodeFact = Schema.decodeUnknownOption(NormalizedObservationFactInput);
export interface WorkspaceFileWatchOptions {
  readonly directoryBudget?: number;
  readonly fileBudget?: number;
}

type WatchReceipt =
  | { readonly state: "watching"; readonly mount: WorkspaceFileWatchMount }
  | { readonly state: "failed"; readonly failure: WorkspaceFileWatchFailure };
interface WatchSession {
  readonly version: EntityVersion;
  readonly close: () => Promise<void>;
  readonly receipt: () => WatchReceipt | undefined;
}
const makeWatchState = () => ({
  handles: 0,
  sessions: new Map<ObservationSubscriptionId, WatchSession>(),
  // Preserve an outage across Pause/Resume even if Pause won before its ledger write.
  interruptions: new Map<
    ObservationSubscriptionId,
    { readonly scope: string; readonly gap: ObservationHistoryGap }
  >(),
  failures: new Map<
    ObservationSubscriptionId,
    {
      readonly version: EntityVersion;
      readonly failure: WorkspaceFileWatchFailure;
    }
  >(),
  // Start and stop must observe the same per-subscription order within a Host.
  locks: Effect.runSync(KeyedLock.make<ObservationSubscriptionId>()),
});
type WatchState = ReturnType<typeof makeWatchState>;

export class WorkspaceFileWatchReadout extends Context.Service<
  WorkspaceFileWatchReadout,
  {
    readonly readReceipt: (
      id: ObservationSubscriptionId,
      version: EntityVersion,
    ) => WatchReceipt | undefined;
  }
>()("@exodus/server/workspace/files/observation/workspaceFileWatch/WorkspaceFileWatchReadout") {}

// Once a close owns the key, drain its in-flight commit before a replacement reads its cursor.
// Waiting for the key (including a queued stop) remains interruptible.
const drainClose = (close: () => Promise<void>) => Effect.uninterruptible(Effect.promise(close));

const workspaceFileDirectoryBudget = (override?: number) => {
  if (override !== undefined) return override;
  try {
    const raw = NodeFS.readFileSync("/proc/sys/fs/inotify/max_user_watches", "utf8").trim();
    const max = Number(raw);
    if (Number.isFinite(max) && max > 0) {
      return Math.max(1, Math.min(WORKSPACE_FILE_DIRECTORY_BUDGET, Math.floor(max / 4)));
    }
  } catch {
    // macOS FSEvents and Windows ReadDirectoryChangesW are NOT_VERIFIED; the fixed budget still applies.
  }
  return WORKSPACE_FILE_DIRECTORY_BUDGET;
};

const toPosix = (relative: string) => relative.split(NodePath.sep).join("/");

const relativeFrom = (root: string, candidate: string) => {
  const relative = toPosix(NodePath.relative(root, candidate));
  return pathWithinRoot(relative) ? relative : undefined;
};

const historyGap = (
  reason: string,
  now: ObservationInstant,
  from: ObservationInstant | null,
): ObservationHistoryGap => ({
  reason,
  gapFromAt: from,
  gapThroughAt: now,
  detectedAt: now,
});

const decodeStoredEntities = Effect.fn("WorkspaceFileWatch.decodeEntities")(function* (
  entities: ReadonlyArray<{ readonly entityKey: string; readonly state: unknown }>,
) {
  const stored = new Map<string, WorkspaceFileEntityState>();
  let needsRekey = false;
  for (const row of entities) {
    const state = readWorkspaceFileEntityState(row.state);
    if (state === undefined || stored.has(state.relativePath)) {
      return yield* new WorkspaceFileWatchRejected({
        reason: "baseline_failed",
        detail: "Invalid workspace file baseline",
      });
    }
    stored.set(state.relativePath, state);
    if (row.entityKey !== workspaceEntityKey(state.relativePath)) needsRekey = true;
  }
  return { stored, needsRekey };
});

const observedNow = Effect.fn("WorkspaceFileWatch.observedNow")(function* () {
  return ObservationInstant.make(DateTime.formatIso(yield* DateTime.now));
});

const commitChanges = Effect.fn("WorkspaceFileWatch.commit")(function* (
  reads: WorkspaceFileObservationReads,
  input: {
    readonly subscription: ObservationSubscription;
    readonly cursor: ObservationCursor | null;
    readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
    readonly offlineBatch?: string;
    readonly selfWrites: ReadonlyArray<WorkspaceFileEntityState>;
    readonly baselineEntities: ReadonlyArray<WorkspaceFileEntityState>;
    readonly replacesBaseline: boolean;
    readonly isCurrent?: () => boolean;
    readonly gap: ObservationHistoryGap | null;
  },
) {
  const sink = yield* ObservationFactSink;
  const now = yield* observedNow();
  const live = yield* reads.readSubscription(input.subscription.subscriptionId);
  if (live?.status !== "active" || live.version !== input.subscription.version) return input.cursor;
  const accepted: NormalizedObservationFactInput[] = [];
  let rejected = 0;
  for (const fact of input.facts) {
    if (decodeFact(fact)._tag === "Some") accepted.push(fact);
    else rejected += 1;
  }
  const gap =
    rejected === 0 || input.gap !== null || (input.cursor?.historyGap ?? null) !== null
      ? input.gap
      : historyGap(
          "observation fact exceeded collector limits",
          now,
          input.cursor?.syncedAt ?? null,
        );
  const entities = input.replacesBaseline ? input.baselineEntities : input.selfWrites;
  const baseline =
    entities.length === 0 && !input.replacesBaseline
      ? undefined
      : {
          baselineId: `workspace-files:${input.subscription.subscriptionId}:${now}`,
          capturedAt: now,
          replacesPriorBaseline: input.replacesBaseline,
          entities: entities
            .filter((state) => state.relativePath.length > 0)
            .map((state) => ({
              entityKey: workspaceEntityKey(state.relativePath),
              observedAt: now,
              state,
            })),
        };
  if (accepted.length === 0 && baseline === undefined && gap === null) return input.cursor;
  let cursor = input.cursor;
  const chunks: NormalizedObservationFactInput[][] = accepted.length === 0 ? [[]] : [];
  for (let index = 0; index < accepted.length; index += WORKSPACE_FILE_FACT_LIMIT) {
    chunks.push(accepted.slice(index, index + WORKSPACE_FILE_FACT_LIMIT));
  }
  // Do not checkpoint the final inventory before its last page of facts is durable.
  // On restart the preceding inventory allows the remaining observations to be rebuilt;
  // already committed pages keep their original dedupe keys.
  const baselinePage = input.replacesBaseline ? chunks.length - 1 : 0;
  for (const [index, facts] of chunks.entries()) {
    if (input.isCurrent && !input.isCurrent()) break;
    const receipt = yield* sink.commit(
      {
        ...buildWorkspaceFileBatch({
          subscriptionId: input.subscription.subscriptionId,
          cursor,
          now,
          facts,
          ...(index === baselinePage && baseline !== undefined ? { baseline } : {}),
          gap: index === 0 ? gap : (cursor?.historyGap ?? null),
        }),
        ...(input.offlineBatch === undefined ? {} : { offlineBatch: input.offlineBatch }),
      },
      cursor?.version ?? null,
    );
    cursor = receipt.cursor;
  }
  return cursor;
});

const isCurrentActive = (
  live: ObservationSubscription | undefined,
  expected: ObservationSubscription,
) =>
  live?.status === "active" &&
  live.sourceKind === expected.sourceKind &&
  live.version === expected.version;

const startWorkspaceFileWatchIn = Effect.fn("WorkspaceFileWatch.start")(function* (
  state: WatchState,
  subscription: ObservationSubscription,
  reads: WorkspaceFileObservationReads,
  options?: WorkspaceFileWatchOptions,
) {
  if (subscription.sourceKind !== workspaceFileSourceDefinition.kind) {
    return yield* new WorkspaceFileWatchRejected({
      reason: "invalid_config",
      detail: "The subscription is not a workspace file source",
    });
  }
  const id = subscription.subscriptionId;
  yield* state.locks.withLock(
    id,
    startWorkspaceFileSession(state, subscription, reads, options).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          state.failures.set(id, {
            version: subscription.version,
            failure: error._tag === "WorkspaceFileWatchRejected" ? error.reason : "baseline_failed",
          });
        }),
      ),
    ),
  );
});

const startWorkspaceFileSession = Effect.fn("WorkspaceFileWatch.startSession")(function* (
  state: WatchState,
  subscription: ObservationSubscription,
  reads: WorkspaceFileObservationReads,
  options?: WorkspaceFileWatchOptions,
) {
  const id = subscription.subscriptionId;
  const current = state.sessions.get(id);
  // A dead handle retains the failed receipt at this version. Only an explicit
  // revision change (e.g. Pause/Resume) or a new Host lifecycle attempts a mount.
  if (current?.version === subscription.version) return;
  if (current !== undefined) yield* drainClose(current.close);
  const config = workspaceFileCollectionConfig(subscription.targetKey, subscription.filterDigest);
  if (config === undefined) {
    return yield* new WorkspaceFileWatchRejected({
      reason: "invalid_config",
      detail: "The workspace file subscription config is invalid",
    });
  }
  const resolved = yield* resolveWorkspaceFileWatchRoot(config, subscription.projectId);

  // Native watch callbacks run after the startup fiber has returned.
  const services = yield* Effect.context<SqlClient.SqlClient | ObservationFactSink>();
  const runPromise = Effect.runPromiseWith(services);
  const runTimer = Effect.runCallbackWith(services);
  const clock = yield* Clock.Clock;
  const directoryBudget = workspaceFileDirectoryBudget(options?.directoryBudget);
  const fileBudget = options?.fileBudget ?? WORKSPACE_FILE_SCAN_BUDGET;
  let { rules, complete: ignorePolicyComplete } = yield* Effect.promise(() =>
    readIgnorePolicy(resolved.root, directoryBudget, config),
  );
  // Preserve the pre-mount directory cap on recursive native listeners.
  // The preflight only needs the truncation reason, never an observation or content digest.
  const recursive =
    (yield* Effect.promise(() =>
      scanWorkspaceFileRoot(resolved.root, config, rules, directoryBudget, fileBudget, "capacity"),
    )).truncated !== "directories";
  const prior = yield* reads.readBaselineState(id);
  if (!isCurrentActive(yield* reads.readSubscription(id), subscription)) return;
  let cursor = prior.cursor;
  const scope = [subscription.targetKey, subscription.credentialScopeKey, subscription.filterDigest]
    .map((part) => `${part.length}:${part}`)
    .join("");
  const rememberedLoss = state.interruptions.get(id);
  if (rememberedLoss && rememberedLoss.scope !== scope) state.interruptions.delete(id);
  // A failed loss write can leave an earlier interruption only in memory.
  const recovery = state.interruptions.get(id)?.gap ?? openWorkspaceWatchGap(cursor);
  const inodes = new Map<string, string>();
  let index = new Map<string, WorkspaceFileEntityState>();
  let ready = false;
  let dirtyTick = 0;
  const dirtyTicks = new Map<string, number>();
  // A scan gap is already on the cursor. A later snapshot must not replace it.
  let overflowGeneration = 0;
  let coveredOverflow = 0;
  let ruleGeneration = 0;
  let appliedRuleGeneration = 0;
  let cancelTimer: (() => void) | undefined;
  let timerGeneration = 0;
  let commitRetryMs = config.debounceMs;
  let closed = false;
  let nativeLoss: ObservationHistoryGap | null = null;
  let chain = Promise.resolve();
  let mount: WatchMount | undefined;
  let counted = false;

  type PendingFlush = Awaited<ReturnType<typeof prepareFlush>>;
  let pending: PendingFlush | null = null;

  const markDirty = (relativePath: string) => {
    dirtyTick += 1;
    dirtyTicks.set(relativePath, dirtyTick);
  };

  const reloadCursor = () => runPromise(reads.readCursor(subscription.subscriptionId));

  const prepareFlush = async () => {
    const generation = ruleGeneration;
    const capturedOverflow = overflowGeneration;
    const generations = new Map(dirtyTicks);
    const delta = await readWorkspaceFileDelta({
      resolved,
      config,
      rules,
      directoryBudget,
      fileBudget,
      index,
      inodes,
      renames: [],
      paths: [...generations.keys()],
      refreshRules: generation !== appliedRuleGeneration,
      now: () => clock.currentTimeMillisUnsafe(),
    });
    const reason = delta.retryRules
      ? delta.reason
      : capturedOverflow > coveredOverflow
        ? "file watcher overflow"
        : delta.reason;
    return {
      ...delta,
      generations,
      ruleGeneration: generation,
      overflowGeneration: capturedOverflow,
      gap:
        reason !== null && !cursor?.historyGap
          ? historyGap(reason, delta.at, cursor?.syncedAt ?? null)
          : null,
    };
  };

  const settleFlush = (batch: PendingFlush) => {
    rules = batch.rules;
    appliedRuleGeneration = batch.ruleGeneration;
    if (batch.replacement) {
      index = new Map(batch.replacement);
      inodes.clear();
    }
    for (const [relativePath, ino] of batch.inodeUpdates) inodes.set(relativePath, ino);
    for (const [relativePath, state] of batch.indexUpdates) index.set(relativePath, state);
    if (overflowGeneration === batch.overflowGeneration) coveredOverflow = batch.overflowGeneration;
    for (const [relativePath, generation] of batch.generations) {
      if (batch.retain.has(relativePath)) continue;
      if (dirtyTicks.get(relativePath) === generation) {
        dirtyTicks.delete(relativePath);
      }
    }
    pending = null;
  };

  const scheduleAfter = (delayMs: number) => {
    if (closed || nativeLoss !== null) return;
    const generation = ++timerGeneration;
    cancelTimer?.();
    cancelTimer = runTimer(
      Effect.sleep(delayMs).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (closed || nativeLoss !== null || generation !== timerGeneration) return;
            cancelTimer = undefined;
            chain = chain.then(flush, flush);
          }),
        ),
      ),
    );
  };

  const schedule = () => scheduleAfter(config.debounceMs);

  const scheduleRetry = () => {
    const delay = commitRetryMs;
    commitRetryMs = Math.min(commitRetryMs * 2, 30_000);
    scheduleAfter(delay);
  };

  const flush = async () => {
    if (nativeLoss !== null) return;
    if (
      pending === null &&
      (closed || (dirtyTicks.size === 0 && overflowGeneration === coveredOverflow))
    ) {
      return;
    }
    if (pending !== null && pending.ruleGeneration !== ruleGeneration) pending = null;
    if (pending === null) pending = await prepareFlush();
    if (nativeLoss !== null) return;
    if (pending.ruleGeneration !== ruleGeneration) {
      pending = null;
      schedule();
      return;
    }
    const batch = pending;
    const nothingToCommit =
      batch.facts.length === 0 &&
      batch.selfWrites.length === 0 &&
      batch.gap === null &&
      batch.replacement === undefined;
    if (!nothingToCommit) {
      let committed = false;
      for (let attempt = 0; attempt < 2 && !committed; attempt += 1) {
        if (batch.ruleGeneration !== ruleGeneration) break;
        try {
          const next = await runPromise(
            commitChanges(reads, {
              subscription,
              cursor,
              facts: batch.facts,
              selfWrites: batch.selfWrites,
              baselineEntities: batch.replacement ? [...batch.replacement.values()] : [],
              replacesBaseline: batch.replacement !== undefined,
              gap: batch.gap,
              isCurrent: () => nativeLoss === null && batch.ruleGeneration === ruleGeneration,
            }),
          );
          if (next !== null) cursor = next;
          committed = true;
          commitRetryMs = config.debounceMs;
        } catch {
          const loaded = await reloadCursor().catch(() => undefined);
          if (loaded !== undefined) cursor = loaded;
        }
      }
      if (batch.ruleGeneration !== ruleGeneration) {
        pending = null;
        schedule();
        return;
      }
      if (!committed) {
        scheduleRetry();
        return;
      }
    }
    if (batch.retryRules) {
      pending = null;
      scheduleRetry();
      return;
    }
    settleFlush(batch);
    if (!closed && (dirtyTicks.size > 0 || overflowGeneration !== coveredOverflow)) schedule();
  };

  const onEvents = (events: ReadonlyArray<NativeWatchEvent>) => {
    if (closed || nativeLoss !== null) return;
    for (const event of events) {
      if (event.kind === "rescan") overflowGeneration += 1;
      if (
        config.respectGitignore &&
        (event.kind === "rescan" ||
          (relativeFrom(resolved.root, event.path) !== undefined &&
            [".gitignore", ".ignore"].includes(NodePath.basename(event.path))))
      )
        ruleGeneration += 1;
      const relative = relativeFrom(resolved.root, event.path);
      if (relative !== undefined) markDirty(relative);
    }
    if (ready) schedule();
  };

  const cancelQueued = () => {
    timerGeneration += 1;
    cancelTimer?.();
    cancelTimer = undefined;
  };
  const releaseMount = () => {
    const handle = mount;
    mount = undefined;
    try {
      handle?.close();
    } finally {
      if (counted) state.handles -= 1;
      counted = false;
    }
  };
  const queueLoss = (gap: ObservationHistoryGap) => {
    const persist = async () => {
      const recorded = await runPromise(
        recordNativeWatchLoss(reads, subscription, gap).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not persist the workspace watch gap", {
              subscriptionId: id,
              cause,
            }).pipe(Effect.as(false)),
          ),
        ),
      );
      if (recorded && state.interruptions.get(id)?.gap === gap) state.interruptions.delete(id);
    };
    chain = chain.then(persist, persist);
  };
  const onLoss = () => {
    const detectedAt = ObservationInstant.make(
      DateTime.formatIso(DateTime.makeUnsafe(clock.currentTimeMillisUnsafe())),
    );
    nativeLoss = openWorkspaceWatchGap(cursor) ??
      state.interruptions.get(id)?.gap ?? {
        reason: NATIVE_WATCH_INTERRUPTED,
        gapFromAt: cursor?.coveredThroughAt ?? null,
        gapThroughAt: null,
        detectedAt,
      };
    state.interruptions.set(id, { scope, gap: nativeLoss });
    cancelQueued();
    try {
      releaseMount();
    } catch {
      // The invalid handle must not keep the session collecting.
    }
    if (ready) queueLoss(nativeLoss);
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    cancelQueued();
    try {
      releaseMount();
    } finally {
      state.sessions.delete(id);
      await chain;
    }
  };
  yield* Effect.gen(function* () {
    mount = mountFsWatch(resolved.root, recursive, onEvents, onLoss);
    let degraded = !recursive;
    if (mount === undefined && recursive) {
      mount = mountFsWatch(resolved.root, false, onEvents, onLoss);
      degraded = mount !== undefined;
    }
    counted = mount !== undefined;
    if (counted) state.handles += 1;
    state.sessions.set(id, {
      version: subscription.version,
      close,
      receipt: () =>
        closed || (!ready && nativeLoss === null)
          ? undefined
          : mount?.isOpen() === true
            ? { state: "watching", mount: degraded ? "directory_only" : "recursive" }
            : { state: "failed", failure: "watch_unavailable" },
    });
    // The mounted listener buffers invalidations until the authoritative snapshot commits.
    const scanned = yield* Effect.promise(() =>
      scanWorkspaceFileRoot(resolved.root, config, rules, directoryBudget, fileBudget),
    );
    if (nativeLoss !== null) return;
    const { stored, needsRekey } = yield* decodeStoredEntities(prior.entities);
    cursor = prior.cursor;
    for (const [relativePath, entry] of scanned.entries) inodes.set(relativePath, entry.ino);
    const observedAtMs = clock.currentTimeMillisUnsafe();
    const now = ObservationInstant.make(DateTime.formatIso(DateTime.makeUnsafe(observedAtMs)));
    const comparable = new Map(stored);
    const retained = new Map<string, WorkspaceFileEntityState>();
    // The mount is already live. Let the normal native flush compare signalled
    // paths with their previous state instead of absorbing them into recovery.
    let inventory = scanned.entries;
    if (dirtyTicks.size > 0) {
      const quiet = new Map(inventory);
      for (const path of dirtyTicks.keys()) quiet.delete(path);
      inventory = quiet;
    }
    for (const [relativePath, state] of stored) {
      if (!dirtyTicks.has(relativePath) && !pathIsUnread(relativePath, scanned.unreadable))
        continue;
      comparable.delete(relativePath);
      retained.set(relativePath, state);
    }
    const gapReason =
      scanned.truncated === "directories"
        ? "inotify directory budget exceeded"
        : scanned.truncated === "files"
          ? "baseline scan exceeded the safe file limit"
          : scanned.unreadable.length > 0
            ? "directory read failed"
            : !ignorePolicyComplete
              ? "ignore rules could not be read completely"
              : null;
    const snapshotGap =
      gapReason === null || (scanned.truncated === null && (cursor?.historyGap ?? null) !== null)
        ? null
        : historyGap(gapReason, now, cursor?.syncedAt ?? null);
    const initial =
      scanned.truncated === null
        ? classifyWorkspaceFileChanges(
            comparable,
            inventory,
            (relativePath) => inodes.get(relativePath),
            [],
            resolved.roots,
            now,
            observedAtMs,
            false,
            {
              seedUnseen: !prior.hasCompleteBaseline,
              inferRenames:
                recovery === null && prior.hasCompleteBaseline && scanned.unreadable.length === 0,
            },
          )
        : { external: [], selfWrites: [], index: new Map(comparable) };
    for (const [relativePath, state] of retained) initial.index.set(relativePath, state);
    const scanComplete = scanned.truncated === null && scanned.unreadable.length === 0;
    const canRebaseline = scanComplete && ignorePolicyComplete && mount?.isOpen() === true;
    const gap =
      recovery && canRebaseline && !degraded ? { ...recovery, gapThroughAt: now } : snapshotGap;
    if (
      recovery !== null
        ? canRebaseline
        : initial.external.length > 0 ||
          initial.selfWrites.length > 0 ||
          (scanComplete && (!prior.hasCompleteBaseline || needsRekey)) ||
          gap !== null
    ) {
      cursor =
        (yield* commitChanges(reads, {
          subscription,
          cursor,
          // A fresh inventory cannot reconstruct the order or timing of missed changes.
          facts: recovery === null ? initial.external : [],
          // Only inventory differences predate this mount. Buffered native changes
          // flush separately and must remain eligible for online execution.
          offlineBatch: `workspace-reconcile:${now}`,
          selfWrites: recovery === null ? initial.selfWrites : [],
          baselineEntities: [...initial.index.values()].filter(
            (state) => state.present || stored.has(state.relativePath),
          ),
          replacesBaseline: scanComplete,
          gap,
          isCurrent: () => nativeLoss === null,
        })) ?? cursor;
    }

    if (nativeLoss !== null) return;
    if (recovery !== null) {
      if (cursor?.historyGap?.gapThroughAt != null && canRebaseline && !degraded)
        state.interruptions.delete(id);
      else yield* recordNativeWatchLoss(reads, subscription, recovery);
    }
    index = initial.index;
    if ((degraded || mount === undefined) && (cursor?.historyGap ?? null) === null) {
      cursor =
        (yield* commitChanges(reads, {
          subscription,
          cursor,
          facts: [],
          selfWrites: [],
          baselineEntities: [],
          replacesBaseline: false,
          isCurrent: () => nativeLoss === null,
          // A baseline commit above may have advanced the cursor past the snapshot time.
          gap: historyGap(
            "recursive watch unavailable",
            yield* observedNow(),
            cursor?.syncedAt ?? null,
          ),
        })) ?? cursor;
    }
    if (nativeLoss !== null) return;
    const live = yield* reads.readSubscription(id);
    if (!isCurrentActive(live, subscription)) {
      yield* drainClose(close);
      return;
    }
    if (nativeLoss !== null) return;
    state.failures.delete(id);
    ready = true;
    if (dirtyTicks.size > 0 || overflowGeneration > 0) schedule();
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        if (!ready && nativeLoss !== null) queueLoss(nativeLoss);
      }),
    ),
    Effect.onError(() => drainClose(close)),
  );
});

const stopWorkspaceFileWatchIn = Effect.fn("WorkspaceFileWatch.stop")(function* (
  state: WatchState,
  subscriptionId: ObservationSubscriptionId,
) {
  yield* state.locks.withLock(
    subscriptionId,
    Effect.suspend(() => {
      state.failures.delete(subscriptionId);
      const session = state.sessions.get(subscriptionId);
      return session === undefined ? Effect.void : drainClose(session.close);
    }),
  );
});

export function makeWorkspaceFileWatcher() {
  const state = makeWatchState();
  return {
    handleCount: () => state.handles,
    start: (
      subscription: ObservationSubscription,
      reads: WorkspaceFileObservationReads,
      options?: WorkspaceFileWatchOptions,
    ) => startWorkspaceFileWatchIn(state, subscription, reads, options),
    stop: (subscriptionId: ObservationSubscriptionId) =>
      stopWorkspaceFileWatchIn(state, subscriptionId),
    pruneReceipts: (
      activeIds: ReadonlySet<ObservationSubscriptionId>,
      retainedIds: ReadonlySet<ObservationSubscriptionId>,
    ) => {
      for (const id of state.failures.keys()) if (!activeIds.has(id)) state.failures.delete(id);
      for (const id of state.interruptions.keys())
        if (!retainedIds.has(id)) state.interruptions.delete(id);
    },
    readReceipt: (
      id: ObservationSubscriptionId,
      version: EntityVersion,
    ): WatchReceipt | undefined => {
      const session = state.sessions.get(id);
      if (session?.version === version) return session.receipt();
      const failed = state.failures.get(id);
      return failed?.version === version ? { state: "failed", failure: failed.failure } : undefined;
    },
  };
}
