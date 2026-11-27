import {
  ProviderInstanceId,
  ThreadId,
  BindingId,
  Bot,
  BotId,
  Conversation,
  ConversationId,
  CurrentExecutionBinding,
  DeliveryId,
  ExecutionBindingProjection,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import { WorkDeliveryProjection, WorkItemProjection } from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { foldDomainProjectionStream } from "../../../src/protocol/projection/projectionReducer.ts";
import { selectAllBotsPresence, selectBotPresence } from "../../../src/bot/presence/presence.ts";

const t0 = "2026-11-26T00:00:00.000Z";
const t1 = "2026-11-26T00:01:00.000Z";

const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeConv = Schema.decodeUnknownSync(Conversation);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCurrent = Schema.decodeUnknownSync(CurrentExecutionBinding);
const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);
const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);

describe("client-runtime multi-dimensional Bot presence selectors", () => {
  it("exposes independent dimensions, leaves unknown unread undefined, and follows exact hint precedence", () => {
    const botA = BotId.make("bot:multi");
    const botArchived = BotId.make("bot:archived");
    const convA = ConversationId.make("conv:multi");
    const bindA = BindingId.make("bind:multi");
    const threadA = ThreadId.make("thread:multi");
    const model = {
      instanceId: ProviderInstanceId.make("pi"),
      model: "anthropic/claude-sonnet",
      effort: "medium" as const,
    };

    const activeBot = decodeBot({
      botId: botA,
      name: "Multi",
      avatar: null,
      identityColor: "green",
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      defaultModel: model,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const archivedBot = decodeBot({
      botId: botArchived,
      name: "Archived",
      avatar: null,
      identityColor: "slate",
      lifecycle: "archived",
      deletionBarrierAt: null,
      isMain: false,
      defaultModel: null,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const runningWork = decodeWorkItem({
      workItemId: WorkItemId.make("work:run"),
      title: "Index logs",
      goal: "Process logs",
      completionCondition: "Indexed",
      origin: {
        conversationId: convA,
        bindingId: bindA,
        messageId: null,
        initiator: { kind: "bot", botId: botA },
        audience: { kind: "bot_private", botId: botA },
      },
      responsibleBotId: botA,
      projectId: null,
      currentAttemptId: null,
      result: null,
      artifacts: [],
      status: "running",
      version: 1,
      createdAt: t0,
      updatedAt: t1,
    });
    const completedWork = decodeWorkItem({
      workItemId: WorkItemId.make("work:done"),
      title: "Audit complete",
      goal: "Audit",
      completionCondition: "Done",
      origin: {
        conversationId: convA,
        bindingId: bindA,
        messageId: null,
        initiator: { kind: "bot", botId: botA },
        audience: { kind: "bot_private", botId: botA },
      },
      responsibleBotId: botA,
      projectId: null,
      currentAttemptId: WorkAttemptId.make("att:done"),
      result: { sourceId: "src:done" as never, revision: 1 as never },
      artifacts: [],
      status: "completed",
      version: 1,
      createdAt: t0,
      updatedAt: t1,
    });
    const waitingWork = decodeWorkItem({
      workItemId: WorkItemId.make("work:wait"),
      title: "Need user confirmation",
      goal: "Confirm",
      completionCondition: "Confirmed",
      origin: {
        conversationId: convA,
        bindingId: bindA,
        messageId: null,
        initiator: { kind: "bot", botId: botA },
        audience: { kind: "bot_private", botId: botA },
      },
      responsibleBotId: botA,
      projectId: null,
      currentAttemptId: null,
      result: null,
      artifacts: [],
      status: "waiting",
      waitingReason: "failed",
      version: 1,
      createdAt: t0,
      updatedAt: t1,
    });
    const unviewedDelivery = decodeWorkDelivery({
      deliveryId: DeliveryId.make("del:done"),
      workItemId: completedWork.workItemId,
      attemptId: WorkAttemptId.make("att:done"),
      targetConversationId: convA,
      targetBindingId: bindA,
      kind: "result_published",
      result: { sourceId: "src:done" as never, revision: 1 as never },
      publishedAt: t1,
      uiDeliveredAt: t1,
      userViewedAt: null,
      observedByRunId: null,
      observedAt: null,
      version: 1,
    });

    const domainState = foldDomainProjectionStream([
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: { streamId: "exodus", sequence: 2 },
          bots: [activeBot, archivedBot],
          botReadiness: [{ botId: botA, status: "ready", model, reason: null }],
          grants: [],
          conversations: [
            decodeConv({
              conversationId: convA,
              kind: "main",
              botId: botA,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
          ],
          bindings: [
            decodeBinding({
              bindingId: bindA,
              conversationId: convA,
              botId: botA,
              kind: "bot_main",
              generation: 1,
              projectId: null,
              threadId: threadA,
              status: "valid",
              invalidationReason: null,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
          ],
          currentBindings: [
            decodeCurrent({
              scope: { kind: "conversation", conversationId: convA },
              bindingId: bindA,
              version: 1,
              updatedAt: t0,
            }),
          ],
          workItems: [runningWork, completedWork, waitingWork],
          workDeliveries: [unviewedDelivery],
        },
      }),
    ]);

    const threads = [
      {
        id: threadA,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        updatedAt: t1,
        runtime: { status: "running", activeRunId: "run:1" },
      },
    ];

    const multiPresence = selectBotPresence({ domainState, botId: botA, threads })!;
    expect(multiPresence.dimensions.conversation.state).toBe("active");
    expect(multiPresence.dimensions.backgroundWork).toMatchObject({
      runningCount: 1,
      waitingCount: 1,
      failedCount: 1,
      inProgress: true,
      hasFailure: true,
    });
    expect(multiPresence.dimensions.pendingAttention.count).toBe(1);
    expect(multiPresence.dimensions.newOutcomes.count).toBe(1);
    // Unknown unread must stay omitted/undefined until read-cursor ships, never faked as 0.
    expect(multiPresence.dimensions.unread).toEqual({ status: "unknown" });
    expect("count" in multiPresence.dimensions.unread).toBe(false);
    expect(multiPresence.dimensions.unread.count).toBeUndefined();
    expect(multiPresence.dimensions.lifecycle.modelReadiness.status).toBe("ready");
    // Precedence: pending_attention > failed > in_progress > new_outcome > unread
    expect(multiPresence.primaryHint).toEqual({ kind: "pending_attention", count: 1 });

    const allPresence = selectAllBotsPresence({
      domainState,
      threads,
      unreadCountsByBotId: { [botA]: 2 },
    });
    const withKnownUnread = allPresence.find((entry) => entry.bot.botId === botA)!;
    const archivedPresence = allPresence.find((entry) => entry.bot.botId === botArchived)!;
    expect(withKnownUnread.dimensions.unread).toEqual({ status: "known", count: 2 });
    expect(archivedPresence.dimensions.lifecycle.isAnomaly).toBe(true);
    expect(archivedPresence.primaryHint).toEqual({
      kind: "lifecycle_anomaly",
      lifecycle: "archived",
    });
  });

  it("orders failed > in_progress > new_outcome > unread when attention items clear", () => {
    const botId = BotId.make("bot:order");
    const convId = ConversationId.make("conv:order");
    const bindId = BindingId.make("bind:order");
    const threadId = ThreadId.make("thread:order");
    const bot = decodeBot({
      botId,
      name: "Order",
      avatar: null,
      identityColor: "green",
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      defaultModel: null,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const baseState = foldDomainProjectionStream([
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: { streamId: "exodus", sequence: 1 },
          bots: [bot],
          grants: [],
          conversations: [
            decodeConv({
              conversationId: convId,
              kind: "main",
              botId,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
          ],
          bindings: [
            decodeBinding({
              bindingId: bindId,
              conversationId: convId,
              botId,
              kind: "bot_main",
              generation: 1,
              projectId: null,
              threadId,
              status: "valid",
              invalidationReason: null,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
          ],
          currentBindings: [
            decodeCurrent({
              scope: { kind: "conversation", conversationId: convId },
              bindingId: bindId,
              version: 1,
              updatedAt: t0,
            }),
          ],
        },
      }),
    ]);

    const failedThread = [
      {
        id: threadId,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        updatedAt: t1,
        runtime: { status: "failed", activeRunId: null },
      },
    ];
    expect(
      selectBotPresence({
        domainState: baseState,
        botId,
        threads: failedThread,
        unreadCountsByBotId: { [botId]: 5 },
      })?.primaryHint,
    ).toEqual({ kind: "failed", count: 1 });

    const activeThread = [
      {
        id: threadId,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        updatedAt: t1,
        runtime: { status: "running", activeRunId: "run:active" },
      },
    ];
    expect(
      selectBotPresence({
        domainState: baseState,
        botId,
        threads: activeThread,
        unreadCountsByBotId: { [botId]: 5 },
      })?.primaryHint,
    ).toEqual({ kind: "in_progress", count: 1 });

    const quietWithUnread = selectBotPresence({
      domainState: baseState,
      botId,
      threads: [
        {
          id: threadId,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          updatedAt: t1,
          runtime: { status: "idle", activeRunId: null },
        },
      ],
      unreadCountsByBotId: { [botId]: 5 },
    });
    expect(quietWithUnread?.primaryHint).toEqual({ kind: "unread", count: 5 });

    const quietWithUnknownUnread = selectBotPresence({
      domainState: baseState,
      botId,
    });
    expect(quietWithUnknownUnread?.dimensions.conversation.state).toBe("unknown");
    expect(quietWithUnknownUnread?.dimensions.unread).toEqual({ status: "unknown" });
    expect(quietWithUnknownUnread?.primaryHint).toBeNull();
  });
});
