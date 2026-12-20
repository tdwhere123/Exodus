// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify pinned Pi executable before registering tests.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { RoomSendMessageCommand, type RoomMessage } from "@exodus/contracts/conversation";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { listRoomTimelineMessages } from "../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import { runDaemonWithOptions } from "../../../src/execution/engine/effects/EffectWorker.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { checkRoomUsage, createUsageRoom } from "./roomUsage.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

it.live(
  "records without a model call, hands off across three Room members, and charges an explicit summary as a separate task",
  () =>
    Effect.gen(function* () {
      const replies = [
        "Alder proposes one shared boundary.",
        "Birch confirms the proposed boundary.",
        "Cedar adds the recovery requirement.",
        "Alder summarizes all three contributions.",
      ];
      const inputTokens = [13, 17, 23, 29];
      const pi = yield* makePiTestHarness({
        replies: replies.map((text, index) => ({
          chunks: [{ text }],
          promptTokens: inputTokens[index]!,
        })),
      });
      yield* pi.instance.snapshot.refresh;
      const model = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch();
        const sql = yield* SqlClient.SqlClient;
        const { room, coordinator, recipient, other } = yield* createUsageRoom(model);
        const recordedText = "Recorded Room material: the shared boundary must preserve recovery.";
        const record = {
          command: RoomSendMessageCommand,
          requestId: RequestId.make("three-member-record-only"),
          payload: { roomId: room.roomId, text: recordedText, mentions: [], recordOnly: true },
        } as const;
        const recorded = yield* dispatch(record);
        expect(recorded.outcome).toMatchObject({ kind: "success", value: { deliveries: [] } });
        expect((yield* dispatch(record)).outcome).toEqual(recorded.outcome);
        yield* checkRoomUsage(room.roomId, pi.endpoint.requests, {
          initial: [],
          runs: [],
          calls: [],
          publicMessages: 1,
        });
        expect(yield* sql`SELECT delivery_id FROM exodus_recipient_deliveries`).toEqual([]);
        const [recordedMessage] = yield* listRoomTimelineMessages({ roomId: room.roomId });
        expect(recordedMessage).toMatchObject({
          bodyText: recordedText,
          author: { kind: "user" },
          publicationStatus: "committed",
        });
        const citation = {
          kind: "resource",
          resourceKind: "source",
          sourceRef: {
            sourceId: recordedMessage!.sourceId,
            revision: recordedMessage!.revision,
          },
          label: "@Birch and @Cedar",
        } as const;

        const targets = [coordinator.botId, recipient.botId, other.botId, coordinator.botId];
        const instructions = [
          "Use the recorded Room material and propose a boundary.",
          "Birch, review Alder's boundary.",
          "Cedar, extend Birch's review with recovery details.",
          "Alder, summarize the three contributions once.",
        ];
        let priorReply: RoomMessage | undefined;
        for (const [index, botId] of targets.entries()) {
          const envelope = {
            command: RoomSendMessageCommand,
            requestId: RequestId.make(`three-member-turn-${index}`),
            payload: {
              roomId: room.roomId,
              text: instructions[index]!,
              // A direct reply keeps its source link, while the selected recipient
              // owns routing even when the previous author is another member.
              mentions: index === 0 ? [citation] : [{ kind: "bot" as const, botId }],
              ...(priorReply === undefined ? {} : { replyToMessageId: priorReply.messageId }),
            },
          } as const;
          const sent = yield* dispatch(envelope);
          expect(sent.outcome.kind).toBe("success");
          expect((yield* dispatch(envelope)).outcome).toEqual(sent.outcome);
          yield* checkRoomUsage(room.roomId, pi.endpoint.requests, {
            initial: [],
            runs: targets.slice(0, index + 1),
            calls: targets.slice(0, index + 1).map(() => 1),
            inputTokens: inputTokens.slice(0, index + 1),
            publicMessages: 1 + (index + 1) * 2,
          });
          const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
          const humanMessage = timeline.at(-2)!;
          const reply = timeline.at(-1)!;
          expect(humanMessage).toMatchObject({
            bodyText: instructions[index],
            mentions: envelope.payload.mentions,
            replyToMessageId: priorReply?.messageId ?? null,
          });
          expect(reply).toMatchObject({
            bodyText: replies[index],
            author: { kind: "bot", botId },
            replyToMessageId: humanMessage.messageId,
            publicationStatus: "committed",
          });
          const body = pi.endpoint.requests[index]!.body as { messages: unknown };
          const context = JSON.stringify(body.messages);
          expect(context).toContain(recordedText);
          expect(context).toContain(instructions[index]!);
          for (const committedReply of replies.slice(0, index))
            expect(context).toContain(committedReply);
          for (const futureReply of replies.slice(index))
            expect(context).not.toContain(futureReply);
          priorReply = reply;
        }
        // Three people, four explicit tasks, four model requests, 82 input and
        // 20 output tokens. A summary is neither free nor an automatic wake.
        expect(pi.endpoint.requests).toHaveLength(4);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
