import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  BindingId,
  Bot,
  BotId,
  BotProjectGrant,
  Conversation,
  ConversationId,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "@exodus/contracts/protocol/identity";
import { BotModelReadiness } from "@exodus/contracts/bot";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import * as Schema from "effect/Schema";

import {
  applyDomainProjectionStreamItem,
  emptyDomainProjectionState,
  grantKey,
} from "../../../src/protocol/projection/projectionReducer.ts";
import {
  findCurrentMainBinding,
  selectMainActiveProjectGrant,
  selectMainBindingForBot,
  selectMainBindingFromSnapshot,
  selectMainConversation,
  selectMainConversationForBot,
  selectMainSendEligibility,
  selectMainSendTarget,
  toMainBindingView,
} from "../../../src/conversation/main/selectors.ts";
import {
  findCurrentMainBinding as findCurrentMainBindingFromEntrypoint,
  selectMainBindingFromSnapshot as selectMainBindingFromSnapshotFromEntrypoint,
  selectMainConversation as selectMainConversationFromEntrypoint,
  toMainBindingView as toMainBindingViewFromEntrypoint,
} from "@exodus/client-runtime/conversation";

const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeConversation = Schema.decodeUnknownSync(Conversation);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCurrentBinding = Schema.decodeUnknownSync(CurrentExecutionBinding);
const decodeGrant = Schema.decodeUnknownSync(BotProjectGrant);
const decodeReadiness = Schema.decodeUnknownSync(BotModelReadiness);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);

describe("main client-runtime envelopes and selectors", () => {
  const timestamp = "2026-06-21T00:00:00.000Z";
  const botId = BotId.make("bot-main-1");
  const conversationId = ConversationId.make("conv-main-1");
  const bindingId = BindingId.make("binding-main-1");
  const threadId = ThreadId.make("thread-main-1");
  const internalScratchProjectId = ProjectId.make("managed-scratch-project");
  const projectA = ProjectId.make("proj-a");

  it("selects main conversation, masked binding projectId, and eligibility states", () => {
    const baseBot = decodeBot({
      botId,
      name: "Mina",
      avatar: null,
      identityColor: "sage",
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      defaultModel: {
        instanceId: ProviderInstanceId.make("pi-1"),
        model: "local/a",
        effort: "medium",
      },
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const mainConv = decodeConversation({
      conversationId,
      kind: "main",
      botId,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const scratchBinding = decodeBinding({
      matterId: "survey",
      bindingId,
      conversationId,
      botId,
      kind: "bot_main",
      generation: 1,
      projectId: internalScratchProjectId,
      threadId,
      status: "valid",
      invalidationReason: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const current = decodeCurrentBinding({
      scope: { kind: "conversation", conversationId },
      bindingId,
      version: 8,
      updatedAt: timestamp,
    });

    const readyScratchState = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "s-1", sequence: 1 }),
          bots: [baseBot],
          grants: [],
          conversations: [mainConv],
          bindings: [scratchBinding],
          currentBindings: [current],
          botReadiness: [
            decodeReadiness({
              botId,
              status: "ready",
              model: {
                instanceId: ProviderInstanceId.make("pi-1"),
                model: "local/a",
                effort: "medium",
              },
              reason: null,
            }),
          ],
        },
      }),
    );

    expect(selectMainConversationForBot(readyScratchState, botId)?.conversationId).toBe(
      conversationId,
    );
    expect(selectMainBindingForBot(readyScratchState, botId)).toMatchObject({
      matterId: "survey",
      version: 8,
    });
    expect(selectMainSendTarget(readyScratchState, botId)).toEqual({ botId, expectedVersion: 8 });
    expect(
      selectMainBindingForBot(
        readyScratchState,
        botId,
        (candidate) => candidate === internalScratchProjectId,
      )?.projectId,
    ).toBeNull();
    expect(
      selectMainSendEligibility(
        readyScratchState,
        botId,
        (candidate) => candidate === internalScratchProjectId,
      ),
    ).toMatchObject({ eligible: true, projectId: null });

    const unreadyState = {
      ...readyScratchState,
      botReadiness: {
        [botId]: decodeReadiness({
          botId,
          status: "unready",
          model: null,
          reason: "unconfigured",
        }),
      },
    };
    expect(selectMainSendEligibility(unreadyState, botId)).toMatchObject({
      eligible: false,
      reason: "model_unready",
    });

    const projectStateWithoutGrant = {
      ...readyScratchState,
      bindings: {
        [bindingId]: decodeBinding({
          ...scratchBinding,
          projectId: projectA,
        }),
      },
    };
    expect(selectMainSendEligibility(projectStateWithoutGrant, botId)).toMatchObject({
      eligible: true,
      projectId: projectA,
    });

    const projectStateWithGrant = {
      ...projectStateWithoutGrant,
      grants: {
        [grantKey(botId, projectA)]: decodeGrant({
          botId,
          projectId: projectA,
          status: "active",
          revision: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        }),
      },
    };
    expect(
      selectMainSendEligibility(
        {
          ...projectStateWithGrant,
          grants: {
            [grantKey(botId, projectA)]: decodeGrant({
              botId,
              projectId: projectA,
              status: "revoked",
              revision: 2,
              createdAt: timestamp,
              updatedAt: timestamp,
            }),
          },
        },
        botId,
      ),
    ).toMatchObject({ eligible: false, reason: "project_grant_required" });
    expect(selectMainActiveProjectGrant(projectStateWithoutGrant, botId, projectA)).toBeNull();
    expect(selectMainActiveProjectGrant(projectStateWithGrant, botId, null)).toBeNull();
    expect(selectMainActiveProjectGrant(projectStateWithGrant, botId, projectA)?.status).toBe(
      "active",
    );
    expect(selectMainSendEligibility(projectStateWithGrant, botId)).toMatchObject({
      eligible: true,
      projectId: projectA,
    });
  });

  it("uses current pointer version instead of binding row version after a segment switch", () => {
    const staleBinding = decodeBinding({
      bindingId,
      conversationId,
      botId,
      kind: "bot_main",
      generation: 1,
      projectId: null,
      threadId,
      status: "valid",
      invalidationReason: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const state = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "main-1", sequence: 2 }),
          bots: [
            decodeBot({
              botId,
              name: "Mina",
              avatar: null,
              identityColor: "sage",
              lifecycle: "active",
              deletionBarrierAt: null,
              isMain: true,
              defaultModel: null,
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            }),
          ],
          grants: [],
          conversations: [
            decodeConversation({
              conversationId,
              kind: "main",
              botId,
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            }),
          ],
          bindings: [staleBinding],
          currentBindings: [
            decodeCurrentBinding({
              scope: { kind: "conversation", conversationId },
              bindingId,
              version: 3,
              updatedAt: timestamp,
            }),
          ],
        },
      }),
    );

    expect(selectMainBindingForBot(state, botId)?.version).toBe(3);
  });
});

describe("main display selectors", () => {
  const timestamp = "2026-06-21T00:00:00.000Z";
  const botId = BotId.make("bot-main-1");
  const conversationId = ConversationId.make("conv-main-1");
  const bindingId = BindingId.make("binding-main-1");
  const threadId = ThreadId.make("thread-main-1");
  const internalScratchProjectId = ProjectId.make("managed-scratch-internal");
  const realProjectId = ProjectId.make("proj-real");

  it("exposes the same selector bindings from the conversation entrypoint", () => {
    expect(selectMainConversationFromEntrypoint).toBe(selectMainConversation);
    expect(toMainBindingViewFromEntrypoint).toBe(toMainBindingView);
    expect(findCurrentMainBindingFromEntrypoint).toBe(findCurrentMainBinding);
    expect(selectMainBindingFromSnapshotFromEntrypoint).toBe(selectMainBindingFromSnapshot);
  });

  it("projects main binding with business projectId = null even when internal scratch id is flagged", () => {
    const scratchBinding = decodeBinding({
      bindingId,
      conversationId,
      botId,
      kind: "bot_main",
      generation: 1,
      projectId: internalScratchProjectId,
      threadId,
      status: "valid",
      invalidationReason: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const masked = toMainBindingView(
      { ...scratchBinding, conversationId },
      (candidate) => candidate === internalScratchProjectId,
    );
    expect(masked.projectId).toBeNull();

    const projectBound = toMainBindingView(
      { ...scratchBinding, conversationId, projectId: realProjectId },
      (candidate) => candidate === internalScratchProjectId,
    );
    expect(projectBound.projectId).toBe(realProjectId);

    const snapshot = {
      conversations: [
        decodeConversation({
          conversationId,
          kind: "main",
          botId,
          version: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        }),
      ],
      bindings: [scratchBinding],
      currentBindings: [
        decodeCurrentBinding({
          scope: { kind: "conversation", conversationId },
          bindingId,
          version: 1,
          updatedAt: timestamp,
        }),
      ],
    };

    expect(selectMainConversation(snapshot.conversations, botId)?.conversationId).toBe(
      conversationId,
    );
    expect(
      selectMainBindingFromSnapshot(
        snapshot,
        botId,
        (candidate) => candidate === internalScratchProjectId,
      ),
    ).toEqual(masked);
    expect(
      findCurrentMainBinding(
        snapshot.currentBindings,
        snapshot.bindings,
        conversationId,
        () => false,
      )?.projectId,
    ).toBe(internalScratchProjectId);
  });

  it("projects the current binding pointer version instead of a stale binding row version", () => {
    const staleBinding = decodeBinding({
      bindingId,
      conversationId,
      botId,
      kind: "bot_main",
      generation: 1,
      projectId: null,
      threadId,
      status: "valid",
      invalidationReason: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const snapshot = {
      conversations: [
        decodeConversation({
          conversationId,
          kind: "main",
          botId,
          version: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        }),
      ],
      bindings: [staleBinding],
      currentBindings: [
        decodeCurrentBinding({
          scope: { kind: "conversation", conversationId },
          bindingId,
          version: 4,
          updatedAt: timestamp,
        }),
      ],
    };

    expect(
      findCurrentMainBinding(snapshot.currentBindings, snapshot.bindings, conversationId)?.version,
    ).toBe(4);
    expect(selectMainBindingFromSnapshot(snapshot, botId)?.version).toBe(4);
  });
});
