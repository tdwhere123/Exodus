import { describe, expect, it } from "@effect/vitest";
import {
  BindingId,
  CommandId,
  ConversationId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";

import {
  expiredIdleCompactionCandidate,
  idleCompactionNowMs,
  idleCompactionWindow,
  isSameIdleCompactionBinding,
  type IdleCompactionClockSample,
  type IdleCompactionRecords,
} from "../../../../src/execution/engine/policy/IdleCompaction.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("idle-thread");
const runId = RunId.make("run-1");
const instanceId = ProviderInstanceId.make("pi");
const providerThreadId = ProviderThreadId.make("provider-thread");
const modelSelection = { instanceId, model: "pi-default" };

function records(
  usage: {
    readonly usedTokens?: number | null;
    readonly maxTokens?: number | null;
    readonly promptCacheTtlMs?: number | null;
    readonly cacheExpiresInMs?: number;
  } = {},
): { -readonly [Key in keyof IdleCompactionRecords]: IdleCompactionRecords[Key] } {
  const messageId = MessageId.make("message-1");
  const nodeId = NodeId.make("root-node");
  const resolvedUsedTokens = usage.usedTokens === undefined ? 190_000 : usage.usedTokens;
  const resolvedMaxTokens = usage.maxTokens === undefined ? 200_000 : usage.maxTokens;
  const resolvedTtlMs =
    usage.promptCacheTtlMs === undefined ? 60 * MINUTE_MS : usage.promptCacheTtlMs;
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Idle thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: at(-MINUTE_MS),
      updatedAt: at(),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: at(),
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-MINUTE_MS),
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Explain this code",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make("pi"),
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: at(-MINUTE_MS),
        updatedAt: at(),
      },
    ],
    providerTurns:
      resolvedUsedTokens === null
        ? []
        : [
            {
              id: ProviderTurnId.make("provider-turn-1"),
              providerThreadId,
              nodeId,
              runAttemptId: null,
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: at(-MINUTE_MS),
              completedAt: at(),
              tokenUsage: {
                usedTokens: resolvedUsedTokens,
                ...(resolvedMaxTokens === null ? {} : { maxTokens: resolvedMaxTokens }),
                ...(resolvedTtlMs === null ? {} : { promptCacheTtlMs: resolvedTtlMs }),
                ...(usage.cacheExpiresInMs === undefined
                  ? {}
                  : { promptCacheExpiresAt: DateTime.formatIso(at(usage.cacheExpiresInMs)) }),
                updatedAt: DateTime.formatIso(at()),
              },
            },
          ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

describe("idleCompactionWindow", () => {
  it("computes the pre-expiry window from model contextWindow and clamps short TTL lead", () => {
    expect(
      idleCompactionWindow(
        records({ usedTokens: 16_000, maxTokens: 32_000, cacheExpiresInMs: 10 * MINUTE_MS }),
        NOW_MS,
      ),
    ).toEqual({
      runId,
      startMs: NOW_MS + 8 * MINUTE_MS,
      endMs: NOW_MS + 10 * MINUTE_MS,
    });

    expect(
      idleCompactionWindow(
        records({
          usedTokens: 190_000,
          maxTokens: 200_000,
          promptCacheTtlMs: MINUTE_MS,
          cacheExpiresInMs: MINUTE_MS,
        }),
        NOW_MS,
      ),
    ).toEqual({
      runId,
      startMs: NOW_MS + 30_000,
      endMs: NOW_MS + MINUTE_MS,
    });
  });

  it("skips small contexts, missing window/usage/TTL, expired caches, other providers, switched threads, compactions, and side chats", () => {
    const cache = { cacheExpiresInMs: 60 * MINUTE_MS };
    expect(
      idleCompactionWindow(records({ ...cache, usedTokens: 180_000, maxTokens: 200_000 }), NOW_MS),
    ).toBeNull();
    expect(idleCompactionWindow(records({ ...cache, maxTokens: null }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records({ ...cache, usedTokens: null }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records({ ...cache, promptCacheTtlMs: null }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records({ ...cache, promptCacheTtlMs: 0 }), NOW_MS)).toBeNull();
    expect(
      idleCompactionWindow(records(cache), NOW_MS, { promptCacheTtlMs: undefined }),
    ).toBeNull();
    expect(idleCompactionWindow(records(), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records({ cacheExpiresInMs: 0 }), NOW_MS)).toBeNull();
    const codex = records(cache);
    codex.providerThreads = [
      { ...codex.providerThreads[0]!, driver: ProviderDriverKind.make("codex") },
    ];
    expect(idleCompactionWindow(codex, NOW_MS)).toBeNull();
    const switched = records(cache);
    switched.thread = { ...switched.thread, providerInstanceId: ProviderInstanceId.make("codex") };
    expect(idleCompactionWindow(switched, NOW_MS)).toBeNull();
    const compacted = records(cache);
    for (const text of ["/compact", " /COMPACT keep details"]) {
      compacted.messages = [{ ...compacted.messages[0]!, text }];
      expect(idleCompactionWindow(compacted, NOW_MS)).toBeNull();
    }
    const steered = records(cache);
    steered.runs = [
      ...steered.runs,
      {
        ...steered.runs[0]!,
        id: RunId.make("run-2"),
        ordinal: 2,
        userMessageId: MessageId.make("message-2"),
        status: "cancelled",
        startedAt: null,
      },
    ];
    expect(idleCompactionWindow(steered, NOW_MS)?.runId).toBe(runId);
    // A cancelled run that already started stays the latest.
    steered.runs = steered.runs.map((run) => ({ ...run, startedAt: at(-MINUTE_MS) }));
    expect(idleCompactionWindow(steered, NOW_MS)).toBeNull();
    const archived = records(cache);
    archived.thread = { ...archived.thread, archivedAt: at() };
    expect(idleCompactionWindow(archived, NOW_MS)).toBeNull();
    const sideChat = records(cache);
    expect(idleCompactionWindow(sideChat, NOW_MS)).not.toBeNull();
    sideChat.thread = {
      ...sideChat.thread,
      lineage: { ...sideChat.thread.lineage, relationshipToParent: "fork", sideChat: true },
    };
    expect(idleCompactionWindow(sideChat, NOW_MS)).toBeNull();
    const stopped = records(cache);
    stopped.thread = {
      ...stopped.thread,
      queuePause: {
        version: 1,
        hold: {
          reason: "user_stop",
          runId,
          interruptCommandId: CommandId.make("stop-1"),
          steerClear: { status: "reconciled", messageIds: [] },
        },
      },
    };
    expect(idleCompactionWindow(stopped, NOW_MS)).toBeNull();
    const active = records(cache);
    active.runs = [{ ...active.runs[0]!, status: "running", completedAt: null }];
    expect(idleCompactionWindow(active, NOW_MS)).toBeNull();
  });

  it("still compacts while a delegated child thread runs on its own", () => {
    const delegating = records({ cacheExpiresInMs: 60 * MINUTE_MS });
    delegating.turnItems = [
      {
        id: TurnItemId.make("delegate-item"),
        threadId,
        runId,
        nodeId: NodeId.make("delegate-node"),
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running",
        title: "Implement the feature",
        startedAt: at(-MINUTE_MS),
        completedAt: null,
        updatedAt: at(-MINUTE_MS),
        type: "subagent",
        subagentId: NodeId.make("delegate-node"),
        origin: "app_owned",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        childThreadId: ThreadId.make("delegate-child"),
        prompt: "Implement the feature",
        result: null,
      },
    ];
    expect(idleCompactionWindow(delegating, NOW_MS)?.runId).toBe(runId);
  });
});

describe("idleCompactionNowMs", () => {
  const origin: IdleCompactionClockSample = { wallMs: NOW_MS, monotonicMs: 1_000 };
  const shortTtl = records({
    promptCacheTtlMs: MINUTE_MS,
    cacheExpiresInMs: MINUTE_MS,
  });

  it("uses civil wall time on first observation and across restart", () => {
    const jumped = { wallMs: NOW_MS + 3_600_000, monotonicMs: origin.monotonicMs };
    expect(idleCompactionNowMs(jumped)).toBe(jumped.wallMs);
    expect(idleCompactionWindow(shortTtl, idleCompactionNowMs(jumped))).toBeNull();
  });

  it("consumes the pinned wait on monotonic elapsed and ignores later wall jumps", () => {
    const elapsed = {
      wallMs: NOW_MS + 3_600_000,
      monotonicMs: origin.monotonicMs + 10_000,
    };
    expect(idleCompactionNowMs(elapsed, origin)).toBe(NOW_MS + 10_000);
    expect(idleCompactionWindow(shortTtl, idleCompactionNowMs(elapsed, origin))).toEqual({
      runId,
      startMs: NOW_MS + 30_000,
      endMs: NOW_MS + MINUTE_MS,
    });
    expect(
      idleCompactionNowMs(
        { wallMs: NOW_MS - 3_600_000, monotonicMs: origin.monotonicMs + 10_000 },
        origin,
      ),
    ).toBe(NOW_MS + 10_000);
  });
});

describe("expiredIdleCompactionCandidate", () => {
  it("does not overlap with before-expiry maintenance and uses measured expiry", () => {
    const input = records({ cacheExpiresInMs: MINUTE_MS });
    const before = NOW_MS + MINUTE_MS - 1;
    const expiresAt = NOW_MS + MINUTE_MS;
    expect(idleCompactionWindow(input, before)?.runId).toBe(runId);
    expect(expiredIdleCompactionCandidate(input, before)).toBeNull();
    expect(idleCompactionWindow(input, expiresAt)).toBeNull();
    expect(expiredIdleCompactionCandidate(input, expiresAt)).toEqual({
      runId,
      expiredAtMs: expiresAt,
    });
  });

  it("keeps threshold, reported cache and live-queue gates on return", () => {
    expect(
      expiredIdleCompactionCandidate(
        records({ promptCacheTtlMs: null, cacheExpiresInMs: 0 }),
        NOW_MS,
      ),
    ).toBeNull();
    expect(
      expiredIdleCompactionCandidate(records({ usedTokens: 50, cacheExpiresInMs: 0 }), NOW_MS),
    ).toBeNull();
    expect(expiredIdleCompactionCandidate(records(), NOW_MS)).toBeNull();
    const busy = records({ cacheExpiresInMs: 0 });
    busy.runs = [{ ...busy.runs[0]!, status: "waiting" }];
    expect(expiredIdleCompactionCandidate(busy, NOW_MS)).toBeNull();
  });
});

describe("isSameIdleCompactionBinding", () => {
  const snapshot: Parameters<typeof isSameIdleCompactionBinding>[0] = {
    bindingId: BindingId.make("binding"),
    bindingGeneration: 1,
    conversationId: ConversationId.make("conversation"),
    projectId: null,
    t3ThreadId: threadId,
    workspaceIdentity: {
      cwd: "/synthetic",
      cwdSource: "projectRoot",
      trackedRoots: ["/synthetic"],
      extraRoots: [],
    },
    modelSelection: { instanceId, model: "fixture/model", effort: "off" },
  };

  it("matches the same projectless or project-bound execution context", () => {
    expect(isSameIdleCompactionBinding(snapshot, { ...snapshot })).toBe(true);
    const projectBound = { ...snapshot, projectId: ProjectId.make("project") };
    expect(isSameIdleCompactionBinding(projectBound, { ...projectBound })).toBe(true);
  });

  it("does not carry maintenance across project, workspace, generation, model or effort changes", () => {
    const changes: Partial<typeof snapshot>[] = [
      { conversationId: null },
      { t3ThreadId: ThreadId.make("other-thread") },
      { bindingId: BindingId.make("other-binding") },
      { bindingGeneration: 2 },
      { projectId: ProjectId.make("project") },
      { workspaceIdentity: { ...snapshot.workspaceIdentity, cwd: "/elsewhere" } },
      { workspaceIdentity: { ...snapshot.workspaceIdentity, extraRoots: ["/elsewhere"] } },
      { modelSelection: { ...snapshot.modelSelection, model: "fixture/other" } },
      { modelSelection: { ...snapshot.modelSelection, effort: "low" } },
    ];
    for (const change of changes) {
      expect(isSameIdleCompactionBinding(snapshot, { ...snapshot, ...change })).toBe(false);
    }
  });
});
