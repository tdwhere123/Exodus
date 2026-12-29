import {
  ProjectId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { CompactionId, RestartSummaryConfirmationCardL1 } from "@exodus/contracts/conversation";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { foldDomainProjectionStream } from "../../../src/protocol/projection/projectionReducer.ts";
import {
  formatRestartSummaryConfirmationPreview,
  selectConversationWorkLocation,
  selectCurrentSegmentBindingForBot,
  selectProjectSwitchTargetState,
  selectRestorableSegmentsForBot,
  selectSegmentBindingsForConversation,
} from "../../../src/conversation/segment/selectors.ts";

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
    expect(selectConversationWorkLocation(state, CONV_ID, null)).toEqual({ kind: "unknown" });
    const thread = {
      id: "thread-2",
      projectId: PROJ_1,
      worktreePath: "/copies/feature",
      branch: "feature",
    };
    expect(selectConversationWorkLocation(state, CONV_ID, thread)).toMatchObject({
      kind: "bound",
      cwd: "/copies/feature",
      branch: "feature",
    });
    expect(selectConversationWorkLocation(state, CONV_ID, { ...thread, id: "thread-1" })).toEqual({
      kind: "unknown",
    });

    const restorable = selectRestorableSegmentsForBot(state, BOT_ID);
    expect(restorable.map((binding) => binding.bindingId)).toEqual([BIND_1]);

    const grantedTarget = selectProjectSwitchTargetState(state, BOT_ID, PROJ_1);
    expect(grantedTarget.eligible).toBe(true);
    expect(grantedTarget.requiresGrantPrompt).toBe(false);
    expect(grantedTarget.existingValidBinding).toBeNull();
    const otherMatterInvalidated = {
      ...state,
      bindings: {
        ...state.bindings,
        [BIND_3]: { ...state.bindings[BIND_3]!, matterId: "another" },
      },
    };
    expect(
      selectProjectSwitchTargetState(otherMatterInvalidated, BOT_ID, PROJ_1).existingValidBinding
        ?.bindingId,
    ).toBe(BIND_2);

    const ungrantedTarget = selectProjectSwitchTargetState(state, BOT_ID, PROJ_UNGRANTED);
    expect(ungrantedTarget.eligible).toBe(true);
    expect(ungrantedTarget.requiresGrantPrompt).toBe(false);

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
