import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId, ProviderInstanceId, RunAttemptId, RunId, ThreadId, BindingId, Bot, BotId, BotProjectGrant, Conversation, ConversationId, CurrentExecutionBinding, ExecutionBindingProjection, } from "@exodus/contracts/protocol/identity";
import { BotModelReadiness } from "@exodus/contracts/bot";
import {
  DomainProjectionStreamItem, ProjectionCursor, } from "@exodus/contracts/protocol/projection";
import {
  MainCancelQueuedItemCommand, MainEditQueuedItemCommand, MainPromoteQueuedItemToSteerCommand, MainSendCommand, MainStopRunCommand, MainUpdateModelCommand, } from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import { applyDomainProjectionStreamItem, emptyDomainProjectionState, grantKey } from "../../../src/protocol/projection/projectionReducer.ts";
import { makeMainCancelQueuedItemEnvelope, makeMainClearQueueEnvelope, makeMainEditQueuedItemEnvelope, makeMainPromoteQueuedItemToSteerEnvelope, makeMainResumeQueueEnvelope, makeMainSendEnvelope, makeMainStopRunEnvelope, makeMainUpdateModelEnvelope } from "../../../src/conversation/main/envelopes.ts";
import {
  findCurrentMainBinding,
  selectMainActiveProjectGrant,
  selectMainBindingForBot,
  selectMainBindingFromSnapshot,
  selectMainConversation,
  selectMainConversationForBot,
  selectMainSendEligibility,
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

it("builds Main queue commands with an explicit pause version", () => {
  const input = { requestId: "queue-request", botId: BotId.make("bot-1"), expectedPauseVersion: 3 };
  const { requestId, ...payload } = input;
  expect(makeMainResumeQueueEnvelope(input)).toEqual({ requestId, command: "main.resumeQueue", payload });
  expect(makeMainClearQueueEnvelope(input)).toEqual({ requestId, command: "main.clearQueue", payload });
  expect(() => makeMainClearQueueEnvelope({ ...input, expectedPauseVersion: 0 })).toThrow();
});

describe("main client-runtime envelopes and selectors", () => {
  const timestamp = "2026-06-21T00:00:00.000Z";
  const botId = BotId.make("bot-main-1");
  const conversationId = ConversationId.make("conv-main-1");
  const bindingId = BindingId.make("binding-main-1");
  const threadId = ThreadId.make("thread-main-1");
  const runId = RunId.make("run-1");
  const queuedRunId = RunId.make("run-2");
  const internalScratchProjectId = ProjectId.make("managed-scratch-project");
  const projectA = ProjectId.make("proj-a");

  it("builds typed command envelopes for all main actions", () => {
    const dispatch = createExodusDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only validates main dispatch wiring"),
        ),
      ),
    );
    expect(dispatch).toBeDefined();
    expect(
      makeMainSendEnvelope({
        requestId: "req-send",
        botId,
        text: "Hi Bot",
        heldQueueDisposition: { action: "resume_then_send", expectedPauseVersion: 2 },
        steerTargetRunId: runId,
      }),
    ).toEqual({
      requestId: "req-send",
      expectedVersion: null,
      command: MainSendCommand,
      payload: {
        botId,
        text: "Hi Bot",
        heldQueueDisposition: { action: "resume_then_send", expectedPauseVersion: 2 },
        steerTargetRunId: runId,
      },
    });

    expect(
      makeMainStopRunEnvelope({
        requestId: "req-stop",
        botId,
        runId,
        runAttemptVersion: RunAttemptId.make("attempt-1"),
        reason: "Stop please",
      }),
    ).toEqual({
      requestId: "req-stop",
      command: MainStopRunCommand,
      payload: {
        botId,
        runId,
        expectedVersion: "attempt-1",
        reason: "Stop please",
      },
    });

    expect(
      makeMainEditQueuedItemEnvelope({
        requestId: "req-edit",
        botId,
        runId: queuedRunId,
        expectedRevision: 0,
        text: "Updated prompt",
      }),
    ).toEqual({
      requestId: "req-edit",
      command: MainEditQueuedItemCommand,
      payload: {
        botId,
        runId: queuedRunId,
        expectedRevision: 0,
        text: "Updated prompt",
      },
    });

    expect(
      makeMainCancelQueuedItemEnvelope({
        requestId: "req-cancel",
        botId,
        runId: queuedRunId,
        expectedRevision: 1,
      }),
    ).toEqual({
      requestId: "req-cancel",
      command: MainCancelQueuedItemCommand,
      payload: {
        botId,
        runId: queuedRunId,
        expectedRevision: 1,
      },
    });

    expect(
      makeMainPromoteQueuedItemToSteerEnvelope({
        requestId: "req-promote",
        botId,
        queuedRunId,
        targetRunId: runId,
        expectedRevision: 2,
      }),
    ).toEqual({
      requestId: "req-promote",
      command: MainPromoteQueuedItemToSteerCommand,
      payload: {
        botId,
        queuedRunId,
        targetRunId: runId,
        expectedRevision: 2,
      },
    });

    expect(
      makeMainUpdateModelEnvelope({
        requestId: "req-model",
        expectedVersion: 3,
        botId,
        defaultModel: {
          instanceId: ProviderInstanceId.make("pi-1"),
          model: "local/next",
          effort: "high",
        },
      }),
    ).toEqual({
      requestId: "req-model",
      expectedVersion: 3,
      command: MainUpdateModelCommand,
      payload: {
        botId,
        defaultModel: {
          instanceId: "pi-1",
          model: "local/next",
          effort: "high",
        },
      },
    });
  });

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
      version: 1,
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
      eligible: false,
      reason: "project_grant_required",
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
