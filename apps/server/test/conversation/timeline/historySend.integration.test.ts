// @effect-diagnostics nodeBuiltinImport:off - check the pinned Pi executable at suite registration.
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import { SegmentSwitchResult } from "@exodus/contracts/conversation";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { ChapterService } from "../../../src/conversation/chapter/chapterService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { TimelineQuery } from "../../../src/conversation/timeline/timelineQuery.ts";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/engine/effects/EffectWorker.ts";
import { ProjectionStoreV2 } from "../../../src/execution/engine/projection/ProjectionStore.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../../testkit/execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../../testkit/pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeSwitchResult = Schema.decodeUnknownEffect(SegmentSwitchResult);

it.live("sends to the current Main segment after returning from an unloaded anchor", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({
      replies: Array.from({ length: 12 }, (_, index) => ({ chunks: [{ text: `Reply ${index}` }] })),
    });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      yield* runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
      const main = yield* MainService;
      const timeline = yield* TimelineQuery;
      const projection = yield* ProjectionStoreV2;
      const events = yield* EventSinkV2;
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const { bot } = yield* (yield* BotService).createBot({
        name: "Timeline reader",
        identityColor: "green",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });

      const send = Effect.fn("HistorySend.send")(function* (text: string) {
        const { result } = yield* main.send({ botId: bot.botId, text });
        const terminal = yield* events
          .stream({
            bounded: true,
            threadId: result.threadId,
            afterSequence: 0,
            eventType: "run.updated",
          })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.userMessageId === result.messageId &&
                ["completed", "interrupted", "failed", "cancelled"].includes(event.payload.status),
            ),
            Stream.runHead,
            Effect.timeout("20 seconds"),
          );
        expect(Option.getOrThrow(terminal).event.payload).toMatchObject({ status: "completed" });
        return result;
      });

      const first = yield* send("Remember this checkpoint");
      const { conversationId } = first;
      const old = yield* projection.getThreadProjection(first.threadId);
      const checkpoint = old.turnItems.find(
        (item) => item.type === "user_message" && item.messageId === first.messageId,
      );
      assert(checkpoint);
      const { anchor } = yield* (yield* ChapterService).createUserMark({
        conversationId,
        bindingId: first.bindingId,
        turnItemId: checkpoint.id,
        title: "Checkpoint",
      });
      const binding = (yield* main.getState(bot.botId))?.binding;
      assert(binding);
      const receipt = yield* dispatch({
        requestId: RequestId.make("open-fresh-main"),
        expectedVersion: binding.version,
        command: "segment.openNew",
        payload: { botId: bot.botId, projectId: null },
      });
      assert(receipt.outcome.kind === "success");
      const opened = yield* decodeSwitchResult(receipt.outcome.value);
      assert(opened.kind === "switched");
      const current = opened.binding;
      expect(current.bindingId).not.toBe(first.bindingId);
      expect(current.threadId).not.toBe(first.threadId);

      for (let index = 0; index < 10; index++) yield* send(`Current question ${index}`);
      const history = yield* projection.getThreadProjection(current.threadId);
      const latest = history.turnItems.at(-1);
      assert(latest);
      const readLatest = timeline.windowAround({
        conversationId,
        bindingId: current.bindingId,
        turnItemId: latest.id,
        beforeCount: history.turnItems.length - 1,
        afterCount: 0,
      });
      const tail = yield* readLatest;
      expect(history.turnItems.filter((item) => item.type === "user_message")).toHaveLength(10);
      expect(tail.items.map((item) => item.turnItemId)).toEqual(
        history.turnItems.map((item) => item.id),
      );
      expect(tail.hasOlder).toBe(true);
      expect(tail.hasNewer).toBe(false);
      expect(tail.items.every((item) => item.bindingId === current.bindingId)).toBe(true);

      const jump = yield* timeline.windowAround({
        conversationId,
        anchorId: anchor.anchorId,
        beforeCount: 0,
        afterCount: 0,
      });
      expect(jump.items).toMatchObject([{ bindingId: first.bindingId, turnItemId: checkpoint.id }]);
      expect(jump.hasNewer).toBe(true);
      const returned = yield* readLatest;
      expect(returned.items.map((item) => item.turnItemId)).toEqual(
        tail.items.map((item) => item.turnItemId),
      );

      const sent = yield* send("Continue after reading the checkpoint");
      expect(sent).toMatchObject({
        conversationId,
        bindingId: current.bindingId,
        threadId: current.threadId,
        bindingCreated: false,
      });
      const updated = yield* projection.getThreadProjection(current.threadId);
      const message = expect.objectContaining({ type: "user_message", messageId: sent.messageId });
      expect(updated.turnItems).toContainEqual(message);
      const previous = yield* projection.getThreadProjection(first.threadId);
      expect(previous.turnItems).not.toContainEqual(message);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);
