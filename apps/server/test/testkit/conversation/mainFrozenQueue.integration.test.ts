// @effect-diagnostics nodeBuiltinImport:off - suite registration needs pinned Pi executable availability synchronously.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ThreadId,
  RequestId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import { GrantBotProjectCommand, RevokeBotProjectCommand } from "@exodus/contracts/access";
import type { PersonaDocumentWriteResult } from "@exodus/contracts/bot";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import * as BotService from "../../../src/bot/identity/BotService.ts";
import { discoveredSkillsFromProviders } from "../../../src/bot/identity/botSkills.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { listExecutionAdoptions } from "../../../src/execution/binding/executionAdoption.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import {
  type CatalogSkill,
  catalogSkillsFromDiscovered,
  ExecutionSkillCatalog,
} from "../../../src/execution/binding/skillResolution.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { ProjectionStoreV2 } from "../../../src/execution/engine/projection/ProjectionStore.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const committedDoc = (result: PersonaDocumentWriteResult) => {
  expect(result.kind).toBe("committed");
  if (result.kind !== "committed") throw new Error("Expected committed persona write");
  return result.document;
};

const writeSkillFixtures = Effect.fn("MainFrozenQueue.writeSkills")(function* (
  agentDir: string,
  instanceId: ServerProvider["instanceId"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const winnerDir = path.join(agentDir, "skills-winner");
  const shadowedDir = path.join(agentDir, "skills-shadowed");
  const betaDir = path.join(agentDir, "skills-beta");
  yield* fs.makeDirectory(winnerDir, { recursive: true });
  yield* fs.makeDirectory(shadowedDir, { recursive: true });
  yield* fs.makeDirectory(betaDir, { recursive: true });

  const winnerPath = path.join(winnerDir, "alpha.md");
  const shadowedPath = path.join(shadowedDir, "alpha.md");
  const betaPath = path.join(betaDir, "beta.md");

  yield* fs.writeFileString(
    winnerPath,
    "---\nname: alpha\ndescription: ALPHA_WINNER_TOKEN\n---\nWinner instructions.",
  );
  yield* fs.writeFileString(
    shadowedPath,
    "---\nname: alpha\ndescription: ALPHA_SHADOWED_TOKEN\n---\nShadowed instructions.",
  );
  yield* fs.writeFileString(
    betaPath,
    "---\nname: beta\ndescription: BETA_SKILL_TOKEN\n---\nBeta instructions.",
  );

  const serverProvider: ServerProvider = {
    instanceId,
    driver: PI_DRIVER_KIND,
    enabled: true,
    installed: true,
    version: "1.6.0",
    status: "ready",
    auth: { status: "authenticated", type: "pi" },
    checkedAt: "2026-06-21T00:00:00.000Z",
    models: [
      { slug: "local-contract/baseline", name: "Baseline", isCustom: false, capabilities: null },
      {
        slug: "local-contract/deliberate",
        name: "Deliberate",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select",
              role: "reasoning",
              options: [
                { id: "off", label: "Off" },
                { id: "low", label: "Low" },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      },
    ],
    slashCommands: [],
    skills: [
      { name: "alpha", path: winnerPath, enabled: true, description: "ALPHA_WINNER_TOKEN" },
      { name: "alpha", path: shadowedPath, enabled: true, description: "ALPHA_SHADOWED_TOKEN" },
      { name: "beta", path: betaPath, enabled: true, description: "BETA_SKILL_TOKEN" },
    ],
  };
  const discovered = discoveredSkillsFromProviders([serverProvider], null);
  const catalog = catalogSkillsFromDiscovered(discovered, null);
  return { serverProvider, catalog };
});

const makeRuntimeLayer = (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
  provider: ServerProvider,
  catalog: ReadonlyArray<CatalogSkill>,
) =>
  productionPiLayer(pi, { provider }).pipe(
    Layer.provide(Layer.succeed(ExecutionSkillCatalog, catalog)),
  );

const awaitQueuedRun = Effect.fn("MainFrozenQueue.awaitQueuedRun")(function* (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  threadId: ThreadId,
  messageId: string,
) {
  const found = yield* (yield* EventSinkV2)
    .stream({ bounded: true, threadId, afterSequence: 0, eventType: "run.created" })
    .pipe(
      Stream.filterMap(({ event }) =>
        event.type === "run.created" &&
        event.payload.userMessageId === messageId &&
        event.payload.status === "queued"
          ? Result.succeed(event.payload)
          : Result.failVoid,
      ),
      Stream.runHead,
      Effect.timeout("15 seconds"),
    );
  return Option.getOrThrow(found);
});

const awaitRunTerminal = Effect.fn("MainFrozenQueue.awaitRunTerminal")(function* (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  threadId: ThreadId,
  messageId: string,
) {
  const found = yield* (yield* EventSinkV2)
    .stream({ bounded: true, threadId, afterSequence: 0, eventType: "run.updated" })
    .pipe(
      Stream.filterMap(({ event }) =>
        event.type === "run.updated" &&
        event.payload.userMessageId === messageId &&
        (event.payload.status === "completed" ||
          event.payload.status === "failed" ||
          event.payload.status === "interrupted" ||
          event.payload.status === "cancelled")
          ? Result.succeed(event.payload)
          : Result.failVoid,
      ),
      Stream.runHead,
      Effect.timeout("30 seconds"),
    );
  return Option.getOrThrow(found);
});

const serializeRequestBody = (body: unknown) => JSON.stringify(body ?? {});

describe("main frozen snapshot and barriers integration", () => {
  it.live(
    "freezes model, persona revisions, and collision-winner skills per queued Main admission while subsequent sends adopt updates",
    () =>
      Effect.gen(function* () {
        const turn1Arrived = Promise.withResolvers<void>();
        const turn1Gate = Promise.withResolvers<void>();

        const pi = yield* makePiTestHarness({
          replies: [
            {
              chunks: [{ text: "Turn 1 complete." }],
              beforeReply: () => {
                turn1Arrived.resolve();
                return turn1Gate.promise;
              },
            },
            { chunks: [{ text: "Turn 2 complete." }] },
            { chunks: [{ text: "Turn 3 complete." }] },
          ],
        });
        const { serverProvider, catalog } = yield* writeSkillFixtures(pi.agentDir, pi.instanceId);
        const layer = makeRuntimeLayer(pi, serverProvider, catalog);

        yield* Effect.gen(function* () {
          yield* Effect.addFinalizer(() => Effect.sync(() => turn1Gate.resolve()));
          yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
          const bots = yield* BotService.BotService;
          const main = yield* MainService;
          const documents = yield* PersonaDocuments;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projectionReads = yield* ProjectionStoreV2;
          const managedFolders = yield* ManagedProjectFolders;

          const { bot, mainConversation, personaSeedRevision } = yield* bots.createBot({
            name: "MainIntegrationBot",
            identityColor: "sage",
            defaultModel: {
              instanceId: pi.instanceId,
              model: "local-contract/baseline",
              effort: "off",
            },
          });
          expect((yield* main.getState(bot.botId))?.binding).toBeNull();
          expect(personaSeedRevision).toBe(1);
          const seededHabits = yield* documents.readDocument({
            kind: "self_habits",
            botId: bot.botId,
          });
          expect(seededHabits.revision).toBe(1);
          expect(seededHabits.triggerSource).toBe("seed");
          const staleHabitsCreate = yield* documents.updateSelfHabits({
            botId: bot.botId,
            expectedRevision: null,
            change: "HABITS_STALE_CREATE",
          });
          expect(staleHabitsCreate.kind).toBe("conflict");
          if (staleHabitsCreate.kind === "conflict") {
            expect(staleHabitsCreate.expectedRevision).toBeNull();
            expect(staleHabitsCreate.latest.revision).toBe(1);
            expect(staleHabitsCreate.latest.content).toBe(seededHabits.content);
          }

          const agreementV1 = committedDoc(
            yield* documents.updateSelfAgreement({
              botId: bot.botId,
              expectedRevision: null,
              change: "AGREEMENT_V1",
            }),
          );
          const habitsV1 = committedDoc(
            yield* documents.updateSelfHabits({
              botId: bot.botId,
              expectedRevision: personaSeedRevision,
              change: "HABITS_V1",
            }),
          );
          expect(agreementV1.revision).toBe(1);
          expect(habitsV1.revision).toBe(2);

          const skillsView = yield* bots.listAvailableSkills({
            botId: bot.botId,
            projectId: null,
          });
          const alphaWinner = skillsView.entries.find(
            (entry) => entry.name === "alpha" && entry.shadowedBy === null,
          );
          const betaSkill = skillsView.entries.find((entry) => entry.name === "beta");
          expect(alphaWinner).toBeDefined();
          expect(betaSkill).toBeDefined();

          // 1. First send allocates lazy bot_main binding with business projectId = null (scratch encapsulated).
          const send1 = yield* main.send({
            requestId: RequestId.make("main-frozen-1"),
            botId: bot.botId,
            text: "First frozen turn $alpha $beta",
          });
          expect(send1.result.bindingCreated).toBe(true);
          expect(send1.result.projectId).toBeNull();
          const stateAfterFirst = yield* main.getState(bot.botId);
          expect(stateAfterFirst?.binding?.projectId).toBeNull();

          // Wait until Turn 1 has reached the local model HTTP endpoint and paused in beforeReply.
          yield* Effect.promise(() => turn1Arrived.promise).pipe(Effect.timeout("15 seconds"));
          expect(pi.endpoint.requests.length).toBeGreaterThanOrEqual(1);
          const firstProjection = yield* projectionReads.getThreadProjection(send1.result.threadId);
          expect(yield* managedFolders.isScratchProject(firstProjection.thread.projectId)).toBe(
            true,
          );

          // 2. Admit Send #2 while Turn 1 is active so Turn 2 queues cleanly behind Run 1.
          const send2 = yield* main.send({
            requestId: RequestId.make("main-frozen-2"),
            botId: bot.botId,
            text: "Second queued frozen turn $alpha $beta",
          });
          expect(send2.result.bindingCreated).toBe(false);
          expect(send2.result.conversationId).toBe(mainConversation.conversationId);

          const queuedRun2 = yield* awaitQueuedRun(
            orchestrator,
            send1.result.threadId,
            send2.result.messageId,
          );
          expect(queuedRun2.status).toBe("queued");

          // 3. Mutate defaultModel, Persona docs, AND toggle collision-winner skill while Run 2 is queued.
          yield* main.updateModel({
            requestId: RequestId.make("main-model-update"),
            expectedVersion: bot.version,
            botId: bot.botId,
            defaultModel: {
              instanceId: pi.instanceId,
              model: "local-contract/deliberate",
              effort: "high",
            },
          });
          yield* documents.updateSelfAgreement({
            botId: bot.botId,
            expectedRevision: agreementV1.revision,
            change: "AGREEMENT_V2",
          });
          yield* documents.updateSelfHabits({
            botId: bot.botId,
            expectedRevision: habitsV1.revision,
            change: "HABITS_V2",
          });
          yield* bots.setSkillEnabled({
            botId: bot.botId,
            skillId: alphaWinner!.skillId,
            enabled: false,
          });

          const snap2WhileQueued = yield* readExecutionSnapshot({ runId: queuedRun2.id });
          expect(snap2WhileQueued?.modelSelection.model).toBe("local-contract/baseline");
          expect(snap2WhileQueued?.personaVersionRefs.selfAgreementVersion).toBe(1);
          expect(snap2WhileQueued?.personaVersionRefs.selfHabitsVersion).toBe(2);
          expect(snap2WhileQueued?.allowedSkillIds).toEqual([
            alphaWinner!.skillId,
            betaSkill!.skillId,
          ]);

          // 4. Release Turn 1 and await both Run 1 and queued Run 2 completion.
          turn1Gate.resolve();
          const completed1 = yield* awaitRunTerminal(
            orchestrator,
            send1.result.threadId,
            send1.result.messageId,
          );
          const completed2 = yield* awaitRunTerminal(
            orchestrator,
            send1.result.threadId,
            send2.result.messageId,
          );
          expect(completed1.status).toBe("completed");
          expect(completed2.status).toBe("completed");

          // 5. Send #3 after mutations picks up new model, V2 persona, and disabled winner skill.
          const send3 = yield* main.send({
            requestId: RequestId.make("main-frozen-3"),
            botId: bot.botId,
            text: "Third post-update turn $alpha $beta",
          });
          const completed3 = yield* awaitRunTerminal(
            orchestrator,
            send3.result.threadId,
            send3.result.messageId,
          );
          expect(completed3.status).toBe("completed");

          const snap3 = yield* readExecutionSnapshot({ runId: completed3.id });
          expect(snap3?.modelSelection).toMatchObject({
            model: "local-contract/deliberate",
            effort: "high",
          });
          expect(snap3?.personaVersionRefs.selfAgreementVersion).toBe(2);
          expect(snap3?.personaVersionRefs.selfHabitsVersion).toBe(3);
          expect(snap3?.allowedSkillIds).toEqual([betaSkill!.skillId]);

          // Verify Pi's observed execution adoptions record the exact frozen skills per Run.
          expect(yield* listExecutionAdoptions(completed1.id)).toMatchObject([
            { skillIds: [alphaWinner!.skillId, betaSkill!.skillId] },
          ]);
          expect(yield* listExecutionAdoptions(completed2.id)).toMatchObject([
            { skillIds: [alphaWinner!.skillId, betaSkill!.skillId] },
          ]);
          expect(yield* listExecutionAdoptions(completed3.id)).toMatchObject([
            { skillIds: [betaSkill!.skillId] },
          ]);

          // Verify actual HTTP requests delivered by Pi to localModelEndpoint.
          expect(pi.endpoint.requests.length).toBeGreaterThanOrEqual(3);
          const turnView = (body: unknown) => {
            const parsed = body as {
              readonly model?: string;
              readonly reasoning_effort?: string;
              readonly messages?: ReadonlyArray<unknown>;
            };
            const messages = parsed.messages ?? [];
            return {
              model: parsed.model,
              effort: parsed.reasoning_effort,
              system: serializeRequestBody(messages[0]),
              lastUser: serializeRequestBody(messages.at(-1)),
              full: serializeRequestBody(parsed),
            };
          };
          const turn1 = turnView(pi.endpoint.requests[0]!.body);
          const turn2 = turnView(pi.endpoint.requests[1]!.body);
          const turn3 = turnView(pi.endpoint.requests[2]!.body);

          expect(turn1.model).toBe("baseline");
          expect(turn1.system).toContain("AGREEMENT_V1");
          expect(turn1.system).toContain("HABITS_V1");
          expect(turn1.lastUser).toContain("Winner instructions.");
          expect(turn1.lastUser).toContain("Beta instructions.");
          expect(turn1.full).not.toContain("Shadowed instructions.");

          expect(turn2.model).toBe("baseline");
          expect(turn2.system).toContain("AGREEMENT_V1");
          expect(turn2.system).toContain("HABITS_V1");
          expect(turn2.system).not.toContain("AGREEMENT_V2");
          expect(turn2.lastUser).toContain("Winner instructions.");
          expect(turn2.lastUser).toContain("Beta instructions.");
          expect(turn2.full).not.toContain("Shadowed instructions.");

          expect(turn3.model).toBe("deliberate");
          expect(turn3.effort).toBe("high");
          expect(turn3.system).toContain("AGREEMENT_V2");
          expect(turn3.system).toContain("HABITS_V2");
          expect(turn3.system).not.toContain("AGREEMENT_V1");
          expect(turn3.lastUser).toContain("Beta instructions.");
          expect(turn3.lastUser).not.toContain("Winner instructions.");
          expect(turn3.lastUser).not.toContain("Shadowed instructions.");
          expect(turn3.full).not.toContain("Shadowed instructions.");
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(piTestServices)),
  );

  it.live(
    "enforces unready model, archived/deleting Bot lifecycle, and revoked BotProjectGrant barriers without fabricating execution",
    () =>
      Effect.gen(function* () {
        const pi = yield* makePiTestHarness({
          replies: [{ chunks: [{ text: "Project granted response." }] }],
        });
        const { serverProvider, catalog } = yield* writeSkillFixtures(pi.agentDir, pi.instanceId);
        const layer = makeRuntimeLayer(pi, serverProvider, catalog);

        yield* Effect.gen(function* () {
          yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
          const bots = yield* BotService.BotService;
          const main = yield* MainService;
          const sql = yield* SqlClient.SqlClient;
          const dispatch = yield* makeCommandDispatch(operatorPrincipal);
          const projects = yield* ProjectService.ProjectService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const fs = yield* FileSystem.FileSystem;

          const noModelBot = yield* bots.createBot({
            name: "UnreadyNoModel",
            identityColor: "blue",
            defaultModel: null,
          });
          const unconfiguredReject = yield* Effect.flip(
            main.send({ botId: noModelBot.bot.botId, text: "Should fail unconfigured" }),
          );
          expect(unconfiguredReject.reason).toBe("model_unready");
          expect((yield* main.getState(noModelBot.bot.botId))?.binding).toBeNull();

          const badModelBot = yield* bots.createBot({
            name: "UnreadyMissingModel",
            identityColor: "amber",
            defaultModel: {
              instanceId: pi.instanceId,
              model: "local/does-not-exist",
              effort: "off",
            },
          });
          const missingModelReject = yield* Effect.flip(
            main.send({ botId: badModelBot.bot.botId, text: "Should fail unavailable" }),
          );
          expect(missingModelReject.reason).toBe("model_unready");

          const lifecycleBot = yield* bots.createBot({
            name: "LifecycleBot",
            identityColor: "teal",
            defaultModel: {
              instanceId: pi.instanceId,
              model: "local-contract/baseline",
              effort: "off",
            },
          });
          yield* sql`
            UPDATE exodus_bots SET lifecycle = 'archived', is_main = 0 WHERE bot_id = ${lifecycleBot.bot.botId}
          `;
          const archivedReject = yield* Effect.flip(
            main.send({ botId: lifecycleBot.bot.botId, text: "Archived bot send" }),
          );
          expect(archivedReject.reason).toBe("bot_not_active");

          yield* sql`
            UPDATE exodus_bots
            SET lifecycle = 'deleting', deletion_barrier_at = '2026-06-21T00:00:00.000Z'
            WHERE bot_id = ${lifecycleBot.bot.botId}
          `;
          const deletingReject = yield* Effect.flip(
            main.send({ botId: lifecycleBot.bot.botId, text: "Deleting bot send" }),
          );
          expect(deletingReject.reason).toBe("bot_not_active");

          const projectDir = yield* fs.makeTempDirectoryScoped();
          const projectA = ProjectId.make("proj-main-grant");
          yield* projects.create({
            commandId: CommandId.make("cmd-create-proj-main-grant"),
            projectId: projectA,
            workspaceRoot: projectDir,
            title: "Project Main Grant",
          });
          const projectBot = yield* bots.createBot({
            name: "ProjectMainBot",
            identityColor: "green",
            defaultModel: {
              instanceId: pi.instanceId,
              model: "local-contract/baseline",
              effort: "off",
            },
          });
          const grantReceipt = yield* dispatch({
            requestId: RequestId.make("grant-proj-main"),
            expectedVersion: null,
            command: GrantBotProjectCommand,
            payload: {
              botId: projectBot.bot.botId,
              projectId: projectA,
              reason: "Allow project Main execution",
            },
          });
          expect(grantReceipt.outcome.kind).toBe("success");

          const projectThreadId = ThreadId.make("thread-proj-main");
          const projectBindingId = "binding-proj-main";
          const ts = "2026-06-21T00:00:00.000Z";
          yield* sql`
            INSERT INTO exodus_execution_bindings (
              binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
              thread_id, provider_thread_id, provider_session_id, status, invalidation_reason,
              version, created_at, updated_at
            ) VALUES (
              ${projectBindingId}, ${projectBot.mainConversation.conversationId}, ${projectBot.bot.botId},
              'bot_main', 1, ${projectA}, ${projectDir}, ${projectThreadId}, NULL, NULL,
              'valid', NULL, 1, ${ts}, ${ts}
            )
          `;
          yield* sql`
            INSERT INTO exodus_current_bindings (
              binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at
            ) VALUES (
              ${projectBindingId}, ${projectBot.mainConversation.conversationId}, ${projectBot.bot.botId},
              'bot_main', NULL, 1, ${ts}
            )
          `;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd-create-proj-main-thread"),
            threadId: projectThreadId,
            projectId: projectA,
            title: "Project Main",
            modelSelection: {
              instanceId: pi.instanceId,
              model: "local-contract/baseline",
              options: [{ id: "thinking", value: "off" }],
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });

          const okSend = yield* main.send({
            requestId: RequestId.make("proj-main-send-ok"),
            botId: projectBot.bot.botId,
            text: "Granted send",
          });
          expect(okSend.result.projectId).toBe(projectA);
          const done = yield* awaitRunTerminal(
            orchestrator,
            projectThreadId,
            okSend.result.messageId,
          );
          expect(done).toMatchObject({ status: "completed" });

          const revokeReceipt = yield* dispatch({
            requestId: RequestId.make("revoke-proj-main"),
            expectedVersion: Revision.make(1),
            command: RevokeBotProjectCommand,
            payload: {
              botId: projectBot.bot.botId,
              projectId: projectA,
              reason: "Revoke access",
            },
          });
          expect(revokeReceipt.outcome.kind).toBe("success");

          const revokedReject = yield* Effect.flip(
            main.send({
              requestId: RequestId.make("proj-main-send-revoked"),
              botId: projectBot.bot.botId,
              text: "Denied after revoke",
            }),
          );
          expect(revokedReject.reason).toBe("project_grant_required");
          expect(revokedReject.commandError).toEqual({ _tag: "permission_denied" });
          expect(pi.endpoint.requests.length).toBe(1);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(piTestServices)),
  );
});
