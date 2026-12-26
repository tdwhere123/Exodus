import { expect, it } from "@effect/vitest";
import { EMPTY_USAGE_PERIOD_BUDGETS } from "@exodus/contracts/execution";
import {
  RoomSendMessageCommand,
  RoomDecideInvitationCommand,
  RoomSetInvitationGrantCommand,
} from "@exodus/contracts/conversation";
import {
  RequestId,
  PositiveInt,
  RunId,
  type BindingId,
  type CommandId,
  type DeliveryId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { BotService } from "../../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../../src/composition/runtime/CommandDispatch.ts";
import { isRoomInvitationDeliveryLiveInTx } from "../../../../src/access/disclosure/roomInvitationAuthority.ts";
import { invokeRoomMemberInvitation } from "../../../../src/conversation/room/admission/roomInvitation.ts";
import { readRoomInvitationRoster } from "../../../../src/conversation/room/admission/roomInvitationTurn.ts";
import { RoomCrudService } from "../../../../src/conversation/room/crud/roomCrudService.ts";
import { CommandAdmission } from "../../../../src/execution/binding/CommandAdmission.ts";
import { ServerSettingsService } from "../../../../src/host/settings/serverSettings.ts";
import { makeProjectionSubscription } from "../../../../src/transport/ws/streams/ProjectionStream.ts";
import {
  DEFAULT_MODEL_A,
  DEFAULT_PI_INSTANCE,
  JOURNEY_TIME,
  JourneyHarness,
  PROJECT_ALPHA,
  dispatchAsHuman,
  grantBotProjectInTx,
  makeJourneyLayer,
  seedProject,
} from "../../../integration/journeyTestkit.ts";

const question = "Which failure mode should we test first?";
const seedInvitation = Effect.fn("RoomInvitationTest.seed")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const bots = yield* BotService;
  const rooms = yield* RoomCrudService;
  const { paths } = yield* JourneyHarness;
  yield* seedProject({
    projectId: PROJECT_ALPHA,
    title: "Invitation fixture",
    workspaceRoot: paths.projectRootA,
  });
  const members = yield* Effect.forEach(["Alder", "Birch", "Cedar"], (name) =>
    bots.createBot({ name, identityColor: "sage", defaultModel: DEFAULT_MODEL_A }),
  );
  const [issuer, target, other] = members.map(({ bot }) => bot);
  for (const { bot } of members) {
    yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });
  }
  const { room } = yield* rooms.createRoom({
    name: "Invitation Room",
    coordinatorBotId: issuer!.botId,
    memberBotIds: [target!.botId, other!.botId],
    projectId: PROJECT_ALPHA,
  });
  const sent = yield* dispatchAsHuman({
    command: RoomSendMessageCommand,
    requestId: RequestId.make("invitation-human-turn"),
    payload: { roomId: room.roomId, text: "Please coordinate this question." },
  });
  expect(sent.outcome.kind).toBe("success");
  const [delivery] = yield* sql<{
    deliveryId: DeliveryId;
    bindingId: BindingId;
    threadId: ThreadId;
    commandId: CommandId;
    generation: number;
  }>`
    SELECT d.delivery_id AS deliveryId, d.binding_id AS bindingId,
      b.thread_id AS threadId, d.command_id AS commandId, b.generation
    FROM exodus_recipient_deliveries AS d
    JOIN exodus_execution_bindings AS b ON b.binding_id = d.binding_id
    WHERE d.room_id = ${room.roomId}
  `;
  if (delivery === undefined) return yield* Effect.die("Missing human delivery");
  const runId = RunId.make("invitation-issuer-run");
  // The journey harness uses real admission/SQLite; only native Pi acceptance is supplied here.
  yield* sql`
    INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
      ${delivery.threadId}, json_object(
        'id', ${delivery.threadId}, 'projectId', ${PROJECT_ALPHA}, 'title', 'Fixture',
        'runtimeMode', 'approval-required', 'interactionMode', 'default',
        'createdAt', ${JOURNEY_TIME}, 'updatedAt', ${JOURNEY_TIME},
        'providerInstanceId', ${DEFAULT_PI_INSTANCE}
      )
    )
  `;
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
    ) VALUES (
      ${runId}, ${delivery.threadId}, 1, 'pi', 'running', ${JOURNEY_TIME},
      json_object('userMessageId', ${delivery.commandId}), ${DEFAULT_PI_INSTANCE}
    )
  `;
  yield* sql`
    INSERT INTO exodus_messages (
      message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${delivery.commandId}, ${delivery.threadId}, ${runId}, 'user', 0,
      ${JOURNEY_TIME}, ${JOURNEY_TIME}, json_object('createdBy', 'user')
    )
  `;
  yield* sql`
    UPDATE exodus_execution_snapshots SET run_id = ${runId}
    WHERE snapshot_id = (
      SELECT json_extract(frozen_input_json, '$.executionSnapshotId')
      FROM exodus_recipient_deliveries WHERE delivery_id = ${delivery.deliveryId}
    )
  `;
  yield* sql`
    UPDATE exodus_recipient_deliveries SET status = 'dispatching'
    WHERE delivery_id = ${delivery.deliveryId}
  `;
  const credential = {
    threadId: delivery.threadId,
    providerInstanceId: DEFAULT_PI_INSTANCE,
    execution: { runId, bindingId: delivery.bindingId, bindingGeneration: delivery.generation },
  };
  if (sent.outcome.kind !== "success") return yield* Effect.die("Missing human message");
  const messageId = sent.outcome.value.message.messageId;
  const decide = (decision: "invite" | "skip", requestId: string = decision) =>
    ({
      command: RoomDecideInvitationCommand,
      requestId: RequestId.make(requestId),
      payload: { roomId: room.roomId, messageId, recipientBotId: target!.botId, decision },
    }) as const;
  const grant = Effect.fn("RoomInvitationTest.grant")(function* (
    allowance: number | null,
    botId = target!.botId,
  ) {
    const current = yield* rooms.getRoom(room.roomId);
    const result = yield* dispatchAsHuman({
      command: RoomSetInvitationGrantCommand,
      requestId: RequestId.make("grant-" + current!.revision),
      payload: {
        roomId: room.roomId,
        botId,
        expectedRevision: current!.revision,
        allowance: allowance === null ? null : PositiveInt.make(allowance),
      },
    });
    expect(result.outcome.kind).toBe("success");
  });
  return {
    sql,
    rooms,
    room,
    issuer: issuer!,
    target: target!,
    other: other!,
    credential,
    decide,
    grant,
    messageId,
  };
});

const readArtifacts = Effect.fn("RoomInvitationTest.artifacts")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql`
    SELECT
      (SELECT COUNT(*) FROM exodus_room_messages) AS messages,
      (SELECT COUNT(*) FROM exodus_recipient_deliveries) AS deliveries,
      (SELECT COUNT(*) FROM exodus_execution_snapshots) AS snapshots,
      (SELECT COUNT(*) FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch') AS effects,
      (SELECT COUNT(*) FROM exodus_runs) AS runs
  `;
});

it.effect(
  "keeps roster inspection read-only and excludes members who received the human message",
  () =>
    Effect.gen(function* () {
      const { credential, issuer, target, other } = yield* seedInvitation();
      const before = yield* readArtifacts();
      for (let read = 0; read < 2; read++) {
        const roster = yield* readRoomInvitationRoster(credential);
        expect(roster.members).toHaveLength(2);
        expect(roster).toEqual({
          state: "eligible",
          members: expect.arrayContaining(
            [target, other].map(({ botId, name }) => ({ botId, name })),
          ),
        });
      }
      expect(
        yield* Effect.result(invokeRoomMemberInvitation(credential, issuer.botId, question)),
      ).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "permission_denied" },
      });
      expect(yield* readArtifacts()).toEqual(before);
      expect(yield* invokeRoomMemberInvitation(credential, target.botId, question)).toMatchObject({
        state: "suggested",
      });
      expect(yield* readArtifacts()).toEqual(before);
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect.each(["same recipient", "different recipients"] as const)(
  "commits one invitation for concurrent requests to %s and replays without new preparation",
  (mode) =>
    Effect.gen(function* () {
      const { sql, credential, target, other, grant } = yield* seedInvitation();
      yield* grant(1);
      yield* grant(1, other.botId);
      const recipients = [target.botId, mode === "same recipient" ? target.botId : other.botId];
      const results = yield* Effect.forEach(
        recipients,
        (botId) => Effect.result(invokeRoomMemberInvitation(credential, botId, question)),
        { concurrency: 2 },
      );
      const successes = results.filter((result) => result._tag === "Success");
      expect(successes).toHaveLength(mode === "same recipient" ? 2 : 1);
      if (mode === "same recipient") expect(results[0]).toEqual(results[1]);
      else {
        expect(results.find((result) => result._tag === "Failure")).toMatchObject({
          failure: { _tag: "request_conflict" },
        });
      }
      const winner = successes[0]!;
      const winnerIndex = results.findIndex((result) => result._tag === "Success");
      const winnerBotId = recipients[winnerIndex]!;
      const before = yield* readArtifacts();
      expect(before).toEqual([{ messages: 2, deliveries: 2, snapshots: 2, effects: 2, runs: 1 }]);
      expect(yield* readRoomInvitationRoster(credential)).toEqual({
        state: "eligible",
        members: [],
      });

      // A provider/model change after commit cannot require a fresh execution preparation.
      yield* sql`
        UPDATE exodus_bots SET default_model = 'fixture/unavailable', version = version + 1
        WHERE bot_id = ${winnerBotId}
      `;
      expect(
        yield* Effect.result(invokeRoomMemberInvitation(credential, winnerBotId, question)),
      ).toEqual(winner);
      expect(yield* readArtifacts()).toEqual(before);
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect.each([
  { withdrawal: "issuer grant", replay: false },
  { withdrawal: "recipient grant", replay: false },
  { withdrawal: "recipient membership", replay: false },
  { withdrawal: "issuer membership", replay: false },
  { withdrawal: "issuer grant", replay: true },
  { withdrawal: "recipient grant", replay: true },
  { withdrawal: "recipient membership", replay: true },
  { withdrawal: "issuer membership", replay: true },
] as const)(
  "denies $withdrawal withdrawal between preparation and receipt lookup (replay=$replay)",
  ({ withdrawal, replay }) =>
    Effect.gen(function* () {
      const { sql, rooms, room, credential, issuer, target, other } = yield* seedInvitation();
      if (replay) yield* invokeRoomMemberInvitation(credential, target.botId, question);
      const before = yield* readArtifacts();
      const admission = yield* CommandAdmission;
      const botId = withdrawal.startsWith("issuer") ? issuer.botId : target.botId;
      const withdraw = withdrawal.endsWith("grant")
        ? sql`
            UPDATE exodus_bot_project_grants SET status = 'revoked', revision = revision + 1
            WHERE bot_id = ${botId} AND project_id = ${PROJECT_ALPHA}
          `.pipe(Effect.asVoid, Effect.orDie)
        : rooms
            .removeMember({
              roomId: room.roomId,
              botId,
              expectedRevision: (yield* rooms.getRoom(room.roomId))!.revision,
              successorCoordinatorBotId: other.botId,
            })
            .pipe(Effect.asVoid, Effect.orDie);
      // Inject only the scheduling seam; the real admission owns authorization, receipt and writes.
      const result = yield* Effect.result(
        invokeRoomMemberInvitation(credential, target.botId, question).pipe(
          Effect.provideService(CommandAdmission, {
            ...admission,
            admitInternal: (request, write, authorize) =>
              Effect.andThen(withdraw, admission.admitInternal(request, write, authorize)),
          }),
        ),
      );
      expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "permission_denied" } });
      expect(yield* readArtifacts()).toEqual(before);
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect.each(["exhausted", "unknown usage", "unreadable settings"] as const)(
  "rejects invitation admission with %s budget and leaves no recipient effect",
  (budget) =>
    Effect.gen(function* () {
      const { credential, target } = yield* seedInvitation();
      const settings = yield* ServerSettingsService;
      const admission = yield* CommandAdmission;
      const before = yield* readArtifacts();
      const hard = {
        day: {
          enforcement: "hard",
          maxTokens: budget === "exhausted" ? 0 : 100,
          maxCostUnits: null,
        },
        week: null,
        month: null,
      } as const;
      const changeBudget = settings.updateSettings({
        usagePeriodBudgets:
          budget === "exhausted"
            ? { ...EMPTY_USAGE_PERIOD_BUDGETS, byBot: { [target.botId]: hard } }
            : { global: hard, byBot: {} },
      });
      const invoke = invokeRoomMemberInvitation(credential, target.botId, question).pipe(
        Effect.provideService(CommandAdmission, {
          ...admission,
          admitInternal: (request, write, authorize) =>
            changeBudget.pipe(Effect.andThen(admission.admitInternal(request, write, authorize))),
        }),
      );
      const result = yield* Effect.result(
        budget === "unreadable settings"
          ? invoke.pipe(
              Effect.provideService(ServerSettingsService, {
                ...settings,
                getSettings: Effect.die("Budget settings unavailable"),
              }),
            )
          : invoke,
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "configuration_unavailable",
          message:
            budget === "exhausted"
              ? "The configured token limit is exhausted"
              : budget === "unknown usage"
                ? "An outstanding Room delivery has not settled its usage"
                : "Usage budget settings could not be confirmed, so the task cannot start",
        },
      });
      expect(yield* readArtifacts()).toEqual(before);
      if (budget !== "unreadable settings") {
        yield* settings.updateSettings({ usagePeriodBudgets: EMPTY_USAGE_PERIOD_BUDGETS });
        // The rejected decision is durable; clearing a budget cannot turn a tool retry into a send.
        expect(
          yield* Effect.result(invokeRoomMemberInvitation(credential, target.botId, question)),
        ).toEqual(result);
        expect(yield* readArtifacts()).toEqual(before);
      }
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect.each(["invite", "skip"] as const)(
  "keeps one durable %s after the coordinator finishes, including opposite decisions and lost receipts",
  (choice) =>
    Effect.gen(function* () {
      const { sql, rooms, room, target, credential, decide, messageId, grant, other } =
        yield* seedInvitation();
      yield* grant(2, other.botId);
      yield* grant(1);
      const before = yield* readArtifacts();
      const invoke = invokeRoomMemberInvitation(credential, target.botId, question, true);
      expect(yield* invoke).toEqual({ state: "suggested", messageId });
      expect(yield* invoke).toEqual({ state: "suggested", messageId });
      expect(yield* readArtifacts()).toEqual(before);
      expect((yield* rooms.getRoom(room.roomId))?.invitationSuggestions).toEqual([
        { messageId, recipientBotId: target.botId, question, allowReply: true },
      ]);
      const anonymous = yield* makeCommandDispatch();
      expect(yield* Effect.result(anonymous(decide(choice)))).toMatchObject({
        failure: { _tag: "permission_denied" },
      });
      yield* sql`UPDATE exodus_runs SET status = 'completed' WHERE run_id = ${credential.execution.runId}`;
      const subscribe = yield* makeProjectionSubscription();
      const items = yield* subscribe({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
      );
      const snapshots = items.flatMap((item) =>
        item.kind === "snapshot" ? (item.snapshot.rooms ?? []) : [],
      );
      expect(snapshots[0]?.invitationSuggestions).toEqual([
        { messageId, recipientBotId: target.botId, question, allowReply: true },
      ]);
      const receipt = yield* dispatchAsHuman(decide(choice));
      expect(receipt.outcome).toMatchObject({
        kind: "success",
        value: { state: choice === "invite" ? "accepted" : "skipped" },
      });
      expect(yield* dispatchAsHuman(decide(choice))).toEqual(receipt);
      expect(
        (yield* dispatchAsHuman(decide(choice === "invite" ? "skip" : "invite", "other-window")))
          .outcome,
      ).toEqual(receipt.outcome);
      expect((yield* rooms.getRoom(room.roomId))?.invitationSuggestions).toBeUndefined();
      if (choice === "skip") expect(yield* readArtifacts()).toEqual(before);
      else {
        expect(yield* readArtifacts()).toEqual([
          { messages: 2, deliveries: 2, snapshots: 2, effects: 2, runs: 1 },
        ]);
        expect(
          yield* sql`SELECT body_text AS text FROM exodus_room_messages WHERE author_kind = 'bot'`,
        ).toEqual([{ text: question }]);
      }
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect.each(["source", "run", "membership", "project", "coordinator", "budget"] as const)(
  "rechecks %s at human confirmation and never queues a stale suggestion",
  (change) =>
    Effect.gen(function* () {
      const { sql, rooms, room, target, credential, decide, other } = yield* seedInvitation();
      yield* invokeRoomMemberInvitation(credential, target.botId, question);
      const before = yield* readArtifacts();
      const current = (yield* rooms.getRoom(room.roomId))!;
      switch (change) {
        case "source":
          yield* sql`UPDATE exodus_source_refs SET deleted_at = ${JOURNEY_TIME} WHERE owner_kind = 'room'`;
          break;
        case "run":
          yield* sql`UPDATE exodus_runs SET status = 'interrupted' WHERE run_id = ${credential.execution.runId}`;
          break;
        case "membership":
          yield* rooms.removeMember({
            roomId: room.roomId,
            botId: target.botId,
            expectedRevision: current.revision,
          });
          yield* rooms.addMember({
            roomId: room.roomId,
            botId: target.botId,
            expectedRevision: (yield* rooms.getRoom(room.roomId))!.revision,
          });
          break;
        case "project":
          yield* sql`UPDATE exodus_bot_project_grants SET revision = revision + 1 WHERE bot_id = ${target.botId}`;
          break;
        case "coordinator":
          yield* rooms.changeCoordinator({
            roomId: room.roomId,
            coordinatorBotId: other.botId,
            expectedRevision: current.revision,
          });
          break;
        case "budget":
          yield* (yield* ServerSettingsService).updateSettings({
            usagePeriodBudgets: {
              ...EMPTY_USAGE_PERIOD_BUDGETS,
              byBot: {
                [target.botId]: {
                  day: { enforcement: "hard", maxTokens: 0, maxCostUnits: null },
                  week: null,
                  month: null,
                },
              },
            },
          });
      }
      expect((yield* dispatchAsHuman(decide("invite"))).outcome).toMatchObject({
        kind: "error",
        error: { _tag: change === "budget" ? "configuration_unavailable" : "permission_denied" },
      });
      expect(yield* readArtifacts()).toEqual(before);
      expect((yield* dispatchAsHuman(decide("skip"))).outcome).toMatchObject({
        value: { state: "skipped" },
      });
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "reserves the return once and invalidates a queued invitation on revocation or replacement",
  () =>
    Effect.gen(function* () {
      const { sql, credential, grant, target, rooms, room } = yield* seedInvitation();
      yield* grant(2);
      const invoke = invokeRoomMemberInvitation(credential, target.botId, question, true);
      const result = yield* invoke;
      if (result.state !== "accepted") return yield* Effect.die("Expected automatic admission");
      expect(yield* invoke).toEqual(result);
      expect((yield* rooms.getRoom(room.roomId))?.invitationGrants).toEqual([
        { botId: target.botId, remaining: 0 },
      ]);
      const [delivery] = yield* sql<{ commandId: CommandId }>`SELECT command_id AS commandId
      FROM exodus_recipient_deliveries WHERE delivery_id = ${result.deliveryId}`;
      expect(yield* isRoomInvitationDeliveryLiveInTx(delivery!.commandId)).toBe(true);
      yield* grant(null);
      expect(yield* isRoomInvitationDeliveryLiveInTx(delivery!.commandId)).toBe(false);
      yield* grant(2);
      expect(yield* isRoomInvitationDeliveryLiveInTx(delivery!.commandId)).toBe(false);
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect("serializes competing user decisions and returns the same final answer to the tool", () =>
  Effect.gen(function* () {
    const { credential, target, decide } = yield* seedInvitation();
    const invoke = invokeRoomMemberInvitation(credential, target.botId, question);
    expect((yield* invoke).state).toBe("suggested");
    const [left, right] = yield* Effect.all(
      [dispatchAsHuman(decide("invite")), dispatchAsHuman(decide("skip"))],
      { concurrency: 2 },
    );
    expect(left.outcome).toEqual(right.outcome);
    if (left.outcome.kind !== "success") return yield* Effect.die("No decision recorded");
    expect(yield* invoke).toEqual(left.outcome.value);
    const count = left.outcome.value.state === "accepted" ? 2 : 1;
    expect(yield* readArtifacts()).toEqual([
      { messages: count, deliveries: count, snapshots: count, effects: count, runs: 1 },
    ]);
  }).pipe(Effect.provide(makeJourneyLayer())),
);
