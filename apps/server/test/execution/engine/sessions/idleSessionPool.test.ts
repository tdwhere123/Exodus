import { assert, describe, it } from "@effect/vitest";
import {
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";

import {
  DEFAULT_CRITICAL_MEMORY_THRESHOLD_BYTES,
  DEFAULT_INTERACTIVE_IDLE_TIMEOUT_MS,
  DEFAULT_LOW_MEMORY_THRESHOLD_BYTES,
  DEFAULT_MAX_WARM_IDLE_SESSIONS,
  DEFAULT_OBSERVATION_RULE_IDLE_TIMEOUT_MS,
  DEFAULT_WORKER_IDLE_TIMEOUT_MS,
  applyCompactionStatePatch,
  beginIdleCompactionMap,
  buildIdleSessionCandidates,
  classifyMemoryPressure,
  classifyThreadIdleClass,
  createIdleSessionEntryState,
  createInitialSessionEntryFields,
  detachThreadEntryState,
  evictionDetailForReason,
  finishIdleCompactionEntry,
  hasEvictableIdleCandidate,
  idleTimeoutForClass,
  idleTimeoutForClasses,
  isEntryIdleEvictable,
  markEntryBusyState,
  markEntryIdleState,
  planIdleSessionEvictions,
  recordSkippedCompaction,
  resolveEntryIdleTimeout,
  resolveIdleSessionPoolPolicy,
  resolveMemoryWatermarks,
  resolveSessionIdleClass,
  resolveThreadEntryIdleTimeout,
  shouldSkipMemoryCompaction,
  shouldStopCriticalEviction,
  withThreadIdleClass,
  withoutThreadIdleClass,
  type IdleSessionCandidate,
  type SessionIdleClass,
} from "../../../../src/execution/engine/sessions/idleSessionPool.ts";

const GiB = 1024 * 1024 * 1024;
const MiB = 1024 * 1024;

const sid = (name: string) => ProviderSessionId.make(name);

function candidate(
  name: string,
  overrides: Partial<Omit<IdleSessionCandidate, "providerSessionId">> = {},
): IdleSessionCandidate {
  return {
    providerSessionId: sid(name),
    sessionIdleClass: "interactive",
    busyTurns: 0,
    compactionPending: false,
    compactionInFlight: false,
    lastIdleAtMs: 1_000,
    idleSeq: 0,
    ...overrides,
  };
}

describe("idleSessionPool", () => {
  it("resolves default TTLs and scales worker/observation TTLs proportionally when idleTimeoutMs is overridden", () => {
    const defaults = resolveIdleSessionPoolPolicy();
    assert.equal(defaults.interactiveIdleTimeoutMs, DEFAULT_INTERACTIVE_IDLE_TIMEOUT_MS);
    assert.equal(defaults.workerIdleTimeoutMs, DEFAULT_WORKER_IDLE_TIMEOUT_MS);
    assert.equal(defaults.observationRuleIdleTimeoutMs, DEFAULT_OBSERVATION_RULE_IDLE_TIMEOUT_MS);
    assert.equal(defaults.maxWarmIdleSessions, DEFAULT_MAX_WARM_IDLE_SESSIONS);

    const scaled = resolveIdleSessionPoolPolicy({ idleTimeoutMs: 1_000 });
    assert.equal(scaled.interactiveIdleTimeoutMs, 1_000);
    assert.equal(scaled.workerIdleTimeoutMs, 100);
    assert.equal(scaled.observationRuleIdleTimeoutMs, 100);

    const explicit = resolveIdleSessionPoolPolicy({
      idleTimeoutMs: 1_000,
      workerIdleTimeoutMs: 250,
      observationRuleIdleTimeoutMs: 300,
      maxWarmIdleSessions: 2,
    });
    assert.equal(idleTimeoutForClass("interactive", explicit), 1_000);
    assert.equal(idleTimeoutForClass("background_worker", explicit), 250);
    assert.equal(idleTimeoutForClass("observation_rule", explicit), 300);
    assert.equal(explicit.maxWarmIdleSessions, 2);
    assert.equal(idleTimeoutForClasses(["background_worker", "interactive"], explicit), 1_000);
    assert.equal(idleTimeoutForClasses(["background_worker", "observation_rule"], explicit), 300);
    assert.equal(idleTimeoutForClasses([], explicit), 1_000);
  });

  it("classifies worker, observation-rule, and interactive threads accurately", () => {
    const baseThread = {
      createdBy: "user" as const,
      creationSource: "web" as const,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: ThreadId.make("root"),
      },
      delegatedFrom: undefined,
      workflowRun: undefined,
    };

    assert.equal(classifyThreadIdleClass({ thread: baseThread }), "interactive");
    assert.equal(
      classifyThreadIdleClass({ isWorkerBinding: true, thread: baseThread }),
      "background_worker",
    );
    assert.equal(
      classifyThreadIdleClass({
        thread: {
          ...baseThread,
          lineage: { ...baseThread.lineage, relationshipToParent: "subagent" },
        },
      }),
      "background_worker",
    );
    assert.equal(
      classifyThreadIdleClass({
        thread: { ...baseThread, lineage: { ...baseThread.lineage, workflowStep: true } },
      }),
      "background_worker",
    );
    assert.equal(
      classifyThreadIdleClass({ hasScheduledTaskMessage: true, thread: baseThread }),
      "observation_rule",
    );
    assert.equal(
      classifyThreadIdleClass({
        thread: { ...baseThread, createdBy: "agent", creationSource: "server" },
      }),
      "observation_rule",
    );
    assert.equal(resolveSessionIdleClass(["background_worker", "interactive"]), "interactive");
    assert.equal(
      resolveSessionIdleClass(["background_worker", "observation_rule"]),
      "observation_rule",
    );
    assert.equal(resolveSessionIdleClass(["background_worker"]), "background_worker");
  });

  it("computes memory watermarks respecting both fixed caps and percentage ratios", () => {
    const policy = resolveIdleSessionPoolPolicy();

    // 16 GiB host uses the fixed 1.5 GiB / 512 MiB caps.
    assert.deepEqual(resolveMemoryWatermarks(16 * GiB, policy), {
      lowBytes: DEFAULT_LOW_MEMORY_THRESHOLD_BYTES,
      criticalBytes: DEFAULT_CRITICAL_MEMORY_THRESHOLD_BYTES,
    });
    // 4 GiB cgroup scales down to 15% / 5%.
    assert.deepEqual(resolveMemoryWatermarks(4 * GiB, policy), {
      lowBytes: Math.floor(4 * GiB * 0.15),
      criticalBytes: Math.floor(4 * GiB * 0.05),
    });
    assert.isNull(resolveMemoryWatermarks(0, policy));

    assert.equal(
      classifyMemoryPressure({ availableMemoryBytes: 2 * GiB, totalMemoryBytes: 16 * GiB }, policy),
      "normal",
    );
    assert.equal(
      classifyMemoryPressure({ availableMemoryBytes: GiB, totalMemoryBytes: 16 * GiB }, policy),
      "low",
    );
    assert.equal(
      classifyMemoryPressure(
        { availableMemoryBytes: 256 * MiB, totalMemoryBytes: 16 * GiB },
        policy,
      ),
      "critical",
    );
    assert.equal(classifyMemoryPressure(null, policy), "normal");
  });

  it("evicts least-recently-used idle sessions past maxWarmIdleSessions while preserving newer idle and busy sessions", () => {
    const plan = planIdleSessionEvictions(
      [
        candidate("busy-oldest", { busyTurns: 1, lastIdleAtMs: 100 }),
        candidate("idle-1", { lastIdleAtMs: 200, idleSeq: 1 }),
        candidate("idle-2", { lastIdleAtMs: 200, idleSeq: 2 }),
        candidate("idle-3", { lastIdleAtMs: 300, idleSeq: 3 }),
        candidate("idle-4", { lastIdleAtMs: 400, idleSeq: 4 }),
        candidate("idle-5-newest", { lastIdleAtMs: 500, idleSeq: 5 }),
      ],
      {
        maxWarmIdleSessions: 4,
        memory: { availableMemoryBytes: 8 * GiB, totalMemoryBytes: 16 * GiB },
        preserveProviderSessionId: sid("idle-5-newest"),
      },
    );

    assert.deepEqual(plan, [
      {
        providerSessionId: sid("idle-1"),
        reason: "pool_cap",
        skipOptionalCompaction: false,
        sessionIdleClass: "interactive",
      },
    ]);
  });

  it("evicts the earlier idle sequence when wall-clock lastIdleAtMs is inverted", () => {
    const plan = planIdleSessionEvictions(
      [
        candidate("later-wall", { lastIdleAtMs: 5_000, idleSeq: 1 }),
        candidate("earlier-wall", { lastIdleAtMs: 100, idleSeq: 2 }),
      ],
      {
        maxWarmIdleSessions: 1,
        memory: { availableMemoryBytes: 8 * GiB, totalMemoryBytes: 16 * GiB },
      },
    );

    assert.deepEqual(plan, [
      {
        providerSessionId: sid("later-wall"),
        reason: "pool_cap",
        skipOptionalCompaction: false,
        sessionIdleClass: "interactive",
      },
    ]);
  });

  it("evicts non-compaction-pending LRU idle sessions under moderate low memory while preserving compactionPending, compactionInFlight, and busy runs", () => {
    const plan = planIdleSessionEvictions(
      [
        candidate("busy-run", { busyTurns: 2, lastIdleAtMs: 100 }),
        candidate("compacting-now", { compactionInFlight: true, lastIdleAtMs: 110 }),
        candidate("compaction-pending", { compactionPending: true, lastIdleAtMs: 120 }),
        candidate("worker-idle-old", {
          sessionIdleClass: "background_worker",
          lastIdleAtMs: 200,
          idleSeq: 1,
        }),
        candidate("interactive-idle-new", {
          sessionIdleClass: "interactive",
          lastIdleAtMs: 300,
          idleSeq: 2,
        }),
      ],
      {
        maxWarmIdleSessions: 4,
        memory: { availableMemoryBytes: GiB, totalMemoryBytes: 16 * GiB },
      },
    );

    assert.deepEqual(plan, [
      {
        providerSessionId: sid("worker-idle-old"),
        reason: "low_memory",
        skipOptionalCompaction: false,
        sessionIdleClass: "background_worker",
      },
      {
        providerSessionId: sid("interactive-idle-new"),
        reason: "low_memory",
        skipOptionalCompaction: false,
        sessionIdleClass: "interactive",
      },
    ]);
  });

  it.each([8 * GiB, GiB])(
    "preserves optional compaction when capping the pool at %i bytes available",
    (availableMemoryBytes) => {
      const plan = planIdleSessionEvictions(
        [
          candidate("pending-old", { compactionPending: true, lastIdleAtMs: 100 }),
          candidate("regular", { lastIdleAtMs: 200 }),
          candidate("pending-new", { compactionPending: true, lastIdleAtMs: 300 }),
        ],
        {
          maxWarmIdleSessions: 1,
          memory: { availableMemoryBytes, totalMemoryBytes: 16 * GiB },
        },
      );
      assert.deepEqual(
        plan.map((item) => [item.providerSessionId, item.skipOptionalCompaction]),
        [
          [sid("regular"), false],
          [sid("pending-old"), false],
        ],
      );
      assert.equal(plan[1]?.reason, "pool_cap");
    },
  );

  it("evicts non-compaction-pending sessions first under critical memory, then compactionPending with skipOptionalCompaction, while never evicting busy or compactionInFlight sessions", () => {
    const plan = planIdleSessionEvictions(
      [
        candidate("busy-run", { busyTurns: 1, lastIdleAtMs: 50 }),
        candidate("compacting-in-flight", {
          compactionInFlight: true,
          compactionPending: true,
          lastIdleAtMs: 60,
        }),
        candidate("pending-old", { compactionPending: true, lastIdleAtMs: 100, idleSeq: 1 }),
        candidate("pending-new", { compactionPending: true, lastIdleAtMs: 400, idleSeq: 4 }),
        candidate("regular-old", { compactionPending: false, lastIdleAtMs: 200, idleSeq: 2 }),
        candidate("regular-new", { compactionPending: false, lastIdleAtMs: 300, idleSeq: 3 }),
      ],
      {
        maxWarmIdleSessions: 1,
        memory: { availableMemoryBytes: 256 * MiB, totalMemoryBytes: 16 * GiB },
      },
    );

    assert.deepEqual(plan, [
      {
        providerSessionId: sid("regular-old"),
        reason: "low_memory",
        skipOptionalCompaction: false,
        sessionIdleClass: "interactive",
      },
      {
        providerSessionId: sid("regular-new"),
        reason: "low_memory",
        skipOptionalCompaction: false,
        sessionIdleClass: "interactive",
      },
      {
        providerSessionId: sid("pending-old"),
        reason: "critical_memory_skip_compaction",
        skipOptionalCompaction: true,
        sessionIdleClass: "interactive",
      },
      {
        providerSessionId: sid("pending-new"),
        reason: "critical_memory_skip_compaction",
        skipOptionalCompaction: true,
        sessionIdleClass: "interactive",
      },
    ]);
  });

  it("builds candidates from live session entries and provides distinct eviction details", () => {
    const threadA = ThreadId.make("thread-a");
    const threadB = ThreadId.make("thread-b");
    const candidates = buildIdleSessionCandidates([
      {
        runtime: { providerSessionId: sid("s-worker") },
        busyTurns: new Set(),
        idleClassByThread: new Map<ThreadId, SessionIdleClass>([[threadA, "background_worker"]]),
        compactionPending: false,
        compactionInFlight: false,
        lastIdleAtMs: 500,
        idleSeq: 7,
        pinnedSinceMs: null,
      },
      {
        runtime: { providerSessionId: sid("s-mixed") },
        busyTurns: new Set(["turn-1"]),
        idleClassByThread: new Map<ThreadId, SessionIdleClass>([
          [threadA, "observation_rule"],
          [threadB, "interactive"],
        ]),
        compactionPending: true,
        compactionInFlight: true,
        lastIdleAtMs: 600,
        idleSeq: 8,
        pinnedSinceMs: 550,
      },
    ]);

    assert.deepEqual(candidates, [
      {
        providerSessionId: sid("s-worker"),
        sessionIdleClass: "background_worker",
        busyTurns: 0,
        compactionPending: false,
        compactionInFlight: false,
        lastIdleAtMs: 500,
        idleSeq: 7,
        pinned: false,
      },
      {
        providerSessionId: sid("s-mixed"),
        sessionIdleClass: "interactive",
        busyTurns: 1,
        compactionPending: true,
        compactionInFlight: true,
        lastIdleAtMs: 600,
        idleSeq: 8,
        pinned: true,
      },
    ]);
    assert.include(evictionDetailForReason("pool_cap"), "capacity");
    assert.include(evictionDetailForReason("low_memory"), "low host memory");
    assert.include(evictionDetailForReason("critical_memory_skip_compaction"), "critical");
  });

  it("tracks per-thread explicit and sticky idle class overrides in entry state helpers", () => {
    const threadA = ThreadId.make("thread-a");
    const threadB = ThreadId.make("thread-b");
    const initial = createIdleSessionEntryState(threadA, "background_worker", false, 1_000, 1);

    assert.equal(initial.idleSeq, 1);
    assert.equal(initial.lastIdleAtMs, 1_000);
    assert.equal(initial.compactionPending, false);
    assert.equal(initial.compactionInFlight, false);
    assert.equal(initial.idleClassByThread.get(threadA), "background_worker");
    assert.isUndefined(initial.explicitIdleClassByThread.get(threadA));

    // Inferred interactive never overwrites a sticky inferred background_worker.
    const unchangedSticky = withThreadIdleClass(initial, threadA, "interactive", false);
    assert.strictEqual(unchangedSticky, initial);

    // Explicit interactive overrides sticky inferred background_worker.
    const explicitOverride = withThreadIdleClass(initial, threadA, "interactive", true);
    assert.equal(explicitOverride.idleClassByThread.get(threadA), "interactive");
    assert.equal(explicitOverride.explicitIdleClassByThread.get(threadA), "interactive");

    // Inferred classification cannot clobber an explicit override.
    const protectedExplicit = withThreadIdleClass(
      explicitOverride,
      threadA,
      "observation_rule",
      false,
    );
    assert.strictEqual(protectedExplicit, explicitOverride);

    // Adding and removing a second thread preserves reference equality when absent.
    const withSecond = withThreadIdleClass(explicitOverride, threadB, "observation_rule", false);
    assert.equal(withSecond.idleClassByThread.get(threadB), "observation_rule");
    const removedSecond = withoutThreadIdleClass(withSecond, threadB);
    assert.isUndefined(removedSecond.idleClassByThread.get(threadB));
    assert.strictEqual(withoutThreadIdleClass(removedSecond, threadB), removedSecond);

    const policy = resolveIdleSessionPoolPolicy({
      idleTimeoutMs: 1_000,
      workerIdleTimeoutMs: 120,
      observationRuleIdleTimeoutMs: 240,
    });
    assert.equal(resolveEntryIdleTimeout(withSecond, policy), 1_000);
    assert.equal(resolveThreadEntryIdleTimeout(withSecond, threadB, policy), 240);
    assert.equal(
      resolveThreadEntryIdleTimeout(removedSecond, ThreadId.make("missing"), policy),
      1_000,
    );

    const patched = applyCompactionStatePatch(withSecond, {
      compactionPending: true,
      compactionInFlight: true,
    });
    assert.isTrue(patched.compactionPending);
    assert.isTrue(patched.compactionInFlight);
    assert.strictEqual(applyCompactionStatePatch(patched, {}), patched);

    const busy = markEntryBusyState(patched, threadB, "observation_rule");
    assert.isFalse(busy.compactionPending);
    assert.isTrue(busy.compactionInFlight);

    const idled = markEntryIdleState(busy, 2_500, 9);
    assert.equal(idled.lastIdleAtMs, 2_500);
    assert.equal(idled.idleSeq, 9);
  });

  it("initializes session entries and detaches per-thread state and unload fibers cleanly", () => {
    const threadA = ThreadId.make("thread-a");
    const threadB = ThreadId.make("thread-b");
    const ptA = ProviderThreadId.make("pt-a");
    const ptB = ProviderThreadId.make("pt-b");
    const initial = createInitialSessionEntryFields({
      threadId: threadA,
      idleClass: "background_worker",
      explicitIdleClass: true,
      nowMs: 1_500,
      idleSeq: 3,
      mcpCredentialId: "cred-a",
      supportsMultipleProviderThreads: true,
    });
    assert.isTrue(initial.attachedThreadIds.has(threadA));
    assert.equal(initial.mcpCredentialIdByThread.get(threadA), "cred-a");
    assert.isFalse(initial.compactionPending);
    assert.isFalse(initial.compactionInFlight);

    const populated = {
      ...initial,
      attachedThreadIds: new Set([threadA, threadB]),
      loadedProviderThreadKeyByThread: new Map([
        [threadA, "k-a"],
        [threadB, "k-b"],
      ]),
      linkedEnvironmentsByThread: new Map<ThreadId, boolean | null>([
        [threadA, true],
        [threadB, false],
      ]),
      mcpCredentialIdByThread: new Map([
        [threadA, "cred-a"],
        [threadB, "cred-b"],
      ]),
      idleThreadUnloads: new Map([
        [ptA, { threadId: threadA, fiber: "fiber-a" as const }],
        [ptB, { threadId: threadB, fiber: "fiber-b" as const }],
      ]),
    };

    const softDetach = detachThreadEntryState(populated, threadA);
    assert.isFalse(softDetach.entry.attachedThreadIds.has(threadA));
    assert.isTrue(softDetach.entry.attachedThreadIds.has(threadB));
    assert.isUndefined(softDetach.entry.loadedProviderThreadKeyByThread.get(threadA));
    assert.isUndefined(softDetach.entry.linkedEnvironmentsByThread.get(threadA));
    assert.equal(softDetach.entry.mcpCredentialIdByThread.get(threadA), "cred-a");
    assert.isTrue(softDetach.entry.idleThreadUnloads.has(ptA));
    assert.deepEqual(softDetach.idleUnloadFibers, []);

    const fullDetach = detachThreadEntryState(populated, threadA, {
      revokeMcpCredential: true,
      clearIdleUnloads: true,
    });
    assert.isUndefined(fullDetach.entry.mcpCredentialIdByThread.get(threadA));
    assert.equal(fullDetach.entry.mcpCredentialIdByThread.get(threadB), "cred-b");
    assert.isFalse(fullDetach.entry.idleThreadUnloads.has(ptA));
    assert.isTrue(fullDetach.entry.idleThreadUnloads.has(ptB));
    assert.deepEqual(fullDetach.idleUnloadFibers, ["fiber-a"]);
  });

  it("tracks compaction transitions, skipped compaction records, and critical eviction stop checks", () => {
    const threadA = ThreadId.make("thread-a");
    const run1 = RunId.make("run-1");
    const run2 = RunId.make("run-2");
    const s1 = sid("session-1");
    const runtime1 = { providerSessionId: s1 };
    const baseEntry = {
      ...createIdleSessionEntryState(threadA, "interactive", false, 100, 1),
      runtime: runtime1,
      busyTurns: new Set<string>(),
      compactionPending: true,
      compactionInFlight: false,
    };
    const sessions = new Map<string, typeof baseEntry>([["s1", baseEntry]]);
    assert.isTrue(isEntryIdleEvictable(baseEntry));

    const [marked, updated] = beginIdleCompactionMap(sessions, "s1");
    assert.strictEqual(marked, runtime1);
    const inFlightEntry = updated.get("s1");
    assert.isTrue(inFlightEntry?.compactionInFlight);
    assert.isFalse(isEntryIdleEvictable(inFlightEntry));

    const finished = finishIdleCompactionEntry(inFlightEntry!, runtime1);
    assert.isFalse(finished.compactionInFlight);
    assert.isFalse(finished.compactionPending);
    assert.strictEqual(
      finishIdleCompactionEntry(inFlightEntry!, { providerSessionId: sid("other") }),
      inFlightEntry,
    );

    const skipped = new Map<ThreadId, RunId | null>();
    recordSkippedCompaction(skipped, [threadA], run1);
    assert.isTrue(shouldSkipMemoryCompaction(skipped, threadA, run1));
    assert.isFalse(shouldSkipMemoryCompaction(skipped, threadA, run2));

    assert.isTrue(
      hasEvictableIdleCandidate(
        [candidate("preserve", { busyTurns: 0 }), candidate("evictable", { busyTurns: 0 })],
        sid("preserve"),
      ),
    );
    assert.isFalse(
      hasEvictableIdleCandidate(
        [
          candidate("preserve", { busyTurns: 0 }),
          candidate("busy", { busyTurns: 1 }),
          candidate("compacting", { compactionInFlight: true }),
        ],
        sid("preserve"),
      ),
    );

    const policy = resolveIdleSessionPoolPolicy();
    assert.isTrue(
      shouldStopCriticalEviction(
        "critical_memory_skip_compaction",
        1,
        { availableMemoryBytes: 2 * GiB, totalMemoryBytes: 16 * GiB },
        policy,
      ),
    );
    assert.isFalse(
      shouldStopCriticalEviction(
        "critical_memory_skip_compaction",
        1,
        { availableMemoryBytes: 256 * MiB, totalMemoryBytes: 16 * GiB },
        policy,
      ),
    );
    assert.isFalse(
      shouldStopCriticalEviction(
        "low_memory",
        1,
        { availableMemoryBytes: 2 * GiB, totalMemoryBytes: 16 * GiB },
        policy,
      ),
    );
  });
});
