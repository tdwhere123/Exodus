import {
  ProjectId,
  ProjectGrantRequestId,
  ProviderInstanceId,
  ThreadId,
  Bot,
  BotId,
  BotProjectGrant,
  Conversation,
  ConversationId,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
  WorkAttemptId,
  WorkItemId,
  BindingId,
} from "@exodus/contracts/protocol/identity";
import { ProjectGrantRequest } from "@exodus/contracts/access";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import { WorkItemProjection } from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  selectPendingProjectGrantRequestForMainSwitch,
  selectPendingProjectGrantRequestForWorkItem,
  selectPendingProjectGrantRequests,
  selectProjectGrantRequest,
} from "../../../src/access/index.ts";
import { pendingAttentionItems } from "../../../src/work/attention/attention.ts";
import { foldDomainProjectionStream } from "../../../src/protocol/projection/projectionReducer.ts";

const t0 = "2026-11-26T00:00:00.000Z";
const t1 = "2026-11-26T00:01:00.000Z";
const t2 = "2026-11-26T00:02:00.000Z";

const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeConv = Schema.decodeUnknownSync(Conversation);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCurrent = Schema.decodeUnknownSync(CurrentExecutionBinding);
const decodeGrant = Schema.decodeUnknownSync(BotProjectGrant);
const decodeGrantRequest = Schema.decodeUnknownSync(ProjectGrantRequest);
const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeDomainItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);

const botAlpha = BotId.make("bot:alpha");
const projOne = ProjectId.make("project:one");
const convMain = ConversationId.make("conv:main");
const bindMain = BindingId.make("bind:main");
const threadMain = ThreadId.make("thread:main");
const workWaitingId = WorkItemId.make("work:waiting");

describe("Project grant attention", () => {
  it("projects pending project-grant requests without duplicating waiting work or Main grants and clears them on decision", () => {
    const projTwo = ProjectId.make("project:two");
    const workPendingId = WorkItemId.make("work:grant-pending");
    const reqWorkerId = ProjectGrantRequestId.make("req-grant-worker");
    const reqSwitchId = ProjectGrantRequestId.make("req-grant-switch");
    const bot = decodeBot({
      botId: botAlpha,
      name: "Alpha",
      avatar: null,
      identityColor: "green",
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      defaultModel: { instanceId: ProviderInstanceId.make("pi"), model: "claude", effort: null },
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const conversation = decodeConv({
      conversationId: convMain,
      kind: "main",
      botId: botAlpha,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const binding = decodeBinding({
      bindingId: bindMain,
      conversationId: convMain,
      botId: botAlpha,
      kind: "bot_main",
      generation: 1,
      projectId: projOne,
      threadId: threadMain,
      status: "valid",
      invalidationReason: null,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const current = decodeCurrent({
      scope: { kind: "conversation", conversationId: convMain },
      bindingId: bindMain,
      version: 1,
      updatedAt: t0,
    });
    const workerPending = decodeWorkItem({
      workItemId: workPendingId,
      title: "Migrate repository script",
      goal: "Update build helper",
      completionCondition: "Report updated paths",
      origin: {
        conversationId: convMain,
        bindingId: bindMain,
        messageId: null,
        initiator: { kind: "bot", botId: botAlpha },
        audience: { kind: "bot_private", botId: botAlpha },
      },
      responsibleBotId: botAlpha,
      projectId: projTwo,
      currentAttemptId: null,
      result: null,
      artifacts: [],
      status: "waiting",
      waitingReason: "project_grant_approval",
      version: 1,
      createdAt: t0,
      updatedAt: t1,
    });
    const otherWaiting = decodeWorkItem({
      workItemId: workWaitingId,
      title: "Clarify scope",
      goal: "Confirm checklist",
      completionCondition: "Done",
      origin: {
        conversationId: convMain,
        bindingId: bindMain,
        messageId: null,
        initiator: { kind: "bot", botId: botAlpha },
        audience: { kind: "bot_private", botId: botAlpha },
      },
      responsibleBotId: botAlpha,
      projectId: projTwo,
      currentAttemptId: null,
      result: null,
      artifacts: [],
      status: "waiting",
      waitingReason: "user_decision",
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const workerGrantReq = decodeGrantRequest({
      requestId: reqWorkerId,
      targetKind: "worker_dispatch",
      botId: botAlpha,
      projectId: projTwo,
      conversationId: convMain,
      workItemId: workPendingId,
      status: "pending",
      reason: null,
      decidedAt: null,
      version: 1,
      createdAt: t2,
      updatedAt: t2,
    });
    const switchGrantReq = decodeGrantRequest({
      requestId: reqSwitchId,
      targetKind: "main_project_switch",
      botId: botAlpha,
      projectId: projOne,
      conversationId: convMain,
      workItemId: null,
      status: "pending",
      reason: null,
      decidedAt: null,
      version: 1,
      createdAt: t1,
      updatedAt: t1,
    });

    const domainWithRequests = foldDomainProjectionStream([
      decodeDomainItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: { streamId: "exodus", sequence: 10 },
          bots: [bot],
          grants: [],
          conversations: [conversation],
          bindings: [binding],
          currentBindings: [current],
          workItems: [workerPending, otherWaiting],
          projectGrantRequests: [workerGrantReq, switchGrantReq],
        },
      }),
    ]);

    expect(selectProjectGrantRequest(domainWithRequests, reqWorkerId)).toEqual(workerGrantReq);
    expect(selectPendingProjectGrantRequests(domainWithRequests).map((r) => r.requestId)).toEqual([
      reqSwitchId,
      reqWorkerId,
    ]);
    expect(selectPendingProjectGrantRequestForWorkItem(domainWithRequests, workPendingId)).toEqual(
      workerGrantReq,
    );
    expect(
      selectPendingProjectGrantRequestForMainSwitch(
        domainWithRequests,
        botAlpha,
        projOne,
        convMain,
      ),
    ).toEqual(switchGrantReq);

    const pending = pendingAttentionItems({ domainState: domainWithRequests });
    expect(pending.map((item) => ({ id: item.id, kind: item.kind, target: item.target }))).toEqual([
      {
        id: `project-grant-request:${reqWorkerId}`,
        kind: "project_grant_required",
        target: { kind: "background-work", filter: { workItemId: workPendingId } },
      },
      {
        id: `project-grant-request:${reqSwitchId}`,
        kind: "project_grant_required",
        target: { kind: "conversation", conversationId: convMain, presentation: "timeline" },
      },
      {
        id: `work-waiting:${workWaitingId}`,
        kind: "work_waiting",
        target: { kind: "background-work", filter: { workItemId: workWaitingId } },
      },
    ]);
    expect(pending[0]?.waitingReason).toBe("project_grant_approval");
    expect(pending[1]?.waitingReason).toBeNull();

    const approvedWorkerReq = decodeGrantRequest({
      ...workerGrantReq,
      status: "approved",
      decidedAt: t2,
      version: 2,
      updatedAt: t2,
    });
    const runningWorker = decodeWorkItem({
      ...workerPending,
      status: "running",
      waitingReason: undefined,
      currentAttemptId: WorkAttemptId.make("attempt:resumed"),
      version: 2,
      updatedAt: t2,
    });
    const rejectedSwitchReq = decodeGrantRequest({
      ...switchGrantReq,
      status: "rejected",
      reason: "User declined permission",
      decidedAt: t2,
      version: 2,
      updatedAt: t2,
    });
    const activeGrant = decodeGrant({
      botId: botAlpha,
      projectId: projOne,
      status: "active",
      revision: 1,
      createdAt: t2,
      updatedAt: t2,
    });
    const afterDecisions = foldDomainProjectionStream(
      [
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 11 },
            event: {
              eventId: "evt-req-worker-approved",
              requestId: null,
              occurredAt: t2,
              change: {
                kind: "upsert",
                entity: { entity: "project_grant_request", value: approvedWorkerReq },
              },
            },
          },
        }),
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 12 },
            event: {
              eventId: "evt-work-running",
              requestId: null,
              occurredAt: t2,
              change: { kind: "upsert", entity: { entity: "work_item", value: runningWorker } },
            },
          },
        }),
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 13 },
            event: {
              eventId: "evt-req-switch-rejected",
              requestId: null,
              occurredAt: t2,
              change: {
                kind: "upsert",
                entity: { entity: "project_grant_request", value: rejectedSwitchReq },
              },
            },
          },
        }),
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 14 },
            event: {
              eventId: "evt-grant-one",
              requestId: null,
              occurredAt: t2,
              change: { kind: "upsert", entity: { entity: "grant", value: activeGrant } },
            },
          },
        }),
      ],
      domainWithRequests,
    );

    expect(selectPendingProjectGrantRequests(afterDecisions)).toEqual([]);
    expect(pendingAttentionItems({ domainState: afterDecisions }).map((i) => i.id)).toEqual([
      `work-waiting:${workWaitingId}`,
    ]);
  });
});
