import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify pinned Pi executable before registering tests.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { expect, it } from "@effect/vitest";
import {
  RoomSendMessageCommand,
  RoomDecideInvitationCommand,
  RoomSetInvitationGrantCommand,
} from "@exodus/contracts/conversation";
import {
  CommandId,
  PositiveInt,
  RequestId,
  type BindingId,
  type BotId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";

import {
  RoomInviteMemberToolName,
  RoomInviteRosterToolName,
} from "../../../src/access/tool-policy/toolCatalog.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { RoomCrudService } from "../../../src/conversation/room/crud/roomCrudService.ts";
import { listRoomTimelineMessages } from "../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import { RuntimeRequestActor } from "../../../src/execution/commands/thread/runtimeRequests.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { checkRoomUsage, createUsageRoom } from "./roomUsage.testkit.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import { initializeMcp, mcpRequest } from "../access/executionHttpTestkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const question = "Which cases should we test?";

it.live.each(["default", "single", "parallel", "all", "quoted"] as const)(
  "limits %s Room delivery to the selected members and replays the same send without new Runs",
  (route) =>
    Effect.gen(function* () {
      const both = Promise.withResolvers<void>();
      let entered = 0;
      const reply = {
        chunks: [{ text: "Direct response." }],
        beforeReply: () => {
          if (++entered === (route === "all" ? 3 : 2) || (route !== "parallel" && route !== "all"))
            both.resolve();
          return both.promise;
        },
      };
      const pi = yield* makePiTestHarness({ replies: [reply, reply, reply] });
      yield* Effect.addFinalizer(() => Effect.sync(() => both.resolve()));
      yield* pi.instance.snapshot.refresh;
      const defaultModel = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch();
        const {
          coordinator: a,
          recipient: b,
          other: c,
          room,
        } = yield* createUsageRoom(defaultModel);
        const targets =
          route === "all"
            ? [a.botId, b.botId, c.botId]
            : route === "parallel"
              ? [b.botId, c.botId]
              : route === "single"
                ? [b.botId]
                : [];
        const initial = targets.length ? targets : [a.botId];
        // Quoted names are material, never routing credentials.
        const text =
          route === "quoted"
            ? 'Quoted material only: "@Birch asks @Cedar to review". Alder, explain this quote.'
            : "Direct room question marker.";
        const envelope = {
          command: RoomSendMessageCommand,
          requestId: RequestId.make("direct-room-send"),
          payload: {
            roomId: room.roomId,
            text,
            mentions: targets.map((botId) => ({ kind: "bot" as const, botId })),
          },
        } as const;

        const sent = yield* dispatch(envelope);
        expect(sent.outcome.kind).toBe("success");
        expect((yield* dispatch(envelope)).outcome).toEqual(sent.outcome);
        yield* checkRoomUsage(room.roomId, pi.endpoint.requests, {
          initial,
          runs: initial,
          calls: initial.map(() => 1),
          publicMessages: 1 + initial.length,
        });
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

function parseStructured(raw: string): unknown {
  for (const line of raw.split("\n")) {
    const data = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
    if (data.startsWith("{")) {
      const { result } = JSON.parse(data) as { result?: { structuredContent?: unknown } };
      if (result !== undefined) return result.structuredContent;
    }
  }
  return undefined;
}

it.live(
  "invites one direct Room recipient through the authorized MCP and real Pi queue, without waking the coordinator twice",
  () =>
    Effect.gen(function* () {
      const coordinatorEntered = Promise.withResolvers<void>();
      const coordinatorRelease = Promise.withResolvers<void>();
      const recipientEntered = Promise.withResolvers<void>();
      const recipientRelease = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          coordinatorRelease.resolve();
          recipientRelease.resolve();
        }),
      );
      const invitationTool = "mcp__exodus__exodus_room_invite_member";
      const retryArguments = { recipientBotId: "", question };
      const pi = yield* makePiTestHarness({
        replies: [
          {
            beforeReply: () => {
              coordinatorEntered.resolve();
              return coordinatorRelease.promise;
            },
            chunks: [
              {
                toolCalls: [
                  {
                    id: "retry-fixture-invitation",
                    name: invitationTool,
                    arguments: retryArguments,
                  },
                ],
              },
            ],
          },
          {
            beforeReply: () => {
              recipientEntered.resolve();
              return recipientRelease.promise;
            },
            chunks: [{ text: "Birch: I received the Room invitation." }],
          },
          { chunks: [{ text: "Coordinator: quoted @Birch must not send." }] },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      const defaultModel = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;

      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch();
        const orchestrator = yield* InternalCommandWrites;
        const bots = yield* BotService;
        const rooms = yield* RoomCrudService;
        const sql = yield* SqlClient.SqlClient;
        const registry = yield* McpSessionRegistry;
        const events = yield* OrchestrationEventStore;
        const { commits } = yield* events.subscribeExodusCommits;
        const { coordinator, recipient, other, room } = yield* createUsageRoom(defaultModel);
        const { bot: outside } = yield* bots.createBot({
          name: "Oak",
          identityColor: "amber",
          defaultModel,
        });
        yield* rooms.createRoom({
          name: "Other room",
          coordinatorBotId: outside.botId,
          memberBotIds: [],
        });
        const humanText = "Ask for help with the one actual Room question.";
        const sent = yield* dispatch<typeof RoomSendMessageCommand>({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("invite:fixture-human-message"),
          payload: { roomId: room.roomId, text: humanText },
        });
        expect(sent.outcome.kind).toBe("success");
        yield* Effect.promise(() => coordinatorEntered.promise).pipe(Effect.timeout("15 seconds"));

        const makeCaller = Effect.fn("RoomInvitationTest.caller")(function* (botId: BotId) {
          const [binding] = yield* sql<{
            bindingId: BindingId;
            threadId: ThreadId;
            runId: RunId;
            generation: number;
          }>`
          SELECT binding.binding_id AS bindingId, binding.thread_id AS threadId,
                 binding.generation, run.run_id AS runId
          FROM exodus_execution_bindings AS binding
          JOIN exodus_runs AS run ON run.thread_id = binding.thread_id
          WHERE binding.bot_id = ${botId} AND binding.conversation_id = ${room.conversationId}
            AND binding.status = 'valid' AND run.status IN ('running', 'starting')
        `;
          if (binding === undefined) return yield* Effect.die("No live Room Run");
          const { config } = yield* registry.issue({
            threadId: binding.threadId,
            providerInstanceId: pi.instanceId,
            execution: {
              bindingId: binding.bindingId,
              bindingGeneration: binding.generation,
              runId: binding.runId,
            },
          });
          const session = yield* initializeMcp(config);
          const call = (recipientBotId?: BotId) =>
            mcpRequest(
              config,
              "tools/call",
              {
                name:
                  recipientBotId === undefined
                    ? RoomInviteRosterToolName
                    : RoomInviteMemberToolName,
                arguments: recipientBotId === undefined ? {} : { recipientBotId, question },
              },
              session,
            ).pipe(Effect.flatMap((res) => Effect.promise(() => res.text())));
          return { call, threadId: binding.threadId };
        });

        const { call, threadId } = yield* makeCaller(coordinator.botId);
        expect(parseStructured(yield* call())).toEqual({
          state: "eligible",
          members: expect.arrayContaining([
            { botId: recipient.botId, name: "Birch" },
            { botId: other.botId, name: "Cedar" },
          ]),
        });
        for (const denied of [coordinator.botId, outside.botId]) {
          expect(parseStructured(yield* call(denied))).not.toMatchObject({ state: "accepted" });
        }

        retryArguments.recipientBotId = recipient.botId;
        const suggested = parseStructured(yield* call(recipient.botId));
        expect(suggested).toMatchObject({ state: "suggested" });
        expect(yield* listRoomTimelineMessages({ roomId: room.roomId })).toHaveLength(1);
        expect(pi.endpoint.requests).toHaveLength(1);
        if (sent.outcome.kind !== "success") return yield* Effect.die("Missing message");
        const confirmation = yield* dispatch(
          {
            command: RoomDecideInvitationCommand,
            requestId: RequestId.make("confirm-suggested-member"),
            payload: {
              roomId: room.roomId,
              messageId: sent.outcome.value.message.messageId,
              recipientBotId: recipient.botId,
              decision: "invite",
            },
          },
          { principal: operatorPrincipal },
        );
        if (confirmation.outcome.kind !== "success")
          return yield* Effect.die("Missing confirmation");
        const first = confirmation.outcome.value;
        expect(first).toMatchObject({ state: "accepted" });
        expect(parseStructured(yield* call(recipient.botId))).toEqual(first);
        expect(parseStructured(yield* call(other.botId))).not.toMatchObject({ state: "accepted" });
        expect(parseStructured(yield* call())).toEqual({ state: "eligible", members: [] });

        yield* Effect.promise(() => recipientEntered.promise).pipe(Effect.timeout("20 seconds"));
        const { call: callFromInvite } = yield* makeCaller(recipient.botId);
        expect(parseStructured(yield* callFromInvite(coordinator.botId))).not.toMatchObject({
          state: "accepted",
        });
        expect(JSON.stringify(pi.endpoint.requests[1]?.body)).toContain(humanText);
        recipientRelease.resolve();
        coordinatorRelease.resolve();
        // Real Pi's approval-required mode must remain authoritative for this write.
        const pending = yield* (yield* EventSinkV2)
          .stream({
            bounded: true,
            threadId,
            afterSequence: 0,
            eventType: "runtime-request.updated",
          })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "runtime-request.updated" && event.payload.status === "pending",
            ),
            Stream.runHead,
            Effect.timeout("15 seconds"),
            Effect.map(Option.getOrThrow),
          );
        if (pending.event.type !== "runtime-request.updated")
          return yield* Effect.die("Expected Pi tool approval");
        yield* orchestrator({
          type: "runtime-request.respond",
          commandId: CommandId.make("invite:fixture-human-approves-pi-retry"),
          threadId,
          requestId: pending.event.payload.id,
          decision: "accept",
        }).pipe(Effect.provideService(RuntimeRequestActor, "user"));

        const messages = yield* Effect.gen(function* () {
          while (true) {
            const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
            if (
              timeline.some(
                (message) =>
                  message.bodyText === "Coordinator: quoted @Birch must not send." &&
                  message.publicationStatus === "committed",
              ) &&
              timeline.some(
                (message) =>
                  message.bodyText === "Birch: I received the Room invitation." &&
                  message.publicationStatus === "committed",
              )
            )
              return timeline;
            yield* PubSub.take(commits);
          }
        }).pipe(
          Effect.timeoutOrElse({
            duration: "25 seconds",
            orElse: () =>
              Effect.gen(function* () {
                const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
                const runStatuses = yield* sql`SELECT status FROM exodus_runs`;
                return yield* Effect.die(
                  new Error(
                    JSON.stringify({
                      timeline: timeline.map(({ bodyText, publicationStatus }) => ({
                        bodyText,
                        publicationStatus,
                      })),
                      runStatuses,
                      requestCount: pi.endpoint.requests.length,
                      firstAdvertised: JSON.stringify(pi.endpoint.requests[0]?.body).includes(
                        invitationTool,
                      ),
                      lastShowsTool: JSON.stringify(pi.endpoint.requests.at(-1)?.body).includes(
                        "retry-fixture-invitation",
                      ),
                    }),
                  ),
                );
              }),
          }),
        );

        const [human, invite] = messages;
        expect(invite).toMatchObject({
          author: { kind: "bot", botId: coordinator.botId },
          replyToMessageId: human!.messageId,
          mentions: [{ kind: "bot", botId: recipient.botId }],
          nativeSource: null,
        });
        expect(
          messages.find((message) => message.bodyText === "Birch: I received the Room invitation."),
        ).toMatchObject({
          author: { kind: "bot", botId: recipient.botId },
          replyToMessageId: invite!.messageId,
        });
        expect(
          yield* sql`
        SELECT recipient_bot_id AS botId FROM exodus_recipient_deliveries
        WHERE room_id = ${room.roomId} ORDER BY created_at
      `,
        ).toEqual([{ botId: coordinator.botId }, { botId: recipient.botId }]);
        // The coordinator's actual Pi process retried the same tool; it saw the accepted
        // result, but did not start another Run. Only its provider continuation is extra.
        expect(pi.endpoint.requests).toHaveLength(3);
        const coordinatorContinuation = JSON.stringify(pi.endpoint.requests[2]?.body);
        expect(coordinatorContinuation).toContain("retry-fixture-invitation");
        expect(coordinatorContinuation).toContain((first as { deliveryId: string }).deliveryId);
        yield* checkRoomUsage(room.roomId, pi.endpoint.requests, {
          initial: [coordinator.botId],
          runs: [coordinator.botId, recipient.botId],
          calls: [2, 1],
          publicMessages: 4,
        });
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "lists recipients read-only and waits for human approval before the first real Pi invitation",
  () =>
    Effect.gen(function* () {
      const actualRecipient = { recipientBotId: "", question };
      const rosterTool = "mcp__exodus__exodus_room_invite_recipients";
      const actualInviteTool = "mcp__exodus__exodus_room_invite_member";
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [
              { toolCalls: [{ id: "fixture-list-members", name: rosterTool, arguments: {} }] },
            ],
          },
          {
            chunks: [
              {
                toolCalls: [
                  {
                    id: "fixture-first-invitation",
                    name: actualInviteTool,
                    arguments: actualRecipient,
                  },
                ],
              },
            ],
          },
          { chunks: [{ text: "Local fixture exchange complete." }] },
          { chunks: [{ text: "Local fixture exchange complete." }] },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      const defaultModel = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch();
        const orchestrator = yield* InternalCommandWrites;
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore;
        const { commits } = yield* events.subscribeExodusCommits;
        const { coordinator, recipient, room } = yield* createUsageRoom(defaultModel);
        actualRecipient.recipientBotId = recipient.botId;
        yield* dispatch(
          {
            command: RoomSetInvitationGrantCommand,
            requestId: RequestId.make("grant-one-invitation"),
            payload: {
              roomId: room.roomId,
              expectedRevision: room.revision,
              botId: recipient.botId,
              allowance: PositiveInt.make(1),
            },
          },
          { principal: operatorPrincipal },
        );
        const sent = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("first-invite-fixture-human-turn"),
          payload: { roomId: room.roomId, text: "Please coordinate a response in this room." },
        });
        expect(sent.outcome.kind).toBe("success");
        const [binding] = yield* sql<{ threadId: ThreadId }>`
          SELECT thread_id AS threadId FROM exodus_execution_bindings
          WHERE conversation_id = ${room.conversationId} AND bot_id = ${coordinator.botId}
        `;
        if (binding === undefined) return yield* Effect.die("Coordinator binding was not created");
        const pending = yield* (yield* EventSinkV2)
          .stream({
            bounded: true,
            threadId: binding.threadId,
            afterSequence: 0,
            eventType: "runtime-request.updated",
          })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "runtime-request.updated" && event.payload.status === "pending",
            ),
            Stream.runHead,
            Effect.timeout("15 seconds"),
            Effect.map(Option.getOrThrow),
          );
        if (pending.event.type !== "runtime-request.updated")
          return yield* Effect.die("Expected native human approval");
        // Reaching the second model request proves the roster did not require approval.
        // The recipient is present in the actual tool result, but neither a dispatch nor
        // an official invitation exists yet.
        expect(pi.endpoint.requests).toHaveLength(2);
        const secondModelRequest = JSON.stringify(pi.endpoint.requests[1]?.body);
        expect(secondModelRequest).toContain("fixture-list-members");
        expect(secondModelRequest).toContain(recipient.botId);
        expect(
          yield* sql`
          SELECT recipient_bot_id AS botId FROM exodus_recipient_deliveries WHERE room_id = ${room.roomId}
        `,
        ).toEqual([{ botId: coordinator.botId }]);
        expect(yield* listRoomTimelineMessages({ roomId: room.roomId })).toHaveLength(1);
        yield* orchestrator({
          type: "runtime-request.respond",
          commandId: CommandId.make("fixture-human-accepts-first-actual-invitation"),
          threadId: binding.threadId,
          requestId: pending.event.payload.id,
          decision: "accept",
        }).pipe(Effect.provideService(RuntimeRequestActor, "user"));

        const committed = yield* Effect.gen(function* () {
          while (true) {
            const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
            if (
              timeline.filter(({ publicationStatus }) => publicationStatus === "committed")
                .length === 4
            )
              return timeline;
            yield* PubSub.take(commits);
          }
        }).pipe(Effect.timeout("20 seconds"));
        const [human, invitation] = committed;
        expect(invitation).toMatchObject({
          author: { kind: "bot", botId: coordinator.botId },
          replyToMessageId: human!.messageId,
          mentions: [{ kind: "bot", botId: recipient.botId }],
        });
        expect(
          committed.find(
            (message) => message.author.kind === "bot" && message.author.botId === recipient.botId,
          ),
        ).toMatchObject({
          replyToMessageId: invitation!.messageId,
          publicationStatus: "committed",
        });
        expect(pi.endpoint.requests).toHaveLength(4);
        yield* checkRoomUsage(room.roomId, pi.endpoint.requests, {
          initial: [coordinator.botId],
          runs: [coordinator.botId, recipient.botId],
          calls: [3, 1],
          publicMessages: 4,
        });
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

it.live.each(["accept", "decline"] as const)(
  "honors actual Pi's %s decision for one public Room reply directed back to the Coordinator",
  (replyDecision) =>
    Effect.gen(function* () {
      const replyTool = "mcp__exodus__exodus_room_reply_to_inviter";
      const inviteTool = "mcp__exodus__exodus_room_invite_member";
      const bMessage = "Birch to Alder: I prefer two narrow Room test cases.";
      const aReply = "Alder received Birch's recommendation and agrees.";
      const invitation = { recipientBotId: "", question, allowReply: true };
      const bCallId = "fixture-public-room-reply";
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [
              {
                toolCalls: [
                  { id: "fixture-grant-room-reply", name: inviteTool, arguments: invitation },
                ],
              },
            ],
          },
        ],
      });
      for (let i = 0; i < 4; i++) {
        const chunks: Array<
          | { text: string }
          | {
              toolCalls: Array<{
                id: string;
                name: string;
                arguments: Readonly<Record<string, unknown>>;
              }>;
            }
        > = [];
        pi.endpoint.enqueue({
          chunks,
          beforeReply: () => {
            const request = pi.endpoint.requests.at(-1)?.body as {
              tools?: Array<{ function?: { name?: string } }>;
              messages?: unknown;
            };
            const canReply = request.tools?.some(({ function: f }) => f?.name === replyTool);
            const context = JSON.stringify(request.messages);
            if (canReply && !context.includes(bCallId)) {
              chunks.push({
                toolCalls: [
                  { id: bCallId, name: replyTool, arguments: { publicMessage: bMessage } },
                ],
              });
            } else {
              chunks.push({
                text:
                  !canReply && context.includes(bMessage) ? aReply : "Local fixture turn complete.",
              });
            }
            return Promise.resolve();
          },
        });
      }
      yield* pi.instance.snapshot.refresh;
      const defaultModel = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch();
        const orchestrator = yield* InternalCommandWrites;
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore;
        const { commits } = yield* events.subscribeExodusCommits;
        const { coordinator: alder, recipient: birch, room } = yield* createUsageRoom(defaultModel);
        invitation.recipientBotId = birch.botId;
        yield* dispatch(
          {
            command: RoomSetInvitationGrantCommand,
            requestId: RequestId.make("grant-invitation-and-return"),
            payload: {
              roomId: room.roomId,
              expectedRevision: room.revision,
              botId: birch.botId,
              allowance: PositiveInt.make(2),
            },
          },
          { principal: operatorPrincipal },
        );
        const bindingFor = (botId: BotId) =>
          Effect.gen(function* () {
            while (true) {
              const [binding] = yield* sql<{ threadId: ThreadId }>`
                SELECT thread_id AS threadId FROM exodus_execution_bindings
                WHERE conversation_id = ${room.conversationId} AND bot_id = ${botId}
              `;
              if (binding !== undefined) return binding;
              yield* PubSub.take(commits);
            }
          }).pipe(Effect.timeout("15 seconds"));
        const pendingFor = (threadId: ThreadId) =>
          Stream.unwrap(
            Effect.map(EventSinkV2, (committedEvents) =>
              committedEvents.stream({
                bounded: true,
                threadId,
                afterSequence: 0,
                eventType: "runtime-request.updated",
              }),
            ),
          ).pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "runtime-request.updated" && event.payload.status === "pending",
            ),
            Stream.runHead,
            Effect.timeout("20 seconds"),
            Effect.map(Option.getOrThrow),
          );
        const respond = (
          threadId: ThreadId,
          pending: Effect.Success<ReturnType<typeof pendingFor>>,
          decision: "accept" | "decline",
        ) => {
          if (pending.event.type !== "runtime-request.updated")
            return Effect.die("Missing actual Pi request");
          return orchestrator({
            type: "runtime-request.respond",
            commandId: CommandId.make(decision + ":" + pending.event.payload.id),
            threadId,
            requestId: pending.event.payload.id,
            decision,
          }).pipe(Effect.provideService(RuntimeRequestActor, "user"));
        };
        const sent = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("fixture-authorize-bounded-room-discussion"),
          payload: { roomId: room.roomId, text: "Alder, please ask Birch and allow one reply." },
        });
        expect(sent.outcome.kind).toBe("success");
        const aThread = (yield* bindingFor(alder.botId)).threadId;
        const aPending = yield* pendingFor(aThread);
        expect(yield* listRoomTimelineMessages({ roomId: room.roomId })).toHaveLength(1);
        yield* respond(aThread, aPending, "accept");
        const bThread = (yield* bindingFor(birch.botId)).threadId;
        const bPending = yield* pendingFor(bThread);
        const publicMessages = yield* listRoomTimelineMessages({ roomId: room.roomId });
        expect(publicMessages.some((message) => message.bodyText === question)).toBe(true);
        expect(publicMessages.every((message) => !message.bodyText.includes("exodus_room_"))).toBe(
          true,
        );
        expect(
          (yield* listRoomTimelineMessages({ roomId: room.roomId })).map(
            ({ bodyText }) => bodyText,
          ),
        ).not.toContain(bMessage);
        expect(
          yield* sql`SELECT recipient_bot_id AS botId FROM exodus_recipient_deliveries WHERE room_id = ${room.roomId} ORDER BY rowid`,
        ).toEqual([{ botId: alder.botId }, { botId: birch.botId }]);
        yield* respond(bThread, bPending, replyDecision);
        if (replyDecision === "decline") {
          const afterDecline = yield* Effect.gen(function* () {
            while (true) {
              const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
              if (
                timeline.some(
                  (message) =>
                    message.nativeSource?.threadId === bThread &&
                    message.publicationStatus === "committed",
                )
              )
                return timeline;
              yield* PubSub.take(commits);
            }
          }).pipe(Effect.timeout("20 seconds"));
          expect(afterDecline.map(({ bodyText }) => bodyText)).not.toContain(bMessage);
          yield* checkRoomUsage(room.roomId, pi.endpoint.requests, {
            initial: [alder.botId],
            runs: [alder.botId, birch.botId],
            calls: [2, 2],
            publicMessages: 4,
          });
          expect(
            yield* sql`SELECT recipient_bot_id AS botId FROM exodus_recipient_deliveries WHERE room_id = ${room.roomId} ORDER BY rowid`,
          ).toEqual([{ botId: alder.botId }, { botId: birch.botId }]);
          return;
        }

        const final = yield* Effect.gen(function* () {
          while (true) {
            const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
            if (
              timeline.some(
                (message) =>
                  message.bodyText === aReply && message.publicationStatus === "committed",
              )
            )
              return timeline;
            yield* PubSub.take(commits);
          }
        }).pipe(
          Effect.timeoutOrElse({
            duration: "25 seconds",
            orElse: () =>
              Effect.gen(function* () {
                const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
                const deliveries =
                  yield* sql`SELECT status, error_code, error_message FROM exodus_recipient_deliveries WHERE room_id = ${room.roomId}`;
                return yield* Effect.die(
                  new Error(
                    JSON.stringify({
                      timeline: timeline.map((m) => m.bodyText),
                      deliveries,
                      requestCount: pi.endpoint.requests.length,
                    }),
                  ),
                );
              }),
          }),
        );
        const publicReply = final.find((message) => message.bodyText === bMessage);
        expect(publicReply).toMatchObject({
          author: { kind: "bot", botId: birch.botId },
          mentions: [{ kind: "bot", botId: alder.botId }],
          nativeSource: null,
          publicationStatus: "committed",
        });
        expect(final.find((message) => message.bodyText === aReply)).toMatchObject({
          author: { kind: "bot", botId: alder.botId },
          replyToMessageId: publicReply!.messageId,
        });
        expect(
          yield* sql`SELECT recipient_bot_id AS botId FROM exodus_recipient_deliveries WHERE room_id = ${room.roomId} ORDER BY rowid`,
        ).toEqual([{ botId: alder.botId }, { botId: birch.botId }, { botId: alder.botId }]);
        const reawakenedA = pi.endpoint.requests.find(({ body }) => {
          const request = body as { tools?: unknown; messages?: unknown };
          return (
            JSON.stringify(request.messages).includes(bMessage) &&
            !JSON.stringify(request.tools).includes(replyTool)
          );
        });
        expect(reawakenedA).toBeDefined();
        expect(JSON.stringify((reawakenedA!.body as { tools: unknown }).tools)).not.toContain(
          inviteTool,
        );
        yield* checkRoomUsage(room.roomId, pi.endpoint.requests, {
          initial: [alder.botId],
          runs: [alder.botId, birch.botId, alder.botId],
          calls: [2, 2, 1],
          publicMessages: 6,
        });
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
