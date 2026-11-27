import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  ProjectId, ThreadId, BindingId, BotId, ConversationId, EntityVersion, SourceId, } from "@exodus/contracts/protocol/identity";
import {
  CompactionId, RestartSummaryConfirmationCardL1, SegmentConfirmRestartSummaryCommand, SegmentOpenNewCommand, SegmentRestartCommand, SegmentRestoreCommand, SegmentSwitchProjectCommand, } from "@exodus/contracts/conversation";
import {
  DomainProjectionStreamItem, ProjectionCursor, } from "@exodus/contracts/protocol/projection";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import {
  createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import { foldDomainProjectionStream } from "../../../src/protocol/projection/projectionReducer.ts";
import { formatRestartSummaryConfirmationPreview, selectCurrentSegmentBindingForBot, selectProjectSwitchTargetState, selectRestorableSegmentsForBot, selectSegmentBindingsForConversation } from "../../../src/conversation/segment/selectors.ts";
import { makeSegmentConfirmRestartSummaryEnvelope, makeSegmentOpenNewEnvelope, makeSegmentRestartEnvelope, makeSegmentRestoreEnvelope, makeSegmentSwitchProjectEnvelope } from "../../../src/conversation/segment/envelopes.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeRestartCard = Schema.decodeSync(RestartSummaryConfirmationCardL1);

const BOT_ID = BotId.make("bot-1");
const CONV_ID = ConversationId.make("conv-1");
const BIND_1 = BindingId.make("bind-1");
const BIND_2 = BindingId.make("bind-2");
const BIND_3 = BindingId.make("bind-3");
const BIND_WORKER = BindingId.make("bind-worker");
const PROJ_1 = ProjectId.make("proj-1");
const PROJ_UNGRANTED = ProjectId.make("proj-ungranted");

describe("Exodus client-runtime segments", () => {
  it("builds segment lifecycle command envelopes cleanly", () => {
    const dispatch = createExodusDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only validates segment dispatch metadata"),
        ),
      ),
    );
    const switchEnv = makeSegmentSwitchProjectEnvelope({
      requestId: "req-switch",
      botId: BOT_ID,
      projectId: PROJ_1,
      createNew: true,
    });
    expect(dispatch.requiredScopes(switchEnv)).toEqual([AuthOrchestrationOperateScope]);
    expect(switchEnv.command).toBe(SegmentSwitchProjectCommand);
    expect(switchEnv.payload).toEqual({ botId: BOT_ID, projectId: PROJ_1, createNew: true });

    const openEnv = makeSegmentOpenNewEnvelope({
      requestId: "req-open",
      botId: BOT_ID,
      projectId: null,
    });
    expect(openEnv.command).toBe(SegmentOpenNewCommand);

    const restoreEnv = makeSegmentRestoreEnvelope({
      requestId: "req-restore",
      botId: BOT_ID,
      bindingId: BIND_1,
    });
    expect(restoreEnv.command).toBe(SegmentRestoreCommand);

    const restartEnv = makeSegmentRestartEnvelope({
      requestId: "req-restart",
      botId: BOT_ID,
      mode: "with_summary",
    });
    expect(restartEnv.command).toBe(SegmentRestartCommand);

    const confirmEnv = makeSegmentConfirmRestartSummaryEnvelope({
      requestId: "req-confirm",
      botId: BOT_ID,
      sourceBindingId: BIND_2,
      compactionId: CompactionId.make("compact-1"),
      includeRecentHistory: false,
      expectedVersion: EntityVersion.make(2),
    });
    expect(confirmEnv.command).toBe(SegmentConfirmRestartSummaryCommand);
    expect(confirmEnv.expectedVersion).toBe(2);
  });

  it("selects ordered segment bindings, active grants, restorable segments, and formats confirmation cards", () => {
    const state = foldDomainProjectionStream([
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "s-1", sequence: 10 }),
          bots: [
            {
              botId: BOT_ID,
              name: "Orchid",
              avatar: null,
              identityColor: "sage",
              defaultModel: null,
              lifecycle: "active",
              isMain: true,
              deletionBarrierAt: null,
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          ],
          grants: [
            {
              botId: BOT_ID,
              projectId: PROJ_1,
              status: "active",
              revision: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          ],
          conversations: [
            {
              conversationId: CONV_ID,
              kind: "main",
              botId: BOT_ID,
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          ],
          bindings: [
            {
              bindingId: BIND_2,
              conversationId: CONV_ID,
              botId: BOT_ID,
              kind: "bot_main",
              generation: 2,
              projectId: PROJ_1,
              threadId: ThreadId.make("thread-2"),
              status: "valid",
              invalidationReason: null,
              version: 1,
              createdAt: "2026-11-26T00:05:00.000Z",
              updatedAt: timestamp,
            },
            {
              bindingId: BIND_1,
              conversationId: CONV_ID,
              botId: BOT_ID,
              kind: "bot_main",
              generation: 1,
              projectId: null,
              threadId: ThreadId.make("thread-1"),
              status: "valid",
              invalidationReason: null,
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
            {
              bindingId: BIND_3,
              conversationId: CONV_ID,
              botId: BOT_ID,
              kind: "bot_main",
              generation: 3,
              projectId: PROJ_1,
              threadId: ThreadId.make("thread-3"),
              status: "invalidated",
              invalidationReason: "model_incompatible",
              version: 2,
              createdAt: "2026-11-26T00:10:00.000Z",
              updatedAt: timestamp,
            },
            {
              bindingId: BIND_WORKER,
              conversationId: CONV_ID,
              botId: BOT_ID,
              kind: "ephemeral_worker",
              generation: 1,
              projectId: null,
              threadId: ThreadId.make("thread-w"),
              status: "valid",
              invalidationReason: null,
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          ],
          currentBindings: [
            {
              scope: { kind: "conversation", conversationId: CONV_ID },
              bindingId: BIND_2,
              version: 1,
              updatedAt: timestamp,
            },
          ],
        },
      }),
    ]);

    const ordered = selectSegmentBindingsForConversation(state, CONV_ID);
    expect(ordered.map((binding) => binding.bindingId)).toEqual([BIND_1, BIND_2, BIND_3]);

    const current = selectCurrentSegmentBindingForBot(state, BOT_ID);
    expect(current?.binding.bindingId).toBe(BIND_2);

    const restorable = selectRestorableSegmentsForBot(state, BOT_ID);
    expect(restorable.map((binding) => binding.bindingId)).toEqual([BIND_1]);

    const grantedTarget = selectProjectSwitchTargetState(state, BOT_ID, PROJ_1);
    expect(grantedTarget.eligible).toBe(true);
    expect(grantedTarget.requiresGrantPrompt).toBe(false);
    expect(grantedTarget.existingValidBinding?.bindingId).toBe(BIND_2);

    const ungrantedTarget = selectProjectSwitchTargetState(state, BOT_ID, PROJ_UNGRANTED);
    expect(ungrantedTarget.eligible).toBe(false);
    expect(ungrantedTarget.requiresGrantPrompt).toBe(true);

    const card = decodeRestartCard({
      kind: "restart_summary_confirmation",
      conversationId: CONV_ID,
      botId: BOT_ID,
      sourceBindingId: BIND_2,
      sourceThreadId: "thread-2",
      projectId: PROJ_1,
      compactionId: "compact-1",
      compactionSummaryPreview: "Earlier analysis",
      constituentSources: [
        {
          sourceId: SourceId.make("src-1"),
          revision: 1,
        },
      ],
      recentTurnCount: 4,
      explicitSources: [],
      hasBlockedSources: false,
      blockedReason: null,
      defaultMode: "with_summary",
    });
    expect(formatRestartSummaryConfirmationPreview(card)).toEqual({
      sourceBindingId: BIND_2,
      projectId: PROJ_1,
      compactionId: CompactionId.make("compact-1"),
      compactionSummaryPreview: "Earlier analysis",
      constituentSourceCount: 1,
      explicitSourceCount: 0,
      recentTurnCount: 4,
      hasBlockedSources: false,
      blockedReason: null,
      defaultMode: "with_summary",
    });
  });
});
