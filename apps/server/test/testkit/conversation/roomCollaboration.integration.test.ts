import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify pinned Pi executable before registering tests.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  RequestId,
  Revision,
  type RunAttemptId,
  type RunId,
  type ThreadId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { deriveBotSkillId, UpdateSelfHabitsToolName } from "@exodus/contracts/bot";
import { GrantBotProjectCommand } from "@exodus/contracts/access";
import {
  RoomAddMemberCommand,
  RoomRemoveMemberCommand,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomSetProjectCommand,
  RoomStopMemberRunCommand,
  SegmentSwitchProjectCommand,
  SegmentSwitchResult,
  type RecipientDelivery,
  type RoomMessage,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { CommandDispatcher } from "../../../src/protocol/command/CommandDispatcher.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { StartWorkerToolName } from "../../../src/transport/mcp/toolkits/communication/collaboration/tools.ts";
import { RoomCrudService } from "../../../src/conversation/room/crud/roomCrudService.ts";
import { listRoomTimelineMessages } from "../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import { readRoomDelivery } from "../../../src/conversation/room/delivery/roomDeliveryControl.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { lookupFormalSource, openSourceReader } from "../../../src/source/reader/SourceReader.ts";
import { readWorkItemInTx } from "../../../src/work/item/workStore.ts";
import { initializeMcp, mcpRequest } from "../access/executionHttpTestkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeSwitchResult = Schema.decodeUnknownEffect(SegmentSwitchResult);

const writeSkillFile = Effect.fn("RoomE2E.writeSkill")(function* (dir: string, name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const skillDir = path.join(dir, name);
  yield* fs.makeDirectory(skillDir, { recursive: true });
  yield* fs.writeFileString(
    path.join(skillDir, "SKILL.md"),
    `---\nname: ${name}\ndescription: Skill ${name}\n---\nSkill marker: ${name}\n`,
  );
  return path.join(skillDir, "SKILL.md");
});

const waitForExodusCondition = <A, E>(
  description: string,
  check: Effect.Effect<A | undefined, E, SqlClient.SqlClient | OrchestrationEventStore>,
) =>
  Effect.gen(function* () {
    const events = yield* OrchestrationEventStore;
    const { commits } = yield* events.subscribeExodusCommits;
    while (true) {
      const match = yield* check;
      if (match !== undefined) return match;
      yield* PubSub.take(commits);
    }
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: "25 seconds",
      orElse: () => Effect.die(new Error(`Timed out waiting for: ${description}`)),
    }),
  );

const waitForNativeRunStatus = Effect.fn("RoomE2E.waitForRunStatus")(function* (input: {
  readonly threadId: ThreadId;
  readonly runId?: RunId;
  readonly userMessageId?: string;
  readonly statuses: ReadonlyArray<string>;
}) {
  const projectionReads = yield* ProjectionStoreV2;
  const checkCurrent = projectionReads.getThreadProjection(input.threadId).pipe(
    Effect.map((proj) =>
      proj.runs.find(
        (r) =>
          (input.runId === undefined || r.id === input.runId) &&
          (input.userMessageId === undefined || r.userMessageId === input.userMessageId) &&
          input.statuses.includes(r.status),
      ),
    ),
    Effect.orElseSucceed(() => undefined),
  );
  const current = yield* checkCurrent;
  if (current !== undefined) return current;
  return yield* (yield* EventSinkV2)
    .stream({ bounded: true, threadId: input.threadId, afterSequence: 0, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "run.updated" &&
          (input.runId === undefined || event.payload.id === input.runId) &&
          (input.userMessageId === undefined ||
            event.payload.userMessageId === input.userMessageId) &&
          input.statuses.includes(event.payload.status),
      ),
      Stream.map(({ event }) => (event.type === "run.updated" ? event.payload : undefined)),
      Stream.runHead,
      Effect.flatMap((head) =>
        head._tag === "Some" && head.value !== undefined
          ? Effect.succeed(head.value)
          : Effect.die(new Error("Stream ended without expected run status")),
      ),
      Effect.timeoutOrElse({
        duration: "25 seconds",
        orElse: () => Effect.die(new Error("Timed out waiting for native run status")),
      }),
    );
});

const parseMcpStructured = (raw: string): Record<string, unknown> | undefined => {
  for (const line of raw.split("\n")) {
    const data = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
    if (!data.startsWith("{")) continue;
    const parsed = JSON.parse(data) as {
      readonly result?: { readonly structuredContent?: Record<string, unknown> };
    };
    if (parsed.result !== undefined) return parsed.result.structuredContent;
  }
  return undefined;
};

const setupBotsAndRoom = Effect.fn("RoomE2E.setupBotsAndRoom")(function* (input: {
  readonly model: { readonly instanceId: string; readonly model: string; readonly effort: "off" };
  readonly projectId: ProjectId | null;
}) {
  const bots = yield* BotService;
  const rooms = yield* RoomCrudService;
  const orchid = yield* bots.createBot({
    name: "Orchid",
    identityColor: "sage",
    defaultModel: input.model as never,
  });
  const cedar = yield* bots.createBot({
    name: "Cedar",
    identityColor: "blue",
    defaultModel: input.model as never,
  });
  const birch = yield* bots.createBot({
    name: "Birch",
    identityColor: "amber",
    defaultModel: input.model as never,
  });
  const willow = yield* bots.createBot({
    name: "Willow",
    identityColor: "teal",
    defaultModel: input.model as never,
  });
  const created = yield* rooms.createRoom({
    name: "Core Design Room",
    coordinatorBotId: orchid.bot.botId,
    memberBotIds: [cedar.bot.botId, birch.bot.botId, willow.bot.botId],
    projectId: input.projectId,
  });
  return {
    orchid: orchid.bot.botId,
    cedar: cedar.bot.botId,
    birch: birch.bot.botId,
    willow: willow.bot.botId,
    room: created.room,
  };
});

it.live(
  "routes Room messages with shared canonical SourceRef, isolates failure retry, and excludes zero-LLM metadata reads",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({
        replies: [
          { chunks: [{ text: "Orchid coordinator response." }] },
          { chunks: [{ text: "First recipient succeeded." }] },
          { status: 401, message: "Simulated provider failure on second recipient" },
          { chunks: [{ text: "Retried recipient succeeded." }] },
          { chunks: [{ text: "Willow read committed history." }] },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      const model = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;

      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch();
        const rooms = yield* RoomCrudService;
        const sql = yield* SqlClient.SqlClient;
        const { orchid, cedar, birch, willow, room } = yield* setupBotsAndRoom({
          model,
          projectId: null,
        });

        // Opening Room, listing members, and paging history trigger zero LLM calls.
        expect(yield* rooms.getRoom(room.roomId)).toBeDefined();
        expect(yield* rooms.listMembers(room.roomId)).toHaveLength(4);
        expect(yield* listRoomTimelineMessages({ roomId: room.roomId })).toEqual([]);
        expect(pi.endpoint.requests).toHaveLength(0);

        // Unmentioned message routes exclusively to coordinator.
        const coordSend = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-room-coord-default"),
          payload: { roomId: room.roomId, text: "Coordinate initial architecture" },
        } satisfies CommandEnvelope);
        expect(coordSend.outcome.kind).toBe("success");
        const coordValue = (
          coordSend.outcome as {
            readonly kind: "success";
            readonly value: {
              readonly message: RoomMessage;
              readonly deliveries: ReadonlyArray<RecipientDelivery>;
            };
          }
        ).value;
        expect(coordValue.deliveries.map((d) => d.recipientBotId)).toEqual([orchid]);

        const orchidReply = yield* waitForExodusCondition(
          "Orchid committed reply",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            return rows.find(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === orchid &&
                m.publicationStatus === "committed",
            );
          }),
        );
        expect(orchidReply.bodyText).toBe("Orchid coordinator response.");
        expect(pi.endpoint.requests).toHaveLength(1);
        expect(
          yield* sql`
            SELECT COUNT(*) AS count FROM exodus_execution_bindings
            WHERE conversation_id = ${room.conversationId}
              AND bot_id IN (${cedar}, ${birch}, ${willow})
          `,
        ).toEqual([{ count: 0 }]);

        // Multi-mention fanout uses one shared canonical room_message SourceRef across recipients.
        const fanoutSend = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-room-fanout"),
          payload: {
            roomId: room.roomId,
            text: "@Cedar @Birch inspect concurrency boundary",
            mentions: [
              { kind: "bot", botId: cedar },
              { kind: "bot", botId: birch },
            ],
          },
        } satisfies CommandEnvelope);
        expect(fanoutSend.outcome.kind).toBe("success");
        const fanoutValue = (
          fanoutSend.outcome as {
            readonly kind: "success";
            readonly value: {
              readonly message: RoomMessage;
              readonly deliveries: ReadonlyArray<RecipientDelivery>;
            };
          }
        ).value;
        expect(fanoutValue.deliveries).toHaveLength(2);
        const [delivA, delivB] = fanoutValue.deliveries;
        expect(delivA!.frozenInput.sources[0]?.sourceId).toBe(fanoutValue.message.sourceId);
        expect(delivB!.frozenInput.sources[0]?.sourceId).toBe(fanoutValue.message.sourceId);
        const sharedSource = yield* lookupFormalSource(fanoutValue.message.sourceId);
        expect(sharedSource?.owner).toEqual({ kind: "room", roomId: room.roomId });
        const reader = yield* openSourceReader({
          caller: {
            kind: "room_member",
            botId: birch,
            conversationId: room.conversationId,
            bindingId: delivB!.bindingId,
            generation: Revision.make(1),
            projectId: null,
            threadId: yield* sql<{ readonly threadId: ThreadId }>`
              SELECT thread_id AS threadId FROM exodus_execution_bindings WHERE binding_id = ${delivB!.bindingId}
            `.pipe(Effect.map((rows) => rows[0]!.threadId)),
          },
          readBodyPage: (_source, { offset, limit }) =>
            Effect.sync(() => {
              const slice = fanoutValue.message.bodyText.slice(offset, offset + limit);
              return {
                kind: "page" as const,
                text: slice,
                hasMore: offset + slice.length < fanoutValue.message.bodyText.length,
              };
            }),
        });
        expect(
          yield* reader.read({
            sourceRef: fanoutValue.message.sourceId,
            revision: fanoutValue.message.revision,
            cursor: null,
            limit: 256,
          }),
        ).toMatchObject({
          kind: "page",
          source: {
            sourceId: fanoutValue.message.sourceId,
            revision: fanoutValue.message.revision,
          },
          text: fanoutValue.message.bodyText,
        });

        // One recipient commits while the failing recipient marks its delivery rejected.
        const partialState = yield* waitForExodusCondition(
          "one committed reply and one rejected delivery",
          Effect.gen(function* () {
            const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
            const committedFanout = timeline.filter(
              (m) =>
                m.author.kind === "bot" &&
                (m.author.botId === cedar || m.author.botId === birch) &&
                m.publicationStatus === "committed",
            );
            const refreshedA = yield* readRoomDelivery({
              roomId: room.roomId,
              deliveryId: delivA!.deliveryId,
            });
            const refreshedB = yield* readRoomDelivery({
              roomId: room.roomId,
              deliveryId: delivB!.deliveryId,
            });
            const rejected = [refreshedA, refreshedB].find((d) => d?.status === "rejected");
            if (committedFanout.length === 1 && rejected !== undefined) {
              return { committedBot: committedFanout[0]!, rejected };
            }
            return undefined;
          }),
        );
        expect(pi.endpoint.requests).toHaveLength(3);

        // Retry only the failed recipient delivery; already succeeded Bot receives zero retries.
        const retry = {
          command: RoomRetryDeliveryCommand,
          requestId: RequestId.make("req-room-retry-failed"),
          payload: {
            roomId: room.roomId,
            deliveryId: partialState.rejected.deliveryId,
            expectedVersion: partialState.rejected.version,
          },
        } satisfies CommandEnvelope;
        const retryReceipt = yield* dispatch(retry);
        expect(retryReceipt.outcome.kind).toBe("success");

        yield* waitForExodusCondition(
          "retried recipient committed reply",
          Effect.gen(function* () {
            const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
            const botReplyCount = timeline.filter(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === partialState.rejected.recipientBotId &&
                m.publicationStatus === "committed",
            ).length;
            return botReplyCount === 1 ? true : undefined;
          }),
        );
        // Reconcile a lost retry acknowledgement after the delivery version has advanced.
        const replay = yield* dispatch(retry);
        expect(replay.receiptId).toBe(retryReceipt.receiptId);
        expect(replay.outcome).toEqual(retryReceipt.outcome);
        const retried = yield* readRoomDelivery({
          roomId: room.roomId,
          deliveryId: retry.payload.deliveryId,
        });
        expect(retried?.retryCount).toBe(1);
        expect(pi.endpoint.requests).toHaveLength(4);

        // Willow observes only committed official history prior to its triggering message.
        const willowSend = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-room-willow-history"),
          payload: {
            roomId: room.roomId,
            text: "@Willow summarize previous decisions",
            replyToMessageId: orchidReply.messageId,
            mentions: [{ kind: "bot", botId: willow }],
          },
        } satisfies CommandEnvelope);
        expect(willowSend.outcome.kind).toBe("success");
        yield* waitForExodusCondition(
          "Willow committed reply",
          Effect.gen(function* () {
            const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
            return timeline.find(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === willow &&
                m.publicationStatus === "committed",
            );
          }),
        );
        const willowReq = JSON.stringify(pi.endpoint.requests[4]?.body);
        expect(willowReq).toContain("Orchid coordinator response.");
        expect(willowReq).toContain("First recipient succeeded.");
        expect(willowReq).toContain("Retried recipient succeeded.");
        expect(willowReq).not.toContain("PRIVATE_LEAK");
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "isolates per-member interruption, member removal, Room worker mount recheck, and Skills filtering",
  () =>
    Effect.gen(function* () {
      const workerEntered = Promise.withResolvers<void>();
      const workerRelease = Promise.withResolvers<void>();
      const birchParentEntered = Promise.withResolvers<void>();
      const birchParentRelease = Promise.withResolvers<void>();
      const cedarRejoined = Promise.withResolvers<void>();
      const cedarRejoinRelease = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        discoverSkills: true,
        replies: [
          { chunks: [{ text: "Cedar projectless skills verified." }] },
          { chunks: [{ text: "Cedar mounted skills verified." }] },
          {
            chunks: [
              { text: "CEDAR_INTERRUPTED_SECRET_PARTIAL " },
              { text: "tail", delayMs: 60_000 },
            ],
          },
          { chunks: [{ text: "Birch excluded interrupted partial." }] },
          {
            chunks: [{ text: "Cedar finished on the new binding." }],
            beforeReply: () => {
              cedarRejoined.resolve();
              return cedarRejoinRelease.promise;
            },
          },
          { chunks: [{ text: "Stopped member partial" }, { text: " hold", delayMs: 60_000 }] },
          { chunks: [{ text: "Orchid answered while Birch stayed paused." }] },
          { chunks: [{ text: "Birch's held item resumed on a send to Birch." }] },
          {
            chunks: [{ text: "Birch parent launched worker." }],
            beforeReply: () => {
              birchParentEntered.resolve();
              return birchParentRelease.promise;
            },
          },
          {
            chunks: [{ text: "PROJA_RESTRICTED_WORKER_RESULT" }],
            beforeReply: () => {
              workerEntered.resolve();
              return workerRelease.promise;
            },
          },
        ],
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          workerRelease.resolve();
          birchParentRelease.resolve();
          cedarRejoinRelease.resolve();
        }),
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const globalSkillsDir = path.join(pi.agentDir, "skills");
      const globalEnabledPath = yield* writeSkillFile(globalSkillsDir, "room-global-enabled");
      const globalDisabledPath = yield* writeSkillFile(globalSkillsDir, "room-global-disabled");
      const projDir = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "room-e2e-proj-",
      });
      const projSkillPath = yield* writeSkillFile(
        path.join(projDir, ".pi", "skills"),
        "room-project-only",
      );
      yield* pi.instance.snapshot.refresh;
      const model = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;

      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const projects = yield* ProjectService;
        const bots = yield* BotService;
        const registry = yield* McpSessionRegistry;
        const projectionReads = yield* ProjectionStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const projId = ProjectId.make("room-mounted-project");
        yield* projects.create({
          projectId: projId,
          workspaceRoot: projDir,
          title: "Room Mounted Project",
          commandId: CommandId.make(`create:${projId}`),
        });
        const { orchid, cedar, birch, room } = yield* setupBotsAndRoom({
          model,
          projectId: null,
        });
        for (const botId of [orchid, cedar, birch]) {
          const grantReceipt = yield* dispatch({
            command: GrantBotProjectCommand,
            requestId: RequestId.make(`req-grant-${botId}`),
            expectedVersion: null,
            payload: {
              botId,
              projectId: projId,
              reason: "Room test grant",
            },
          } satisfies CommandEnvelope);
          expect(grantReceipt.outcome.kind).toBe("success");
        }
        expect(
          yield* sql`SELECT skill_id FROM exodus_bot_skill_configs WHERE bot_id = ${cedar}`,
        ).toEqual([]);

        // A fresh Bot uses Pi's global defaults in a projectless Room.
        yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-skills-projectless"),
          payload: {
            roomId: room.roomId,
            text: "@Cedar check skills projectless",
            mentions: [{ kind: "bot", botId: cedar }],
          },
        } satisfies CommandEnvelope);
        yield* waitForExodusCondition(
          "Cedar projectless reply",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            return rows.find(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === cedar &&
                m.publicationStatus === "committed",
            );
          }),
        );
        const launchedSkillPathsAt = (index: number) => {
          const command = pi.launches[index]?.command;
          if (command === undefined || !ChildProcess.isStandardCommand(command)) return [];
          return command.args.flatMap((arg, argIdx) =>
            arg === "--skill" ? [command.args[argIdx + 1]] : [],
          );
        };
        const resolvedGlobalEnabled = yield* fs.realPath(globalEnabledPath);
        const resolvedGlobalDisabled = yield* fs.realPath(globalDisabledPath);
        const resolvedProjectOnly = yield* fs.realPath(projSkillPath);
        expect(launchedSkillPathsAt(0).toSorted()).toEqual(
          [resolvedGlobalEnabled, resolvedGlobalDisabled].toSorted(),
        );
        expect(launchedSkillPathsAt(0)).not.toContain(resolvedProjectOnly);

        // Mounting project fires zero LLM calls and unlocks project skills on subsequent turn.
        const mountReceipt = yield* dispatch({
          command: RoomSetProjectCommand,
          requestId: RequestId.make("req-mount-project"),
          payload: { roomId: room.roomId, projectId: projId, expectedRevision: room.revision },
        } satisfies CommandEnvelope);
        expect(mountReceipt.outcome.kind).toBe("success");
        expect(pi.endpoint.requests).toHaveLength(1);

        yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-skills-mounted"),
          payload: {
            roomId: room.roomId,
            text: "@Cedar check mounted skills",
            mentions: [{ kind: "bot", botId: cedar }],
          },
        } satisfies CommandEnvelope);
        yield* waitForExodusCondition(
          "Cedar mounted skills reply",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            return rows.filter(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === cedar &&
                m.publicationStatus === "committed",
            ).length === 2
              ? true
              : undefined;
          }),
        );
        expect(launchedSkillPathsAt(1).toSorted()).toEqual(
          [resolvedGlobalEnabled, resolvedGlobalDisabled, resolvedProjectOnly].toSorted(),
        );
        const disabledSkillId = deriveBotSkillId({
          scope: "pi_global",
          projectId: null,
          path: globalDisabledPath,
        });
        yield* bots.setSkillEnabled({
          botId: cedar,
          skillId: disabledSkillId,
          enabled: false,
        });

        // Removing Cedar mid-reply stops live Pi run, preserves interrupted partial seq, and excludes partial from next prompt.
        const streaming = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-cedar-streaming"),
          payload: {
            roomId: room.roomId,
            text: "@Cedar stream long thought",
            mentions: [{ kind: "bot", botId: cedar }],
          },
        } satisfies CommandEnvelope);
        expect(streaming.outcome).toMatchObject({
          kind: "success",
          value: {
            deliveries: [
              {
                frozenInput: {
                  allowedSkillIds: expect.arrayContaining([
                    deriveBotSkillId({
                      scope: "pi_global",
                      projectId: null,
                      path: globalEnabledPath,
                    }),
                    deriveBotSkillId({ scope: "project", projectId: projId, path: projSkillPath }),
                  ]),
                },
              },
            ],
          },
        });
        if (streaming.outcome.kind !== "success") return yield* Effect.die("Room send failed");
        const streamingDelivery = (
          streaming.outcome.value as {
            deliveries: ReadonlyArray<RecipientDelivery>;
          }
        ).deliveries[0]!;
        expect(streamingDelivery.frozenInput.allowedSkillIds).not.toContain(disabledSkillId);
        const streamingReply = yield* waitForExodusCondition(
          "Cedar partial publishing message",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            return rows.find(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === cedar &&
                m.publicationStatus === "publishing" &&
                m.bodyText.includes("CEDAR_INTERRUPTED_SECRET_PARTIAL"),
            );
          }),
        );
        const completedBeforeRemoval = yield* sql<{ nativeRunId: string }>`
          SELECT delivery.native_run_id AS nativeRunId FROM exodus_recipient_deliveries AS delivery
          JOIN exodus_runs AS run ON run.run_id = delivery.native_run_id
          WHERE delivery.recipient_bot_id = ${cedar}
            AND delivery.status = 'native_accepted' AND run.status = 'completed'
        `;
        expect(completedBeforeRemoval).toHaveLength(2);
        const removal = {
          command: RoomRemoveMemberCommand,
          requestId: RequestId.make("req-remove-cedar-mid-reply"),
          payload: {
            roomId: room.roomId,
            botId: cedar,
            expectedRevision: Revision.make(2),
          },
        } satisfies CommandEnvelope;
        const commandDispatcher = yield* CommandDispatcher;
        const removeMember = commandDispatcher.dispatch(
          removal,
          operatorPrincipal === undefined ? undefined : { principal: operatorPrincipal },
        );
        const removeReceipt = yield* removeMember;
        expect(removeReceipt.outcome.kind).toBe("success");
        expect(
          yield* sql`
            SELECT command_id FROM exodus_command_receipts
            WHERE command_id LIKE 'room-member-remove:interrupt:%'
              AND instr(command_id, ${streamingReply.nativeSource!.runId!}) > 0
          `,
        ).toHaveLength(1);
        for (const { nativeRunId } of completedBeforeRemoval) {
          expect(
            yield* sql`SELECT status FROM exodus_recipient_deliveries WHERE native_run_id = ${nativeRunId}`,
          ).toEqual([{ status: "native_accepted" }]);
          expect(
            yield* sql`
            SELECT command_id FROM exodus_command_receipts
            WHERE command_id LIKE 'room-member-remove:%' AND instr(command_id, ${nativeRunId}) > 0
          `,
          ).toEqual([]);
        }

        const interruptedRow = yield* waitForExodusCondition(
          "Cedar reply marked interrupted",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            const msg = rows.find((m) => m.messageId === streamingReply.messageId);
            return msg?.publicationStatus === "interrupted" ? msg : undefined;
          }),
        );
        expect(interruptedRow.seq).toBe(streamingReply.seq);
        expect(interruptedRow.bodyText).toContain("CEDAR_INTERRUPTED_SECRET_PARTIAL");
        const stoppedCedarRun = yield* waitForNativeRunStatus({
          threadId: interruptedRow.nativeSource!.threadId,
          runId: interruptedRow.nativeSource!.runId!,
          statuses: ["interrupted", "cancelled"],
        });
        expect(["interrupted", "cancelled"]).toContain(stoppedCedarRun.status);

        // Next recipient turn completes, and explicit room.stopMemberRun stops only the target member.
        yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-birch-followup"),
          payload: {
            roomId: room.roomId,
            text: "@Birch confirm official history",
            mentions: [{ kind: "bot", botId: birch }],
          },
        } satisfies CommandEnvelope);
        yield* waitForExodusCondition(
          "Birch committed reply excluding interrupted",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            return rows.find(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === birch &&
                m.publicationStatus === "committed",
            );
          }),
        );
        expect(JSON.stringify(pi.endpoint.requests[3]?.body)).not.toContain(
          "CEDAR_INTERRUPTED_SECRET_PARTIAL",
        );

        yield* dispatch({
          command: RoomAddMemberCommand,
          requestId: RequestId.make("rejoin-cedar"),
          payload: { roomId: room.roomId, botId: cedar, expectedRevision: Revision.make(3) },
        });
        const rejoinedSend = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("send-to-rejoined-cedar"),
          payload: {
            roomId: room.roomId,
            text: "Continue from the new binding",
            mentions: [{ kind: "bot", botId: cedar }],
          },
        });
        expect(rejoinedSend.outcome.kind).toBe("success");
        yield* Effect.promise(() => cedarRejoined.promise).pipe(Effect.timeout("15 seconds"));
        const [newBinding] = yield* sql<{ bindingId: string; threadId: ThreadId }>`
          SELECT binding_id AS bindingId, thread_id AS threadId FROM exodus_execution_bindings
          WHERE bot_id = ${cedar} AND conversation_id = ${room.conversationId} AND status = 'valid'
        `;
        expect(newBinding?.bindingId).not.toBe(streamingDelivery.bindingId);
        const newRun = (yield* projectionReads.getThreadProjection(newBinding!.threadId)).runs[0]!;
        expect(newRun.status).toBe("running");
        expect(yield* removeMember).toEqual(removeReceipt);
        expect(
          yield* sql`SELECT status FROM exodus_execution_bindings WHERE binding_id = ${newBinding!.bindingId}`,
        ).toEqual([{ status: "valid" }]);
        expect(
          (yield* projectionReads.getThreadProjection(newBinding!.threadId)).runs[0]?.status,
        ).toBe("running");
        cedarRejoinRelease.resolve();
        yield* waitForNativeRunStatus({
          threadId: newBinding!.threadId,
          runId: newRun.id,
          statuses: ["completed"],
        });

        // Per-member explicit stop via room.stopMemberRun keeps other members unaffected.
        yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-stop-birch-only"),
          payload: {
            roomId: room.roomId,
            text: "@Birch start stoppable run",
            mentions: [{ kind: "bot", botId: birch }],
          },
        } satisfies CommandEnvelope);
        const stoppable = yield* waitForExodusCondition(
          "Birch publishing reply for stopMemberRun",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            return rows.find(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === birch &&
                m.publicationStatus === "publishing" &&
                m.bodyText.includes("Stopped member partial"),
            );
          }),
        );
        const stopTargetProj = yield* projectionReads.getThreadProjection(
          stoppable.nativeSource!.threadId,
        );
        const stopTargetRun = stopTargetProj.runs.find(
          (r) => r.id === stoppable.nativeSource!.runId!,
        )!;
        const held = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("birch-queued-before-stop"),
          payload: {
            roomId: room.roomId,
            text: "Hold this Birch message",
            mentions: [{ kind: "bot", botId: birch }],
          },
        });
        if (held.outcome.kind !== "success")
          return yield* Effect.die("Room queue admission failed");
        const heldDelivery = (held.outcome.value as { deliveries: readonly RecipientDelivery[] })
          .deliveries[0]!;
        const heldRunId = yield* waitForExodusCondition(
          "Birch's queued delivery has been accepted",
          readRoomDelivery(heldDelivery).pipe(
            Effect.map((delivery) => delivery?.nativeRunId ?? undefined),
          ),
        );
        const heldRun = (yield* projectionReads.getThreadProjection(
          stoppable.nativeSource!.threadId,
        )).runs.find((run) => run.id === heldRunId)!;
        expect(heldRun.status).toBe("queued");
        const stopReceipt = yield* dispatch({
          command: RoomStopMemberRunCommand,
          requestId: RequestId.make("req-room-stop-birch"),
          payload: {
            roomId: room.roomId,
            botId: birch,
            runId: stopTargetRun.id,
            ...(stopTargetRun.activeAttemptId === null
              ? {}
              : { expectedVersion: stopTargetRun.activeAttemptId as RunAttemptId }),
            reason: "User paused Birch",
          },
        } satisfies CommandEnvelope);
        expect(stopReceipt.outcome.kind).toBe("success");
        yield* waitForNativeRunStatus({
          threadId: stoppable.nativeSource!.threadId,
          runId: stopTargetRun.id,
          statuses: ["interrupted", "cancelled"],
        });
        const stoppedBirchRow = yield* waitForExodusCondition(
          "Birch reply interrupted on manual stop",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            const msg = rows.find((m) => m.messageId === stoppable.messageId);
            return msg?.publicationStatus === "interrupted" ? msg : undefined;
          }),
        );
        expect(stoppedBirchRow.publicationStatus).toBe("interrupted");
        const requestsAtPause = pi.endpoint.requests.length;
        const invalidSend = yield* Effect.flip(
          dispatch({
            command: RoomSendMessageCommand,
            requestId: RequestId.make("birch-invalid-send"),
            payload: { roomId: room.roomId, text: " ", mentions: [{ kind: "bot", botId: birch }] },
          }),
        );
        expect(invalidSend._tag).toBe("target_invalidated");
        expect(pi.endpoint.requests).toHaveLength(requestsAtPause);
        expect(
          (yield* projectionReads.getThreadProjection(stoppable.nativeSource!.threadId)).thread
            .queuePause?.hold,
        ).toBeTruthy();

        const mixedSend = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("room-send-while-birch-paused"),
          payload: {
            roomId: room.roomId,
            text: "Only Orchid should run",
            mentions: [
              { kind: "bot", botId: orchid },
              { kind: "bot", botId: birch },
            ],
          },
        });
        if (mixedSend.outcome.kind !== "success")
          return yield* Effect.die(new Error("Expected Room send to be admitted"));
        const mixedDeliveries = (
          mixedSend.outcome.value as { deliveries: readonly RecipientDelivery[] }
        ).deliveries;
        const pausedDelivery = mixedDeliveries.find(
          (delivery) => delivery.recipientBotId === birch,
        )!;
        yield* waitForExodusCondition(
          "Birch delivery rejected while its old queue remains held",
          readRoomDelivery(pausedDelivery).pipe(
            Effect.map((delivery) => (delivery?.status === "rejected" ? delivery : undefined)),
          ),
        );
        yield* waitForExodusCondition(
          "Orchid finished while Birch stayed paused",
          listRoomTimelineMessages({ roomId: room.roomId }).pipe(
            Effect.map((messages) =>
              messages.find(
                (message) =>
                  message.publicationStatus === "committed" &&
                  message.bodyText === "Orchid answered while Birch stayed paused.",
              ),
            ),
          ),
        );
        const pausedBirch = yield* projectionReads.getThreadProjection(
          stoppable.nativeSource!.threadId,
        );
        expect(pausedBirch.thread.queuePause?.hold).toBeTruthy();
        expect(pausedBirch.thread.queuePause?.version).toBeDefined();
        expect(pausedBirch.runs.find((run) => run.id === heldRun.id)?.status).toBe("queued");
        expect(pi.endpoint.requests).toHaveLength(requestsAtPause + 1);

        // Room-origin Worker started via MCP while Room has projId; unmount before completion keeps result out of Room.
        const workerOriginSend = yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-birch-launch-worker"),
          payload: {
            roomId: room.roomId,
            text: "@Birch start restricted analysis worker",
            mentions: [{ kind: "bot", botId: birch }],
            heldQueueDispositions: [
              {
                botId: birch,
                bindingId: pausedDelivery.bindingId,
                action: "resume_then_send",
                expectedPauseVersion: pausedBirch.thread.queuePause!.version,
              },
            ],
          },
        } satisfies CommandEnvelope);
        expect(workerOriginSend.outcome.kind).toBe("success");
        yield* Effect.promise(() => birchParentEntered.promise).pipe(Effect.timeout("15 seconds"));
        yield* waitForNativeRunStatus({
          threadId: stoppable.nativeSource!.threadId,
          runId: heldRun.id,
          statuses: ["completed"],
        });

        const roomAuth = yield* SourceAuthorization;
        const parent = yield* roomAuth.readLiveCallerByThread(stoppable.nativeSource!.threadId);
        if (!parent) return yield* Effect.die("Missing Room Worker parent");
        expect(parent).toMatchObject({
          kind: "room_member",
          botId: birch,
          projectId: projId,
          bindingId: pausedDelivery.bindingId,
        });
        const birchProj = yield* projectionReads.getThreadProjection(parent.threadId);
        const birchActiveRun = birchProj.runs.find((r) => r.status === "running")!;
        const { config } = yield* registry.issue({
          threadId: parent.threadId,
          providerInstanceId: pi.instanceId,
          execution: {
            bindingId: parent.bindingId,
            bindingGeneration: parent.generation,
            runId: birchActiveRun.id,
          },
        });
        const mcpSession = yield* initializeMcp(config);
        const workerRes = yield* mcpRequest(
          config,
          "tools/call",
          {
            name: StartWorkerToolName,
            arguments: {
              requestId: "req-room-origin-worker-1",
              projectId: projId,
              goal: "Analyze mounted repo safely",
              completionCondition: "Report findings",
              prompt: "Summarize repo confidentially",
            },
          },
          mcpSession,
        );
        const startedWorker = parseMcpStructured(yield* Effect.promise(() => workerRes.text())) as
          | { readonly workItem?: { readonly workItemId: WorkItemId } }
          | undefined;
        const workItemId = startedWorker?.workItem?.workItemId;
        expect(workItemId).toBeDefined();
        birchParentRelease.resolve();

        // Wait for Worker to hit localModelEndpoint, unmount project from Room, then release Worker completion.
        yield* Effect.promise(() => workerEntered.promise).pipe(Effect.timeout("15 seconds"));
        const requestsBeforeUnmount = pi.endpoint.requests.length;
        const unmountReceipt = yield* dispatch({
          command: RoomSetProjectCommand,
          requestId: RequestId.make("req-unmount-before-worker-finishes"),
          payload: { roomId: room.roomId, projectId: null, expectedRevision: Revision.make(4) },
        } satisfies CommandEnvelope);
        expect(unmountReceipt.outcome.kind).toBe("success");
        expect(pi.endpoint.requests).toHaveLength(requestsBeforeUnmount);

        workerRelease.resolve();
        const completedWork = yield* waitForExodusCondition(
          "Room-origin Worker completed",
          Effect.gen(function* () {
            const item = yield* readWorkItemInTx(workItemId!);
            return item?.status === "completed" ? item : undefined;
          }),
        );
        expect(completedWork.result).not.toBeNull();
        const completedSource = yield* lookupFormalSource(completedWork.result!.sourceId);
        expect(completedSource).toMatchObject({
          owner: { kind: "restricted_work", workItemId: workItemId! },
          author: { kind: "worker", responsibleBotId: birch },
        });
        if (!completedSource) return yield* Effect.die("Missing Room Worker result source");
        // Recheck the exact identity that launched the Worker, even if the binding has expired.
        expect((yield* roomAuth.authorizeSourceRead(parent, completedSource)).decision).toBe(
          "deny",
        );
        // WorkItem completion precedes the asynchronous decision to queue or dispose its wake.
        const wake = yield* (yield* EventSinkV2)
          .stream({ bounded: true, threadId: parent.threadId, afterSequence: 0 })
          .pipe(
            Stream.filter(
              ({ event }) =>
                (event.type === "run.updated" &&
                  event.payload.id === birchActiveRun.id &&
                  event.payload.delegatedCompletion?.disposition === "disposed") ||
                (event.type === "message.updated" &&
                  event.payload.delegatedCompletion?.parentRunId === birchActiveRun.id),
            ),
            Stream.runHead,
            Effect.timeout("15 seconds"),
            Effect.map(Option.getOrThrow),
          );
        expect(wake.event.type).toBe("run.updated");
        // Result never enters Room messages and emits zero Bot wakes.
        const finalTimeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
        expect(
          finalTimeline.some((m) => m.bodyText.includes("PROJA_RESTRICTED_WORKER_RESULT")),
        ).toBe(false);
        expect(pi.endpoint.requests).toHaveLength(requestsBeforeUnmount);
      }).pipe(Effect.scoped, Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "applies Room habit updates globally to Main and runs Main alongside Room concurrently with isolated stop",
  () =>
    Effect.gen(function* () {
      const roomHabitEntered = Promise.withResolvers<void>();
      const roomHabitRelease = Promise.withResolvers<void>();
      const mainHoldEntered = Promise.withResolvers<void>();
      const mainHoldRelease = Promise.withResolvers<void>();
      const roomHoldEntered = Promise.withResolvers<void>();
      const roomHoldRelease = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [{ text: "Habit recorded in Room." }],
            beforeReply: () => {
              roomHabitEntered.resolve();
              return roomHabitRelease.promise;
            },
          },
          { chunks: [{ text: "Main observed global habit." }] },
          {
            chunks: [{ text: "Main streaming long" }, { text: " tail", delayMs: 60_000 }],
            beforeReply: () => {
              mainHoldEntered.resolve();
              return mainHoldRelease.promise;
            },
          },
          {
            chunks: [{ text: "Room concurrent reply finished." }],
            beforeReply: () => {
              roomHoldEntered.resolve();
              return roomHoldRelease.promise;
            },
          },
        ],
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          roomHabitRelease.resolve();
          mainHoldRelease.resolve();
          roomHoldRelease.resolve();
        }),
      );
      yield* pi.instance.snapshot.refresh;
      const model = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;

      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch();
        const main = yield* MainService;
        const registry = yield* McpSessionRegistry;
        const projectionReads = yield* ProjectionStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const { orchid, room } = yield* setupBotsAndRoom({ model, projectId: null });

        // Room self-habit write via MCP applies globally to Main.
        yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-room-habit-turn"),
          payload: { roomId: room.roomId, text: "Remember concise Room summary habit" },
        } satisfies CommandEnvelope);
        yield* Effect.promise(() => roomHabitEntered.promise).pipe(Effect.timeout("15 seconds"));

        const [orchidRoomBinding] = yield* sql<{
          readonly bindingId: string;
          readonly threadId: ThreadId;
        }>`
          SELECT binding_id AS bindingId, thread_id AS threadId
          FROM exodus_execution_bindings
          WHERE conversation_id = ${room.conversationId} AND bot_id = ${orchid} AND status = 'valid'
          LIMIT 1
        `;
        const roomRun = (yield* projectionReads.getThreadProjection(orchidRoomBinding!.threadId))
          .runs[0]!;
        const { config: roomMcp } = yield* registry.issue({
          threadId: orchidRoomBinding!.threadId,
          providerInstanceId: pi.instanceId,
          execution: {
            bindingId: orchidRoomBinding!.bindingId as never,
            bindingGeneration: Revision.make(1),
            runId: roomRun.id,
          },
        });
        const mcpSession = yield* initializeMcp(roomMcp);
        const habitRes = yield* mcpRequest(
          roomMcp,
          "tools/call",
          {
            name: UpdateSelfHabitsToolName,
            arguments: { expectedRevision: null, change: "HABIT_SHARED_FROM_ROOM_TO_MAIN" },
          },
          mcpSession,
        );
        expect(parseMcpStructured(yield* Effect.promise(() => habitRes.text()))).toMatchObject({
          kind: "committed",
        });
        roomHabitRelease.resolve();

        yield* waitForExodusCondition(
          "Orchid Room reply committed",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            return rows.find(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === orchid &&
                m.publicationStatus === "committed",
            );
          }),
        );

        const { result: mainSend1 } = yield* main.send({
          botId: orchid,
          text: "Check my habits in Main",
        });
        yield* waitForNativeRunStatus({
          threadId: mainSend1.threadId,
          userMessageId: mainSend1.messageId,
          statuses: ["completed"],
        });
        expect(JSON.stringify(pi.endpoint.requests[1]?.body)).toContain(
          "HABIT_SHARED_FROM_ROOM_TO_MAIN",
        );

        // Concurrent Main and Room turns for the same botId, plus isolated Stop on Main only.
        const { result: mainSend2 } = yield* main.send({
          botId: orchid,
          text: "Hold Main stream concurrently",
        });
        yield* Effect.promise(() => mainHoldEntered.promise).pipe(Effect.timeout("15 seconds"));

        yield* dispatch({
          command: RoomSendMessageCommand,
          requestId: RequestId.make("req-concurrent-room-turn"),
          payload: { roomId: room.roomId, text: "Concurrent Room execution test" },
        } satisfies CommandEnvelope);
        yield* Effect.promise(() => roomHoldEntered.promise).pipe(Effect.timeout("15 seconds"));

        // Both threads run simultaneously in localModelEndpoint; Main != Room threadId.
        expect(mainSend2.threadId).not.toBe(orchidRoomBinding!.threadId);
        const mainProj = yield* projectionReads.getThreadProjection(mainSend2.threadId);
        const mainActiveRun = mainProj.runs.find((r) => r.userMessageId === mainSend2.messageId)!;
        expect(mainActiveRun.status).toBe("running");

        // Stopping Main affects only Main; Room turn commits cleanly once released.
        const stopMain = yield* main.stopRun({
          botId: orchid,
          runId: mainActiveRun.id,
          expectedVersion: mainActiveRun.activeAttemptId as RunAttemptId,
        });
        expect(stopMain.result.threadId).toBe(mainSend2.threadId);
        mainHoldRelease.resolve();
        roomHoldRelease.resolve();

        yield* waitForExodusCondition(
          "Room concurrent turn committed after Main stop",
          Effect.gen(function* () {
            const rows = yield* listRoomTimelineMessages({ roomId: room.roomId });
            const committedByOrchid = rows.filter(
              (m) =>
                m.author.kind === "bot" &&
                m.author.botId === orchid &&
                m.publicationStatus === "committed",
            );
            return committedByOrchid.some((m) => m.bodyText === "Room concurrent reply finished.")
              ? true
              : undefined;
          }),
        );
        const stoppedMainRun = yield* waitForNativeRunStatus({
          threadId: mainSend2.threadId,
          runId: mainActiveRun.id,
          statuses: ["interrupted", "cancelled"],
        });
        expect(["interrupted", "cancelled"]).toContain(stoppedMainRun.status);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "unblocks two independently supervised Room recipients and drains their queued @mentions",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({
        replies: [
          ...["a", "b"].map((marker) => ({
            chunks: [
              { text: "Will check this with you." },
              {
                toolCalls: [
                  {
                    id: "supervised-" + marker,
                    name: "write",
                    arguments: { path: "room-fixture-" + marker + ".txt", content: "synthetic" },
                  },
                ],
              },
            ],
          })),
          ...Array.from({ length: 4 }, (_, n) => ({ chunks: [{ text: "Settled " + (n + 1) }] })),
        ],
      });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const orchestrator = yield* InternalCommandWrites;
        const projectionReads = yield* ProjectionStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const { room, orchid, cedar, birch } = yield* setupBotsAndRoom({
          model: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
          projectId: null,
        });
        const projects = yield* ProjectService;
        const fs = yield* FileSystem.FileSystem;
        const projectDir = yield* fs.makeTempDirectoryScoped({
          directory: "/tmp",
          prefix: "room-integration-project-",
        });
        const projectId = ProjectId.make("room-approvals-scope");
        yield* projects.create({
          projectId,
          workspaceRoot: projectDir,
          title: "Approval fixture",
          commandId: CommandId.make("fixture-create-project"),
        });
        for (const botId of [orchid, cedar, birch]) {
          const grant = yield* dispatch({
            command: GrantBotProjectCommand,
            expectedVersion: null,
            requestId: RequestId.make("grant-" + botId),
            // Both named recipients must reach native supervision; the coordinator only reads.
            payload: {
              botId,
              projectId,
              access: botId === orchid ? "read" : "work",
              reason: "Test-only scope",
            },
          });
          expect(grant.outcome.kind).toBe("success");
        }
        const mounted = yield* dispatch({
          command: RoomSetProjectCommand,
          requestId: RequestId.make("approvals-mount"),
          payload: { roomId: room.roomId, projectId, expectedRevision: room.revision },
        });
        expect(mounted.outcome.kind).toBe("success");
        const send = (key: string) =>
          dispatch({
            command: RoomSendMessageCommand,
            requestId: RequestId.make(key),
            payload: {
              roomId: room.roomId,
              text: key,
              mentions: [
                { kind: "bot", botId: cedar },
                { kind: "bot", botId: birch },
              ],
            },
          }).pipe(
            Effect.map((r) => {
              if (r.outcome.kind !== "success") throw new Error("Room send was not admitted.");
              return (r.outcome.value as { deliveries: readonly RecipientDelivery[] }).deliveries;
            }),
          );
        const first = yield* send("both-before-approval");
        expect(first).toHaveLength(2);
        const deliveryThreadId = (d: RecipientDelivery) =>
          sql<{
            threadId: ThreadId;
          }>`SELECT thread_id AS threadId FROM exodus_execution_bindings WHERE binding_id = ${d.bindingId}`.pipe(
            Effect.map((rows) => rows[0]!.threadId),
          );
        const pending = yield* Effect.forEach(
          first,
          Effect.fn(function* (d) {
            const threadId = yield* deliveryThreadId(d);
            const event = yield* (yield* EventSinkV2)
              .stream({
                bounded: true,
                threadId,
                afterSequence: 0,
                eventType: "runtime-request.updated",
              })
              .pipe(
                Stream.filter(
                  (s) =>
                    s.event.type === "runtime-request.updated" &&
                    s.event.payload.status === "pending",
                ),
                Stream.runHead,
                Effect.timeout("20 seconds"),
                Effect.map(Option.getOrThrow),
              );
            if (event.event.type !== "runtime-request.updated")
              return yield* Effect.die("missing approval");
            return { threadId, id: event.event.payload.id };
          }),
          { concurrency: "unbounded" },
        );
        expect(new Set(pending.map((x) => x.id)).size).toBe(2);
        expect(pi.endpoint.requests).toHaveLength(2);
        const followups = yield* send("both-after-approval");
        const targets = yield* Effect.forEach(
          followups,
          Effect.fn(function* (d) {
            const id = yield* waitForExodusCondition(
              "queued native room run",
              readRoomDelivery(d).pipe(Effect.map((r) => r?.nativeRunId ?? undefined)),
            );
            const threadId = yield* deliveryThreadId(d);
            expect(
              (yield* projectionReads.getThreadProjection(threadId)).runs.find((r) => r.id === id)
                ?.status,
            ).toBe("queued");
            return { threadId, id };
          }),
        );
        // Test-only provider and dedicated scoped scratch; exercise the real decision path, once each.
        for (const [i, req] of pending.entries()) {
          yield* orchestrator({
            type: "runtime-request.respond",
            commandId: CommandId.make("act-" + i),
            threadId: req.threadId,
            requestId: req.id,
            decision: "decline",
          });
          const queued = targets.find((t) => t.threadId === req.threadId)!;
          yield* waitForNativeRunStatus({
            threadId: queued.threadId,
            runId: queued.id,
            statuses: ["completed"],
          });
          if (i === 0) {
            const other = targets.find((t) => t.threadId !== req.threadId)!;
            expect(
              (yield* projectionReads.getThreadProjection(other.threadId)).runs.find(
                (r) => r.id === other.id,
              )?.status,
            ).toBe("queued");
          }
        }
        const rows = yield* waitForExodusCondition(
          "all four Room replies published",
          listRoomTimelineMessages({ roomId: room.roomId }).pipe(
            Effect.map((rows) => {
              const done = rows.filter(
                (r) =>
                  r.author.kind === "bot" &&
                  r.publicationStatus === "committed" &&
                  r.bodyText.startsWith("Settled "),
              );
              return done.length >= 4 ? done : undefined;
            }),
          ),
        );
        expect(
          rows.filter((r) => r.author.kind === "bot" && r.author.botId === cedar),
        ).toHaveLength(2);
        expect(
          rows.filter((r) => r.author.kind === "bot" && r.author.botId === birch),
        ).toHaveLength(2);
        for (const target of targets)
          expect(
            rows.find(
              (r) =>
                r.nativeSource?.runId === target.id && r.nativeSource.threadId === target.threadId,
            ),
          ).toBeDefined();
        expect(new Set(rows.map((r) => r.nativeSource?.runId)).size).toBe(4);
        expect(pi.endpoint.requests).toHaveLength(6);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices), Effect.timeout("85 seconds")),
);

it.live(
  "isolates one Bot's queues across two project segments and Room when stopping the old segment",
  () =>
    Effect.gen(function* () {
      const holds = ["A", "B", "Room"].map((name) => ({
        name,
        entered: Promise.withResolvers<void>(),
        release: Promise.withResolvers<void>(),
      }));
      const [aHold, bHold, roomHold] = holds;
      const pi = yield* makePiTestHarness({
        replies: [
          ...holds.map((hold) => ({
            chunks: [{ text: `${hold.name} original result` }],
            beforeReply: () => {
              hold.entered.resolve();
              return hold.release.promise;
            },
          })),
          { chunks: [{ text: "B queued result" }] },
          { chunks: [{ text: "Room queued result" }] },
        ],
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => holds.forEach((hold) => hold.release.resolve())),
      );
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const main = yield* MainService;
        const projects = yield* ProjectService;
        const fs = yield* FileSystem.FileSystem;
        const sql = yield* SqlClient.SqlClient;
        const projections = yield* ProjectionStoreV2;
        const { orchid, room } = yield* setupBotsAndRoom({
          model: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
          projectId: null,
        });
        const projectA = ProjectId.make("parallel-project-a");
        const projectB = ProjectId.make("parallel-project-b");
        for (const projectId of [projectA, projectB]) {
          yield* projects.create({
            projectId,
            workspaceRoot: yield* fs.makeTempDirectoryScoped({ prefix: "parallel-segment-" }),
            title: projectId,
            commandId: CommandId.make(`create-${projectId}`),
          });
          const grant = yield* dispatch({
            command: GrantBotProjectCommand,
            requestId: RequestId.make(`grant-${projectId}`),
            expectedVersion: null,
            payload: { botId: orchid, projectId, reason: "Concurrent segment regression" },
          });
          expect(grant.outcome.kind).toBe("success");
        }
        const switchA = yield* dispatch({
          command: SegmentSwitchProjectCommand,
          requestId: RequestId.make("parallel-enter-a"),
          expectedVersion: null,
          payload: { botId: orchid, projectId: projectA },
        });
        assert(switchA.outcome.kind === "success");
        const a = yield* decodeSwitchResult(switchA.outcome.value);
        assert(a.kind === "switched");
        const firstA = (yield* main.send({ botId: orchid, text: "A original question" })).result;
        expect(firstA.threadId).toBe(a.binding.threadId);
        yield* Effect.promise(() => aHold!.entered.promise).pipe(Effect.timeout("15 seconds"));
        const queuedA = (yield* main.send({ botId: orchid, text: "A queued question" })).result;
        const switchB = yield* dispatch({
          command: SegmentSwitchProjectCommand,
          requestId: RequestId.make("parallel-enter-b"),
          expectedVersion: a.binding.version,
          payload: { botId: orchid, projectId: projectB },
        });
        assert(switchB.outcome.kind === "success");
        const b = yield* decodeSwitchResult(switchB.outcome.value);
        assert(b.kind === "switched");
        const firstB = (yield* main.send({ botId: orchid, text: "B original question" })).result;
        expect(firstB.threadId).toBe(b.binding.threadId);
        yield* Effect.promise(() => bHold!.entered.promise).pipe(Effect.timeout("15 seconds"));
        const queuedB = (yield* main.send({ botId: orchid, text: "B queued question" })).result;
        const sendRoom = (key: string) =>
          dispatch({
            command: RoomSendMessageCommand,
            requestId: RequestId.make(key),
            payload: { roomId: room.roomId, text: key },
          }).pipe(
            Effect.map((receipt) => {
              assert(receipt.outcome.kind === "success");
              const { deliveries } = receipt.outcome.value as {
                deliveries: readonly RecipientDelivery[];
              };
              expect(deliveries).toHaveLength(1);
              expect(deliveries[0]!.recipientBotId).toBe(orchid);
              return deliveries[0]!;
            }),
          );
        const firstRoom = yield* sendRoom("Room original question");
        yield* Effect.promise(() => roomHold!.entered.promise).pipe(Effect.timeout("15 seconds"));
        const queuedRoom = yield* sendRoom("Room queued question");
        expect(queuedRoom.bindingId).toBe(firstRoom.bindingId);
        const [roomBinding] = yield* sql<{ threadId: ThreadId }>`
          SELECT thread_id AS threadId FROM exodus_execution_bindings
          WHERE binding_id = ${firstRoom.bindingId} AND bot_id = ${orchid}
        `;
        assert(roomBinding !== undefined);
        const roomQueuedRunId = yield* waitForExodusCondition(
          "Room follow-up accepted while all three bindings run",
          readRoomDelivery(queuedRoom).pipe(Effect.map((d) => d?.nativeRunId ?? undefined)),
        );
        const roomFirstRunId = (yield* readRoomDelivery(firstRoom))?.nativeRunId;
        assert(roomFirstRunId != null);
        const targets = [
          { first: firstA, queued: queuedA },
          { first: firstB, queued: queuedB },
        ];
        expect(new Set([a.binding.threadId, b.binding.threadId, roomBinding.threadId]).size).toBe(
          3,
        );
        expect(new Set([a.binding.bindingId, b.binding.bindingId, firstRoom.bindingId]).size).toBe(
          3,
        );
        for (const { first, queued } of targets) {
          expect(queued.threadId).toBe(first.threadId);
          yield* waitForNativeRunStatus({
            threadId: queued.threadId,
            userMessageId: queued.messageId,
            statuses: ["queued"],
          });
          const state = yield* projections.getThreadProjection(first.threadId);
          expect(state.runs).toHaveLength(2);
          expect(state.runs.find((r) => r.userMessageId === first.messageId)?.status).toBe(
            "running",
          );
        }
        const roomState = yield* projections.getThreadProjection(roomBinding.threadId);
        expect(roomState.runs).toHaveLength(2);
        expect(roomState.runs.find((r) => r.id === roomFirstRunId)?.status).toBe("running");
        expect(roomState.runs.find((r) => r.id === roomQueuedRunId)?.status).toBe("queued");
        expect(pi.endpoint.requests).toHaveLength(3);

        // Current Main is B: Stop must resolve A's original binding from the Run.
        const activeA = (yield* projections.getThreadProjection(a.binding.threadId)).runs.find(
          (r) => r.userMessageId === firstA.messageId,
        );
        assert(activeA?.activeAttemptId != null);
        const stopped = yield* main.stopRun({
          botId: orchid,
          runId: activeA.id,
          expectedVersion: activeA.activeAttemptId,
        });
        expect(stopped.result.threadId).toBe(a.binding.threadId);
        yield* waitForNativeRunStatus({
          threadId: a.binding.threadId,
          runId: activeA.id,
          statuses: ["interrupted", "cancelled"],
        });
        aHold!.release.resolve();
        const pausedA = yield* projections.getThreadProjection(a.binding.threadId);
        expect(pausedA.thread.queuePause?.hold).toBeTruthy();
        expect(pausedA.runs.find((r) => r.userMessageId === queuedA.messageId)?.status).toBe(
          "queued",
        );
        const unaffectedB = yield* projections.getThreadProjection(b.binding.threadId);
        const unaffectedRoom = yield* projections.getThreadProjection(roomBinding.threadId);
        expect(unaffectedB.thread.queuePause?.hold).toBeFalsy();
        expect(unaffectedRoom.thread.queuePause?.hold).toBeFalsy();
        expect(unaffectedB.runs.find((r) => r.userMessageId === firstB.messageId)?.status).toBe(
          "running",
        );
        expect(unaffectedB.runs.find((r) => r.userMessageId === queuedB.messageId)?.status).toBe(
          "queued",
        );
        expect(unaffectedRoom.runs.find((r) => r.id === roomFirstRunId)?.status).toBe("running");
        expect(unaffectedRoom.runs.find((r) => r.id === roomQueuedRunId)?.status).toBe("queued");

        // Drain B first so the programmable replies retain a deterministic owner.
        bHold!.release.resolve();
        for (const send of [firstB, queuedB]) {
          yield* waitForNativeRunStatus({
            threadId: send.threadId,
            userMessageId: send.messageId,
            statuses: ["completed"],
          });
        }
        const heldRoom = yield* projections.getThreadProjection(roomBinding.threadId);
        expect(heldRoom.runs.find((r) => r.id === roomFirstRunId)?.status).toBe("running");
        expect(heldRoom.runs.find((r) => r.id === roomQueuedRunId)?.status).toBe("queued");
        roomHold!.release.resolve();
        for (const runId of [roomFirstRunId, roomQueuedRunId]) {
          yield* waitForNativeRunStatus({
            threadId: roomBinding.threadId,
            runId,
            statuses: ["completed"],
          });
        }
        const published = yield* waitForExodusCondition(
          "both Room results committed to their original native sources",
          listRoomTimelineMessages({ roomId: room.roomId }).pipe(
            Effect.map((rows) => {
              const replies = rows.filter(
                (r) => r.author.kind === "bot" && r.publicationStatus === "committed",
              );
              return replies.length === 2 ? replies : undefined;
            }),
          ),
        );
        expect(published.map((r) => ({ text: r.bodyText, nativeSource: r.nativeSource }))).toEqual([
          {
            text: "Room original result",
            nativeSource: expect.objectContaining({
              threadId: roomBinding.threadId,
              runId: roomFirstRunId,
            }),
          },
          {
            text: "Room queued result",
            nativeSource: expect.objectContaining({
              threadId: roomBinding.threadId,
              runId: roomQueuedRunId,
            }),
          },
        ]);
        for (const reply of published) {
          expect(reply.author).toMatchObject({ kind: "bot", botId: orchid });
        }
        const finalA = yield* projections.getThreadProjection(a.binding.threadId);
        const finalB = yield* projections.getThreadProjection(b.binding.threadId);
        expect(finalA.runs).toHaveLength(2);
        expect(finalA.runs.find((r) => r.userMessageId === queuedA.messageId)?.status).toBe(
          "queued",
        );
        expect(finalA.messages.filter((m) => m.role === "assistant" && m.text !== "")).toEqual([]);
        expect(finalB.runs).toHaveLength(2);
        expect(
          finalB.messages
            .filter((m) => m.role === "assistant")
            .map((m) => ({ text: m.text, runId: m.runId, threadId: m.threadId })),
        ).toEqual(
          [firstB, queuedB].map((send, index) => ({
            text: index === 0 ? "B original result" : "B queued result",
            runId: finalB.runs.find((r) => r.userMessageId === send.messageId)!.id,
            threadId: b.binding.threadId,
          })),
        );
        expect((yield* main.getState(orchid))?.binding?.bindingId).toBe(b.binding.bindingId);
        for (const delivery of [firstRoom, queuedRoom]) {
          expect(yield* readRoomDelivery(delivery)).toMatchObject({
            bindingId: firstRoom.bindingId,
            nativeThreadId: roomBinding.threadId,
          });
        }
        expect(pi.endpoint.requests).toHaveLength(5);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices), Effect.timeout("85 seconds")),
);
