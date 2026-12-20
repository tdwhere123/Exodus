import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import type { OrchestrationV2AppThread } from "@exodus/contracts/execution";
import type { ProviderSessionId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";

export type SessionIdleClass = "interactive" | "background_worker" | "observation_rule";

export type MemoryPressureLevel = "normal" | "low" | "critical";

export type IdleEvictionReason = "pool_cap" | "low_memory" | "critical_memory_skip_compaction";

export const DEFAULT_INTERACTIVE_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_WORKER_IDLE_TIMEOUT_MS = 60 * 1000;
export const DEFAULT_OBSERVATION_RULE_IDLE_TIMEOUT_MS = 60 * 1000;
export const DEFAULT_MAX_WARM_IDLE_SESSIONS = 4;
export const DEFAULT_LOW_MEMORY_THRESHOLD_BYTES = Math.round(1.5 * 1024 * 1024 * 1024);
export const DEFAULT_CRITICAL_MEMORY_THRESHOLD_BYTES = 512 * 1024 * 1024;
const DEFAULT_LOW_MEMORY_RATIO = 0.15;
const DEFAULT_CRITICAL_MEMORY_RATIO = 0.05;

export interface IdleSessionPoolOptions {
  readonly idleTimeoutMs?: number | undefined;
  readonly workerIdleTimeoutMs?: number | undefined;
  readonly observationRuleIdleTimeoutMs?: number | undefined;
  readonly maxWarmIdleSessions?: number | undefined;
  readonly lowMemoryThresholdBytes?: number | undefined;
  readonly criticalMemoryThresholdBytes?: number | undefined;
  readonly lowMemoryRatio?: number | undefined;
  readonly criticalMemoryRatio?: number | undefined;
}

export interface ResolvedIdleSessionPoolPolicy {
  readonly interactiveIdleTimeoutMs: number;
  readonly workerIdleTimeoutMs: number;
  readonly observationRuleIdleTimeoutMs: number;
  readonly maxWarmIdleSessions: number;
  readonly lowMemoryThresholdBytes: number | undefined;
  readonly criticalMemoryThresholdBytes: number | undefined;
  readonly lowMemoryRatio: number;
  readonly criticalMemoryRatio: number;
}

export interface ThreadIdleClassificationInput {
  readonly thread?:
    | Pick<
        OrchestrationV2AppThread,
        "createdBy" | "creationSource" | "lineage" | "delegatedFrom" | "workflowRun"
      >
    | null
    | undefined;
  readonly isWorkerBinding?: boolean | undefined;
  readonly hasScheduledTaskMessage?: boolean | undefined;
}

export interface MemoryWatermarks {
  readonly lowBytes: number;
  readonly criticalBytes: number;
}

export interface IdleSessionCandidate {
  readonly providerSessionId: ProviderSessionId;
  readonly sessionIdleClass: SessionIdleClass;
  readonly busyTurns: number;
  readonly compactionPending: boolean;
  readonly compactionInFlight: boolean;
  readonly lastIdleAtMs: number;
  readonly idleSeq?: number;
}

export interface IdleSessionEntryLike {
  readonly runtime: { readonly providerSessionId: ProviderSessionId };
  readonly busyTurns: { readonly size: number };
  readonly idleClass: SessionIdleClass;
  readonly compactionPending: boolean;
  readonly compactionInFlight: boolean;
  readonly lastIdleAtMs: number;
  readonly idleSeq: number;
}

export interface IdleSessionEvictionPlanItem {
  readonly providerSessionId: ProviderSessionId;
  readonly reason: IdleEvictionReason;
  readonly skipOptionalCompaction: boolean;
  readonly sessionIdleClass: SessionIdleClass;
}

export interface IdleSessionEvictionPolicyInput extends IdleSessionPoolOptions {
  readonly memory?: Pick<HostResourcesSnapshot, "availableMemoryBytes" | "totalMemoryBytes"> | null;
  readonly preserveProviderSessionId?: ProviderSessionId;
}

export interface CompactionStatePatch {
  readonly compactionPending?: boolean;
  readonly compactionInFlight?: boolean;
}

export interface IdleSessionEntryState {
  readonly idleSeq: number;
  readonly lastIdleAtMs: number;
  readonly idleClass: SessionIdleClass;
  readonly explicitIdleClass: boolean;
  readonly compactionPending: boolean;
  readonly compactionInFlight: boolean;
}

export function createIdleSessionEntryState(
  idleClass: SessionIdleClass,
  explicit: boolean,
  nowMs: number,
  idleSeq: number,
): IdleSessionEntryState {
  return {
    idleSeq,
    lastIdleAtMs: nowMs,
    idleClass,
    explicitIdleClass: explicit,
    compactionPending: false,
    compactionInFlight: false,
  };
}

export function createInitialSessionEntryFields(input: {
  readonly threadId: ThreadId;
  readonly idleClass: SessionIdleClass;
  readonly explicitIdleClass: boolean;
  readonly nowMs: number;
  readonly idleSeq: number;
  readonly mcpCredentialId: string | undefined;
}) {
  return {
    ...createIdleSessionEntryState(
      input.idleClass,
      input.explicitIdleClass,
      input.nowMs,
      input.idleSeq,
    ),
    threadId: input.threadId,
    loadedProviderThreadKey: undefined as string | undefined,
    mcpCredentialId: input.mcpCredentialId,
    idleGeneration: 0,
    busyTurns: new Set<string>(),
    idleFiber: null,
  };
}

export function withIdleClass<State extends IdleSessionEntryState>(
  state: State,
  idleClass: SessionIdleClass,
  explicit: boolean,
): State {
  if (!explicit && (state.explicitIdleClass || state.idleClass === "background_worker"))
    return state;
  if (state.idleClass === idleClass && (!explicit || state.explicitIdleClass)) return state;
  return { ...state, idleClass, explicitIdleClass: explicit || state.explicitIdleClass };
}

export function applyCompactionStatePatch<State extends IdleSessionEntryState>(
  state: State,
  patch: CompactionStatePatch,
): State {
  const compactionPending = patch.compactionPending ?? state.compactionPending;
  const compactionInFlight = patch.compactionInFlight ?? state.compactionInFlight;
  if (
    compactionPending === state.compactionPending &&
    compactionInFlight === state.compactionInFlight
  ) {
    return state;
  }
  return { ...state, compactionPending, compactionInFlight };
}

export function markEntryBusyState<State extends IdleSessionEntryState>(
  state: State,
  idleClass?: SessionIdleClass,
): State {
  const nextClassState = idleClass !== undefined ? withIdleClass(state, idleClass, false) : state;
  return applyCompactionStatePatch(nextClassState, { compactionPending: false });
}

export function markEntryIdleState<State extends IdleSessionEntryState>(
  state: State,
  lastIdleAtMs: number,
  idleSeq: number,
): State {
  return { ...state, lastIdleAtMs, idleSeq };
}

export function shouldSkipMemoryCompaction(
  skippedCompactionRuns: ReadonlyMap<ThreadId, RunId | null>,
  threadId: ThreadId | null,
  settledRunId: RunId,
): boolean {
  if (threadId === null) return false;
  const skipped = skippedCompactionRuns.get(threadId);
  return skipped === settledRunId || skipped === null;
}

export function beginIdleCompactionMap<
  Entry extends IdleSessionEntryState & {
    readonly runtime: Runtime;
    readonly busyTurns: { readonly size: number };
  },
  Runtime,
>(
  current: ReadonlyMap<string, Entry>,
  key: string,
): readonly [Runtime | undefined, Map<string, Entry>] {
  const entry = current.get(key);
  if (entry === undefined || entry.busyTurns.size > 0 || entry.compactionInFlight) {
    return [undefined, new Map(current)] as const;
  }
  return [
    entry.runtime,
    new Map(current).set(key, applyCompactionStatePatch(entry, { compactionInFlight: true })),
  ] as const;
}

export function finishIdleCompactionEntry<
  Entry extends IdleSessionEntryState & { readonly runtime: Runtime },
  Runtime,
>(entry: Entry, markedRuntime: Runtime): Entry {
  return entry.runtime === markedRuntime
    ? applyCompactionStatePatch(entry, { compactionInFlight: false, compactionPending: false })
    : entry;
}

export function hasEvictableIdleCandidate(
  candidates: ReadonlyArray<IdleSessionCandidate>,
  preserveProviderSessionId?: ProviderSessionId,
): boolean {
  return candidates.some(
    (c) =>
      c.busyTurns === 0 &&
      !c.compactionInFlight &&
      c.providerSessionId !== preserveProviderSessionId,
  );
}

export function recordSkippedCompaction(
  target: Map<ThreadId, RunId | null>,
  threadIds: Iterable<ThreadId>,
  runId: RunId | null,
): void {
  for (const threadId of threadIds) {
    target.set(threadId, runId);
  }
}

export function withSkippedCompaction(
  current: ReadonlyMap<ThreadId, RunId | null>,
  threadIds: Iterable<ThreadId>,
  runId: RunId | null,
): ReadonlyMap<ThreadId, RunId | null> {
  const next = new Map(current);
  recordSkippedCompaction(next, threadIds, runId);
  return next;
}

export function withoutSkippedCompaction(
  current: ReadonlyMap<ThreadId, RunId | null>,
  threadIds: Iterable<ThreadId>,
): ReadonlyMap<ThreadId, RunId | null> {
  let next: Map<ThreadId, RunId | null> | undefined;
  for (const id of threadIds) {
    if (!current.has(id)) continue;
    next ??= new Map(current);
    next.delete(id);
  }
  return next ?? current;
}

export function updateMapEntry<K, V>(
  current: Map<K, V>,
  key: K,
  update: (entry: V) => V,
): Map<K, V> {
  const entry = current.get(key);
  if (entry === undefined) return current;
  const next = update(entry);
  return next === entry ? current : new Map(current).set(key, next);
}

export function isEntryIdleEvictable(
  entry:
    | { readonly busyTurns: { readonly size: number }; readonly compactionInFlight: boolean }
    | undefined,
): boolean {
  return entry !== undefined && entry.busyTurns.size === 0 && !entry.compactionInFlight;
}

function clampNonNegativeRatio(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

function sanitizeOptionalBytes(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.floor(value));
}

function scaleClassTimeoutMs(
  explicitMs: number | undefined,
  baseInteractiveMs: number | undefined,
  interactiveMs: number,
  defaultClassMs: number,
): number {
  if (explicitMs !== undefined) return Math.max(1, Math.floor(explicitMs));
  if (baseInteractiveMs === undefined) return defaultClassMs;
  const scaled = Math.round(interactiveMs * (defaultClassMs / DEFAULT_INTERACTIVE_IDLE_TIMEOUT_MS));
  return Math.max(1, Math.min(interactiveMs, scaled));
}

/** Resolves role-aware idle timeouts, pool cap, and low-memory watermarks from layer options. */
export function resolveIdleSessionPoolPolicy(
  options: IdleSessionPoolOptions = {},
): ResolvedIdleSessionPoolPolicy {
  const interactiveIdleTimeoutMs = Math.max(
    1,
    Math.floor(options.idleTimeoutMs ?? DEFAULT_INTERACTIVE_IDLE_TIMEOUT_MS),
  );
  const lowMemoryRatio = clampNonNegativeRatio(options.lowMemoryRatio, DEFAULT_LOW_MEMORY_RATIO);
  const criticalMemoryRatio = Math.min(
    lowMemoryRatio,
    clampNonNegativeRatio(options.criticalMemoryRatio, DEFAULT_CRITICAL_MEMORY_RATIO),
  );
  return {
    interactiveIdleTimeoutMs,
    workerIdleTimeoutMs: scaleClassTimeoutMs(
      options.workerIdleTimeoutMs,
      options.idleTimeoutMs,
      interactiveIdleTimeoutMs,
      DEFAULT_WORKER_IDLE_TIMEOUT_MS,
    ),
    observationRuleIdleTimeoutMs: scaleClassTimeoutMs(
      options.observationRuleIdleTimeoutMs,
      options.idleTimeoutMs,
      interactiveIdleTimeoutMs,
      DEFAULT_OBSERVATION_RULE_IDLE_TIMEOUT_MS,
    ),
    maxWarmIdleSessions: Math.max(
      0,
      Math.floor(options.maxWarmIdleSessions ?? DEFAULT_MAX_WARM_IDLE_SESSIONS),
    ),
    lowMemoryThresholdBytes: sanitizeOptionalBytes(options.lowMemoryThresholdBytes),
    criticalMemoryThresholdBytes: sanitizeOptionalBytes(options.criticalMemoryThresholdBytes),
    lowMemoryRatio,
    criticalMemoryRatio,
  };
}

/** Classifies a thread into interactive, background_worker, or observation_rule for idle TTL governance. */
export function classifyThreadIdleClass(input: ThreadIdleClassificationInput): SessionIdleClass {
  const { thread } = input;
  if (
    input.isWorkerBinding === true ||
    thread?.lineage.relationshipToParent === "subagent" ||
    thread?.delegatedFrom != null ||
    thread?.lineage.workflowStep === true ||
    thread?.workflowRun !== undefined
  ) {
    return "background_worker";
  }
  if (
    input.hasScheduledTaskMessage === true ||
    (thread?.createdBy === "agent" && thread.creationSource === "server")
  ) {
    return "observation_rule";
  }
  return "interactive";
}

/** Returns the idle unload TTL in milliseconds for a single idle class. */
export function idleTimeoutForClass(
  idleClass: SessionIdleClass,
  policy: Pick<
    ResolvedIdleSessionPoolPolicy,
    "interactiveIdleTimeoutMs" | "workerIdleTimeoutMs" | "observationRuleIdleTimeoutMs"
  >,
): number {
  switch (idleClass) {
    case "interactive":
      return policy.interactiveIdleTimeoutMs;
    case "background_worker":
      return policy.workerIdleTimeoutMs;
    case "observation_rule":
      return policy.observationRuleIdleTimeoutMs;
  }
}

export function resolveEntryIdleTimeout(
  state: Pick<IdleSessionEntryState, "idleClass">,
  policy: Pick<
    ResolvedIdleSessionPoolPolicy,
    "interactiveIdleTimeoutMs" | "workerIdleTimeoutMs" | "observationRuleIdleTimeoutMs"
  >,
): number {
  return idleTimeoutForClass(state.idleClass, policy);
}

/** Computes effective moderate and critical low-memory byte watermarks for the given host total memory. */
export function resolveMemoryWatermarks(
  totalMemoryBytes: number,
  policy: Pick<
    ResolvedIdleSessionPoolPolicy,
    | "lowMemoryThresholdBytes"
    | "criticalMemoryThresholdBytes"
    | "lowMemoryRatio"
    | "criticalMemoryRatio"
  > = resolveIdleSessionPoolPolicy(),
): MemoryWatermarks | null {
  if (!Number.isFinite(totalMemoryBytes) || totalMemoryBytes <= 0) return null;
  const lowBytes =
    policy.lowMemoryThresholdBytes ??
    Math.min(
      DEFAULT_LOW_MEMORY_THRESHOLD_BYTES,
      Math.floor(totalMemoryBytes * policy.lowMemoryRatio),
    );
  const rawCriticalBytes =
    policy.criticalMemoryThresholdBytes ??
    Math.min(
      DEFAULT_CRITICAL_MEMORY_THRESHOLD_BYTES,
      Math.floor(totalMemoryBytes * policy.criticalMemoryRatio),
    );
  return {
    lowBytes,
    criticalBytes: Math.min(lowBytes, rawCriticalBytes),
  };
}

/** Classifies current host memory snapshot into normal, low, or critical pressure levels. */
export function classifyMemoryPressure(
  memory:
    | Pick<HostResourcesSnapshot, "availableMemoryBytes" | "totalMemoryBytes">
    | null
    | undefined,
  policy: Pick<
    ResolvedIdleSessionPoolPolicy,
    | "lowMemoryThresholdBytes"
    | "criticalMemoryThresholdBytes"
    | "lowMemoryRatio"
    | "criticalMemoryRatio"
  > = resolveIdleSessionPoolPolicy(),
): MemoryPressureLevel {
  if (
    memory == null ||
    !Number.isFinite(memory.availableMemoryBytes) ||
    memory.availableMemoryBytes < 0
  ) {
    return "normal";
  }
  const watermarks = resolveMemoryWatermarks(memory.totalMemoryBytes, policy);
  if (watermarks === null) return "normal";
  if (memory.availableMemoryBytes < watermarks.criticalBytes) return "critical";
  if (memory.availableMemoryBytes < watermarks.lowBytes) return "low";
  return "normal";
}

export function shouldStopCriticalEviction(
  reason: IdleEvictionReason,
  executedCount: number,
  memory: IdleSessionEvictionPolicyInput["memory"],
  policy: ResolvedIdleSessionPoolPolicy,
): boolean {
  return (
    reason === "critical_memory_skip_compaction" &&
    executedCount > 0 &&
    classifyMemoryPressure(memory, policy) !== "critical"
  );
}

function compareLruCandidates(left: IdleSessionCandidate, right: IdleSessionCandidate): number {
  if (left.idleSeq !== undefined && right.idleSeq !== undefined) {
    return (
      left.idleSeq - right.idleSeq ||
      left.lastIdleAtMs - right.lastIdleAtMs ||
      String(left.providerSessionId).localeCompare(String(right.providerSessionId))
    );
  }
  return (
    left.lastIdleAtMs - right.lastIdleAtMs ||
    (left.idleSeq ?? 0) - (right.idleSeq ?? 0) ||
    String(left.providerSessionId).localeCompare(String(right.providerSessionId))
  );
}

/** Maps live session entries into pure candidates for pool eviction planning. */
export function buildIdleSessionCandidates(
  entries: Iterable<IdleSessionEntryLike>,
): ReadonlyArray<IdleSessionCandidate> {
  const candidates: Array<IdleSessionCandidate> = [];
  for (const entry of entries) {
    candidates.push({
      providerSessionId: entry.runtime.providerSessionId,
      sessionIdleClass: entry.idleClass,
      busyTurns: entry.busyTurns.size,
      compactionPending: entry.compactionPending,
      compactionInFlight: entry.compactionInFlight,
      lastIdleAtMs: entry.lastIdleAtMs,
      idleSeq: entry.idleSeq,
    });
  }
  return candidates;
}

/**
 * Plans deterministic LRU evictions across idle provider sessions.
 *
 * Hard invariant: sessions with active turns (`busyTurns > 0`) or in-flight idle
 * compaction (`compactionInFlight === true`) are never selected for eviction.
 */
export function planIdleSessionEvictions(
  candidates: ReadonlyArray<IdleSessionCandidate>,
  policyInput: IdleSessionEvictionPolicyInput,
): ReadonlyArray<IdleSessionEvictionPlanItem> {
  const policy = resolveIdleSessionPoolPolicy(policyInput);
  const pressure = classifyMemoryPressure(policyInput.memory, policy);
  const idlePool = candidates.filter(
    (candidate) => candidate.busyTurns === 0 && !candidate.compactionInFlight,
  );
  const evictable = idlePool.filter(
    (candidate) => candidate.providerSessionId !== policyInput.preserveProviderSessionId,
  );
  if (evictable.length === 0) return [];

  const plan: Array<IdleSessionEvictionPlanItem> = [];
  const plannedIds = new Set<ProviderSessionId>();
  const select = (
    candidate: IdleSessionCandidate,
    reason: IdleEvictionReason,
    skipCompaction: boolean,
  ) => {
    plannedIds.add(candidate.providerSessionId);
    plan.push({
      providerSessionId: candidate.providerSessionId,
      reason,
      skipOptionalCompaction: skipCompaction,
      sessionIdleClass: candidate.sessionIdleClass,
    });
  };

  if (pressure === "low" || pressure === "critical") {
    const nonPending = evictable
      .filter((candidate) => !candidate.compactionPending)
      .toSorted(compareLruCandidates);
    for (const candidate of nonPending) {
      select(candidate, "low_memory", false);
    }
  }

  const remainingAfterLowMemory = idlePool.length - plannedIds.size;
  if (pressure !== "critical" && remainingAfterLowMemory > policy.maxWarmIdleSessions) {
    const excess = remainingAfterLowMemory - policy.maxWarmIdleSessions;
    const poolCapCandidates = evictable
      .filter((candidate) => !plannedIds.has(candidate.providerSessionId))
      .toSorted(
        (left, right) =>
          Number(left.compactionPending) - Number(right.compactionPending) ||
          compareLruCandidates(left, right),
      );
    for (const candidate of poolCapCandidates.slice(0, excess)) {
      select(candidate, "pool_cap", false);
    }
  }

  if (pressure === "critical") {
    const remainingCritical = evictable
      .filter((candidate) => !plannedIds.has(candidate.providerSessionId))
      .toSorted(compareLruCandidates);
    for (const candidate of remainingCritical) {
      select(candidate, "critical_memory_skip_compaction", candidate.compactionPending);
    }
  }

  return plan;
}

/** Human-readable release detail corresponding to an idle session eviction reason. */
export function evictionDetailForReason(reason: IdleEvictionReason): string {
  switch (reason) {
    case "pool_cap":
      return "Evicted idle provider session due to warm idle pool capacity limit.";
    case "low_memory":
      return "Evicted idle provider session due to low host memory pressure.";
    case "critical_memory_skip_compaction":
      return "Evicted idle provider session due to critical host memory pressure; skipped optional idle compaction.";
  }
}
