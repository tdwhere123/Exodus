import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  RunId,
  ThreadId,
  BindingId,
  Bot,
  BotId,
  ConversationId,
} from "@exodus/contracts/protocol/identity";
import { ForkProjection } from "@exodus/contracts/conversation";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import * as Schema from "effect/Schema";

import { foldDomainProjectionStream } from "../../../src/protocol/projection/projectionReducer.ts";
import {
  selectForkById,
  selectForkEffectiveModel,
  selectForksByOrigin,
} from "../../../src/conversation/fork/selectors.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeFork = Schema.decodeUnknownSync(ForkProjection);

const BOT_ID = BotId.make("bot-1");
const ORIGIN_CONV = ConversationId.make("conv-main-1");
const ORIGIN_BIND = BindingId.make("bind-main-1");
const FORK_1 = ConversationId.make("conv-fork-1");
const FORK_2 = ConversationId.make("conv-fork-2");

describe("Exodus client-runtime fork", () => {
  it("selects forks and effective models", () => {
    const bot = decodeBot({
      botId: BOT_ID,
      name: "Cedar",
      avatar: null,
      identityColor: "sage",
      defaultModel: { instanceId: "pi-1", model: "anthropic/sonnet-4", effort: "medium" },
      lifecycle: "active",
      isMain: true,
      deletionBarrierAt: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    const fork1 = decodeFork({
      forkConversationId: FORK_1,
      botId: BOT_ID,
      originConversationId: ORIGIN_CONV,
      originBindingId: ORIGIN_BIND,
      originThreadId: ThreadId.make("thread-main-1"),
      originCutRunId: RunId.make("run-7"),
      originTurnItemId: null,
      originDisplayOrder: 3,
      mode: "native_fork",
      projectId: null,
      bindingId: BindingId.make("bind-fork-1"),
      threadId: ThreadId.make("thread-fork-1"),
      modelOverride: { instanceId: "pi-2", model: "openai/gpt-5", effort: "high" },
      handoffId: null,
      title: "Branch A",
      status: "active",
      failureReason: null,
      version: 1,
      createdAt: "2026-11-26T00:02:00.000Z",
      updatedAt: "2026-11-26T00:02:00.000Z",
    });

    const fork2 = decodeFork({
      forkConversationId: FORK_2,
      botId: BOT_ID,
      originConversationId: ORIGIN_CONV,
      originBindingId: ORIGIN_BIND,
      originThreadId: ThreadId.make("thread-main-1"),
      originCutRunId: null,
      originTurnItemId: null,
      originDisplayOrder: 5,
      mode: "summary_continuation",
      projectId: ProjectId.make("proj-2"),
      bindingId: BindingId.make("bind-fork-2"),
      threadId: ThreadId.make("thread-fork-2"),
      modelOverride: null,
      handoffId: null,
      title: "Branch B",
      status: "active",
      failureReason: null,
      version: 1,
      createdAt: "2026-11-26T00:01:00.000Z",
      updatedAt: "2026-11-26T00:01:00.000Z",
    });

    const state = foldDomainProjectionStream([
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "s-1", sequence: 1 }),
          bots: [bot],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          forks: [fork1, fork2],
        },
      }),
    ]);

    expect(selectForkById(state, FORK_1)?.title).toBe("Branch A");
    expect(selectForksByOrigin(state, ORIGIN_CONV).map((item) => item.forkConversationId)).toEqual([
      FORK_2,
      FORK_1,
    ]);
    expect(selectForkEffectiveModel(state, FORK_1)?.model).toBe("openai/gpt-5");
    expect(selectForkEffectiveModel(state, FORK_2)?.model).toBe("anthropic/sonnet-4");
  });
});
