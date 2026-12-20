import { expect, it } from "@effect/vitest";
import { EMPTY_USAGE_PERIOD_BUDGETS } from "@exodus/contracts/execution";
import { RoomSendMessageCommand } from "@exodus/contracts/conversation";
import {
  RequestId,
  RunId,
  type BindingId,
  type CommandId,
  type DeliveryId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { BotService } from "../../../../src/bot/identity/BotService.ts";
import {
  invokeRoomMemberInvitation,
  readRoomInvitationRoster,
} from "../../../../src/conversation/room/admission/roomInvitation.ts";
import { RoomCrudService } from "../../../../src/conversation/room/crud/roomCrudService.ts";
import { CommandAdmission } from "../../../../src/execution/binding/CommandAdmission.ts";
import { ServerSettingsService } from "../../../../src/host/settings/serverSettings.ts";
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
  return { sql, rooms, room, issuer: issuer!, target: target!, other: other!, credential };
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
        yield* Effect.result(invokeRoomMemberInvitation(credential, issuer.botId)),
      ).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "permission_denied" },
      });
      expect(yield* readArtifacts()).toEqual(before);
      expect(yield* invokeRoomMemberInvitation(credential, target.botId)).toMatchObject({
        state: "accepted",
      });
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect.each(["same recipient", "different recipients"] as const)(
  "commits one invitation for concurrent requests to %s and replays without new preparation",
  (mode) =>
    Effect.gen(function* () {
      const { sql, credential, target, other } = yield* seedInvitation();
      const recipients = [target.botId, mode === "same recipient" ? target.botId : other.botId];
      const results = yield* Effect.forEach(
        recipients,
        (botId) => Effect.result(invokeRoomMemberInvitation(credential, botId)),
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
      expect(yield* Effect.result(invokeRoomMemberInvitation(credential, winnerBotId))).toEqual(
        winner,
      );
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
      if (replay) yield* invokeRoomMemberInvitation(credential, target.botId);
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
              expectedRevision: room.revision,
              successorCoordinatorBotId: other.botId,
            })
            .pipe(Effect.asVoid, Effect.orDie);
      // Inject only the scheduling seam; the real admission owns authorization, receipt and writes.
      const result = yield* Effect.result(
        invokeRoomMemberInvitation(credential, target.botId).pipe(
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
      const invoke = invokeRoomMemberInvitation(credential, target.botId).pipe(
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
        expect(yield* Effect.result(invokeRoomMemberInvitation(credential, target.botId))).toEqual(
          result,
        );
        expect(yield* readArtifacts()).toEqual(before);
      }
    }).pipe(Effect.provide(makeJourneyLayer())),
);
