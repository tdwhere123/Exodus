import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  IsoDateTime,
  TurnItemId,
  AnchorId,
  BindingId,
  ConversationId,
  EntityVersion,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import {
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  TimelineWindowCursor,
} from "@exodus/contracts/conversation";
import { EXODUS_TIMELINE_QUERY_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import {
  createTimelineQueryInvoker,
  makeChapterCreateMarkEnvelope,
  makeChapterDeleteMarkEnvelope,
  makeChapterRenameMarkEnvelope,
  makeTimelineRoomHistoryRequest,
  makeTimelineRulerRequest,
  makeTimelineSearchRequest,
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  makeTimelineWindowPageRequest,
  type TimelineQueryRpcFailure,
} from "../../../src/conversation/timeline/envelopes.ts";

const timestamp = "2026-11-26T00:00:00.000Z";

const CONV_1 = ConversationId.make("conv-1");
const BIND_1 = BindingId.make("bind-1");

describe("Exodus client-runtime timeline", () => {
  it("keeps matter scope on search, both anchor forms and cursor pages", () => {
    const scope = { conversationId: CONV_1, matterId: "matter-a" };
    const cursor = TimelineWindowCursor.make("page-a");
    expect(makeTimelineSearchRequest({ ...scope, query: "observer", cursor })).toEqual({
      ...scope,
      query: "observer",
      cursor,
    });
    expect(
      makeTimelineWindowAroundAnchorRequest({ ...scope, anchorId: AnchorId.make("chapter") }),
    ).toMatchObject(scope);
    expect(
      makeTimelineWindowAroundTurnItemRequest({
        ...scope,
        bindingId: BIND_1,
        turnItemId: TurnItemId.make("message"),
      }),
    ).toMatchObject(scope);
    expect(makeTimelineWindowPageRequest({ ...scope, cursor, direction: "older" })).toEqual({
      ...scope,
      cursor,
      direction: "older",
    });
  });

  it.effect("builds chapter command envelopes and timeline query requests cleanly", () =>
    Effect.gen(function* () {
      const dispatch = createExodusDispatchCommand(
        Atom.runtime(
          Layer.effect(
            EnvironmentRegistry.EnvironmentRegistry,
            Effect.die("Only validates chapter dispatch metadata"),
          ),
        ),
      );
      const createEnv = makeChapterCreateMarkEnvelope({
        requestId: "req-c",
        conversationId: CONV_1,
        bindingId: BIND_1,
        turnItemId: TurnItemId.make("item-4"),
        title: "Refactor boundary",
      });
      expect(dispatch.requiredScopes(createEnv)).toEqual([AuthOrchestrationOperateScope]);
      expect(createEnv.command).toBe(ChapterCreateMarkCommand);
      expect("expectedVersion" in createEnv).toBe(false);

      const renameEnv = makeChapterRenameMarkEnvelope({
        requestId: "req-r",
        anchorId: AnchorId.make("anchor-1"),
        title: "Renamed mark",
        expectedVersion: EntityVersion.make(2),
      });
      expect(renameEnv.command).toBe(ChapterRenameMarkCommand);
      expect("expectedVersion" in renameEnv).toBe(false);
      expect(renameEnv.payload.expectedVersion).toBe(2);

      const deleteEnv = makeChapterDeleteMarkEnvelope({
        requestId: "req-d",
        anchorId: AnchorId.make("anchor-1"),
        expectedVersion: EntityVersion.make(3),
      });
      expect(deleteEnv.command).toBe(ChapterDeleteMarkCommand);

      const cursor = TimelineWindowCursor.make("opaque-cursor-1");

      const recordedCalls: Array<{ method: string; payload: unknown }> = [];
      const invoker = createTimelineQueryInvoker<TimelineQueryRpcFailure>((method, payload) => {
        recordedCalls.push({ method, payload });
        return Effect.succeed({ ok: true } as never);
      });
      yield* invoker.ruler(makeTimelineRulerRequest({ conversationId: CONV_1, bucketCount: 32 }));
      yield* invoker.windowAround(
        makeTimelineWindowAroundAnchorRequest({
          conversationId: CONV_1,
          anchorId: AnchorId.make("anchor-1"),
          beforeCount: 5,
          afterCount: 5,
        }),
      );
      yield* invoker.windowAround(
        makeTimelineWindowAroundTurnItemRequest({
          conversationId: CONV_1,
          bindingId: BIND_1,
          turnItemId: TurnItemId.make("item-12"),
        }),
      );
      yield* invoker.windowAround(
        makeTimelineWindowPageRequest({
          conversationId: CONV_1,
          cursor,
          direction: "older",
          limit: 20,
        }),
      );
      yield* invoker.search(
        makeTimelineSearchRequest({
          conversationId: CONV_1,
          query: "obsidian",
          from: IsoDateTime.make("2026-11-01T00:00:00.000Z"),
          to: IsoDateTime.make(timestamp),
          bindingId: BIND_1,
          order: "chronological",
        }),
      );

      expect(recordedCalls.at(-1)?.payload).toEqual({
        conversationId: CONV_1,
        query: "obsidian",
        from: "2026-11-01T00:00:00.000Z",
        to: timestamp,
        bindingId: BIND_1,
        order: "chronological",
      });

      yield* invoker.roomHistory(
        makeTimelineRoomHistoryRequest({
          roomId: RoomId.make("room-1"),
          beforeSeq: 42,
          limit: 25,
        }),
      );
      expect(recordedCalls.at(-1)?.payload).toEqual({
        roomId: "room-1",
        beforeSeq: 42,
        limit: 25,
      });
      expect(recordedCalls.map((call) => call.method)).toEqual([
        EXODUS_TIMELINE_QUERY_METHODS.ruler,
        EXODUS_TIMELINE_QUERY_METHODS.windowAround,
        EXODUS_TIMELINE_QUERY_METHODS.windowAround,
        EXODUS_TIMELINE_QUERY_METHODS.windowAround,
        EXODUS_TIMELINE_QUERY_METHODS.search,
        EXODUS_TIMELINE_QUERY_METHODS.roomHistory,
      ]);
    }),
  );
});
