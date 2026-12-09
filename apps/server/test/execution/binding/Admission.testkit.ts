import {
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  BotId,
  EntityVersion,
  RequestId,
  type WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { SetBotSkillsConfigCommand, type BotSkillConfig } from "@exodus/contracts/bot";
import type { CommandResultFor, CommandEnvelope } from "@exodus/contracts/protocol/command";
import { SkillId } from "@exodus/contracts/execution";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";
import * as EffectOutbox from "../../../src/execution/engine/journal/EffectOutbox.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import type { ExodusDispatchEffect } from "../../../src/protocol/command/DispatchEffect.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { CommandAdmission, layer } from "../../../src/execution/binding/CommandAdmission.ts";
import { SnapshotPersonaVersions } from "../../../src/execution/binding/executionSnapshots.ts";

export const botId = BotId.make("bot:admission");
export const threadId = ThreadId.make("thread:admission");
export const messageId = MessageId.make("message:admission");
export const instanceId = ProviderInstanceId.make("pi");
export const envelope: CommandEnvelope<typeof SetBotSkillsConfigCommand> = {
  requestId: RequestId.make("request:admission"),
  expectedVersion: null,
  command: SetBotSkillsConfigCommand,
  payload: {
    botId,
    skills: [
      { skillId: SkillId.make("pi_global:first"), enabled: true },
      { skillId: SkillId.make("pi_global:second"), enabled: false },
    ],
  },
};
const time = "2026-11-20T00:00:00.000Z";

export const admitFixture = Effect.fn("AdmissionFixture.admit")(function* (
  request: CommandEnvelope<typeof SetBotSkillsConfigCommand> = envelope,
  options: {
    readonly enqueue?: boolean;
    readonly beforeCommit?: Effect.Effect<void>;
    readonly response?: CommandResultFor<typeof SetBotSkillsConfigCommand>;
    readonly attemptId?: WorkAttemptId;
    readonly message?: string;
    readonly dispatch?: Pick<
      ExodusDispatchEffect["message"],
      "messageId" | "createdBy" | "creationSource" | "heldQueueDisposition"
    >;
  } = {},
) {
  const admission = yield* CommandAdmission;
  return yield* admission.admit(
    request,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ readonly version: number }>`
      INSERT INTO exodus_bots (
        bot_id, name, identity_color, lifecycle, version, created_at, updated_at
      ) VALUES (${botId}, 'Fixture', 'green', 'active', 1, ${time}, ${time})
      ON CONFLICT(bot_id) DO UPDATE SET version = version + 1
      RETURNING version
    `;
      yield* options.beforeCommit ?? Effect.void;
      const version = EntityVersion.make(row!.version);
      const defaultSkills: ReadonlyArray<BotSkillConfig> = [];
      return {
        value: options.response ?? defaultSkills,
        attemptId: options.attemptId ?? null,
        changes: [
          {
            kind: "upsert",
            entity: {
              entity: "bot",
              value: {
                botId,
                name: "Fixture",
                avatar: null,
                identityColor: "green",
                lifecycle: "active",
                deletionBarrierAt: null,
                isMain: false,
                defaultModel: null,
                version,
                createdAt: time,
                updatedAt: time,
              },
            },
          },
        ],
        effects:
          options.enqueue === false
            ? []
            : [
                {
                  threadId,
                  request: {
                    type: "exodus.native.dispatch",
                    create: {
                      type: "thread.create",
                      projectId: ProjectId.make("project:admission"),
                      title: "Admission fixture",
                      modelSelection: { instanceId, model: "fixture-model" },
                      runtimeMode: "full-access",
                      interactionMode: "default",
                      branch: null,
                      worktreePath: null,
                      createdBy: "system",
                      creationSource: "server",
                    },
                    message: {
                      type: "message.dispatch",
                      messageId,
                      text: options.message ?? "Committed once",
                      attachments: [],
                      dispatchMode: { type: "defer_start" },
                      createdBy: "system",
                      creationSource: "server",
                      ...options.dispatch,
                    },
                  },
                },
              ],
      } as const;
    }),
  );
});

export const databaseLayer = (dbPath: string) =>
  Sqlite.layerFromPath(dbPath).pipe(
    Layer.provide(layerSqliteMigrator),
    Layer.provide(NodeServices.layer),
  );

const layerOptionalSnapshotPersonaVersions = Layer.unwrap(
  Effect.serviceOption(PersonaDocuments).pipe(
    Effect.map(
      Option.match({
        onNone: (): Layer.Layer<never> => Layer.empty,
        onSome: (documents): Layer.Layer<never> =>
          Layer.succeed(SnapshotPersonaVersions, documents),
      }),
    ),
  ),
);

export const admissionLayer = Layer.mergeAll(
  layer.pipe(
    Layer.provide(
      Layer.mergeAll(EventStore.layer, EffectOutbox.layer, layerOptionalSnapshotPersonaVersions),
    ),
  ),
  EventStore.layer,
  layerOptionalSnapshotPersonaVersions,
);
