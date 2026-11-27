import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  ModelSelection,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import type { ThreadPullRequestLink } from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";

import type { McpInvocationScope } from "../../../../src/protocol/command/McpInvocationContext.ts";
import { liveThreadShell } from "../access/McpToolAccess.testkit.ts";
import {
  listItemFromShell,
  listedThreadStatus,
  runExecutedModel,
  threadDetail,
  threadRun,
  threadSettlement,
  timelineItemsWithinBudget,
} from "../../../../src/transport/mcp/orchestrator/threadTimeline.ts";

const now = DateTime.makeUnsafe("2026-08-04T12:00:00.000Z");
const nowMs = DateTime.toEpochMillis(now);
const projectId = ProjectId.make("project:timeline");
const threadId = ThreadId.make("thread:timeline");
const runId = RunId.make("run:timeline");
const instanceId = ProviderInstanceId.make("pi");
const providerThreadId = ProviderThreadId.make("provider-thread:timeline");

const makeScope = (overrides?: Partial<McpInvocationScope>): McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:timeline"),
  requestNamespace: "test:timeline",
  thread: undefined,
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  ...overrides,
});

const makeShell = (
  overrides?: Partial<OrchestrationV2ThreadShell>,
): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(threadId),
  projectId,
  title: "Timeline thread",
  modelSelection: ModelSelection.make({ instanceId, model: "gpt-5.4" }),
  providerInstanceId: instanceId,
  status: "completed",
  latestRunId: runId,
  activeRunId: null,
  visibleItemCount: 3,
  createdAt: now,
  updatedAt: now,
  ...overrides,
});

const makeRun = (overrides?: Partial<OrchestrationV2Run>): OrchestrationV2Run => ({
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId: instanceId,
  modelSelection: ModelSelection.make({ instanceId, model: "gpt-5.4" }),
  providerThreadId,
  userMessageId: MessageId.make("msg:user"),
  rootNodeId: NodeId.make("node:root"),
  activeAttemptId: null,
  status: "completed",
  checkpointId: null,
  contextHandoffId: null,
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  ...overrides,
});

it("derives thread settlement, live background waiting status, and PR previews on list items", () => {
  const pullRequest = (
    number: number,
    state: "open" | "merged",
    watched = false,
  ): ThreadPullRequestLink => ({
    host: "github.com",
    repository: "acme/app",
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    source: "agent",
    linkedAt: `2026-08-04T11:0${number}:00.000Z`,
    snapshot: {
      state,
      title: `PR #${number}`,
      headBranch: `feat/${number}`,
      baseBranch: "main",
      isDraft: false,
      updatedAt: `2026-08-04T11:0${number}:00.000Z`,
      syncedAt: `2026-08-04T11:0${number}:00.000Z`,
    },
    stack: null,
    ...(watched
      ? {
          watch: {
            startedAt: "2026-08-04T11:30:00.000Z",
            headSha: null,
            failedChecks: [],
            passed: false,
            passedChecks: [],
            remarksThrough: "2026-08-04T11:30:00.000Z",
            remarkIds: [],
            conflicting: false,
            wakes: 0,
          },
        }
      : {}),
  });

  const shell = makeShell({
    settledOverride: "settled",
    settledAt: now,
    snoozedUntil: DateTime.makeUnsafe("2026-08-04T13:00:00.000Z"),
    pinnedAt: now,
    blockedOnThreadWait: true,
    pendingBackgroundTasks: [
      {
        taskId: "bg-1",
        kind: "subagent",
        parentTaskId: NodeId.make("parent-1"),
        providerInstanceId: instanceId,
        childThreadId: ThreadId.make("thread:child"),
      },
    ],
    pullRequests: [
      pullRequest(1, "merged"),
      pullRequest(2, "open", true),
      ...[3, 4, 5, 6, 7].map((number) => pullRequest(number, "open")),
    ],
  });

  expect(threadSettlement(shell)).toEqual({
    settled: true,
    settledAt: "2026-08-04T12:00:00.000Z",
  });
  expect(listedThreadStatus(shell)).toBe("waiting");

  const item = listItemFromShell(
    makeScope({
      client: {
        sessionId: "s1",
        label: "CLI",
        access: "full-access",
        hostedAppUrl: "https://app.example.test",
      },
    }),
    shell,
    nowMs,
  );
  expect(item.snoozed).toBe(true);
  expect(item.pinned).toBe(true);
  expect(item.pullRequestCount).toBe(7);
  expect(item.openPullRequestCount).toBe(6);
  expect(item.pullRequests?.map((pr) => pr.number)).toEqual([2, 7, 6, 5, 4]);
  expect(item.link).toContain("https://app.example.test");
});

it("formats thread detail with first-page-only PR previews and executed model runs", () => {
  const attemptId = RunAttemptId.make("attempt:1");
  const run = makeRun({ activeAttemptId: attemptId });
  const shell = makeShell({
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/app",
        number: 11,
        url: "https://github.com/acme/app/pull/11",
        source: "agent",
        linkedAt: "2026-08-04T11:00:00.000Z",
        snapshot: {
          state: "open",
          title: "PR #11",
          headBranch: "feat/11",
          baseBranch: "main",
          isDraft: false,
          updatedAt: "2026-08-04T11:00:00.000Z",
          syncedAt: "2026-08-04T11:00:00.000Z",
        },
        stack: null,
      },
    ],
  });
  const projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "runtimeRequests" | "providerTurns"
  > = {
    thread: { ...shell, lastVisitedAt: null },
    runs: [run],
    runtimeRequests: [],
    providerTurns: [
      {
        id: ProviderTurnId.make("turn:1"),
        providerThreadId,
        nodeId: NodeId.make("node:root"),
        runAttemptId: attemptId,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        model: "gpt-5.4-executed",
        startedAt: now,
        completedAt: now,
      },
    ],
  };

  expect(runExecutedModel(projection, run)).toBe("gpt-5.4-executed");
  expect(threadRun(projection, run).executedModel).toBe("gpt-5.4-executed");

  const firstPage = threadDetail(makeScope(), projection, 1, 3, shell, nowMs, true);
  expect(firstPage.pullRequests?.map((pr) => pr.number)).toEqual([11]);
  expect(firstPage.pullRequestCount).toBe(1);

  const laterPage = threadDetail(makeScope(), projection, 1, 3, shell, nowMs, false);
  expect(laterPage.pullRequests).toBeUndefined();
  expect(laterPage.pullRequestCount).toBe(1);
});

it("pages timeline items without splitting surrogate pairs and preserves half-budget under huge titles", () => {
  const messageId = MessageId.make("msg:1");
  const idleMessageId = MessageId.make("msg:idle");
  const messagesByThreadId = new Map<ThreadId, ReadonlyArray<OrchestrationV2ConversationMessage>>([
    [
      threadId,
      [
        {
          id: messageId,
          threadId,
          runId,
          nodeId: NodeId.make("node:1"),
          role: "user",
          text: "a😀bc",
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: idleMessageId,
          threadId,
          runId,
          nodeId: NodeId.make("node:2"),
          role: "user",
          text: "/compact",
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "server",
          idleCompaction: "beforeCacheExpires",
          createdAt: now,
          updatedAt: now,
        },
      ],
    ],
  ]);

  const shell = makeShell({ title: "T".repeat(40_000) });
  const detail = threadDetail(
    makeScope(),
    { thread: { ...shell, lastVisitedAt: null }, runs: [makeRun()], runtimeRequests: [] },
    1,
    2,
    shell,
    nowMs,
    true,
  );
  const envelope = {
    thread: detail,
    recentRuns: [],
    nextPosition: null,
    hasMore: false,
    earlierPosition: null,
  };

  const rows: OrchestrationV2ThreadProjection["visibleTurnItems"] = [
    {
      position: 0,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make("item:emoji"),
      item: {
        id: TurnItemId.make("item:emoji"),
        threadId,
        runId,
        nodeId: NodeId.make("node:1"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        status: "completed",
        title: "H".repeat(25_000),
        messageId,
        inputIntent: "turn_start",
        text: "a😀bc",
        attachments: [],
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
    },
    {
      position: 1,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make("item:idle"),
      item: {
        id: TurnItemId.make("item:idle"),
        threadId,
        runId,
        nodeId: NodeId.make("node:2"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        type: "user_message",
        createdBy: "agent",
        creationSource: "server",
        status: "completed",
        title: null,
        messageId: idleMessageId,
        inputIntent: "turn_start",
        text: "x".repeat(25_000),
        attachments: [],
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
    },
  ];

  // Surrogate pair boundary: maxChars=2 steps back before the high surrogate so emoji stays whole.
  const emojiPage = timelineItemsWithinBudget(
    { ...envelope, thread: { ...detail, title: "Short" } },
    [
      {
        row: rows[0]!,
        maxChars: 2,
        messagesByThreadId,
      },
    ],
    false,
  );
  expect(emojiPage.items[0]?.text).toBe("a");
  expect(emojiPage.items[0]?.nextTextOffset).toBe(1);

  // Oversized envelope + oversized single item still keeps at least one bounded item.
  const budgeted = timelineItemsWithinBudget(
    envelope,
    rows.map((row) => ({ row, maxChars: 20_000, messagesByThreadId })),
    true,
  );
  expect(budgeted.items).toHaveLength(1);
  expect(budgeted.items[0]?.createdBy).toBe("system");
  expect(Buffer.byteLength(JSON.stringify(budgeted.items[0]), "utf8")).toBeLessThanOrEqual(15_000);
});
