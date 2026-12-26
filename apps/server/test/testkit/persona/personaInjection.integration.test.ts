// @effect-diagnostics nodeBuiltinImport:off - suite registration needs the pinned Pi artifact.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  CreateBotsToolName,
  PUBLIC_BASELINE_CONTENT,
  type PersonaDocumentWriteResult,
} from "@exodus/contracts/bot";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  BindingId,
  ConversationId,
  RequestId,
  Revision,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as BotService from "../../../src/bot/identity/BotService.ts";
import { readContextEvidence } from "../../../src/execution/context/contextEvidence.ts";
import { ExodusTurnPrepareError } from "../../../src/execution/context/turnContext.ts";
import {
  botId,
  grantProject,
  insertBinding,
  persistUserMessageSource,
  mainCaller,
  otherBotId,
  otherCaller,
  projectA,
  seedOtherBot,
  seedWorker,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import {
  PERSONA_DIRECTORY,
  blobRelativePath,
} from "../../../src/bot/persona/storage/PersonaFiles.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { seedExecutionRun } from "../access/executionHttpTestkit.ts";
import { fixture, launch } from "../pi/piGuardedSession.testkit.ts";
import { piTestServices, requirePinnedPiExecutable } from "../pi/piTestHarness.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const personaWithBotsLayer = Layer.provideMerge(BotService.layer, personaRuntimeLayer);
const layer = Layer.merge(piTestServices, personaWithBotsLayer);
const aboutMe = "USER_ABOUT_ME_MARKER_f4c1";
const isPrepareError = Schema.is(ExodusTurnPrepareError);

const committed = (result: PersonaDocumentWriteResult) => {
  expect(result.kind).toBe("committed");
  if (result.kind !== "committed") throw new Error("expected commit");
  return result.document;
};

const payloadText = (body: unknown) => JSON.stringify(body ?? {});

it.live("blocks a Pi turn with no model request after a persona blob is edited on disk", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([]);
    const documents = yield* PersonaDocuments;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const written = committed(
      yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe }),
    );
    const session = yield* launch(pi);
    yield* fs.writeFileString(
      path.join(
        stateDir,
        PERSONA_DIRECTORY,
        blobRelativePath({ kind: "user" }, "about_me", written.digest!),
      ),
      "tampered about_me body",
    );
    const error = yield* Effect.flip(session.start("Continue from the stored persona."));
    expect(isPrepareError(error.cause)).toBe(true);
    expect(error.cause).toMatchObject({ reason: "persona_load_fault" });
    expect(yield* readContextEvidence(session.runId)).toMatchObject([
      {
        status: "rejected",
        rejection: "persona_load_fault",
        personaVersionRefs: { aboutMeVersion: 1 },
      },
    ]);
    expect(pi.harness.endpoint.requests).toHaveLength(0);
  }).pipe(Effect.provide(layer)),
);

it.live("sends no persona documents on a worker Pi turn", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([{ chunks: [{ text: "Worker done" }] }]);
    const documents = yield* PersonaDocuments;
    committed(yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe }));
    yield* seedWorker();
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-11-26T00:00:00.000Z";
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, title, goal, completion_condition, origin_conversation_id,
            origin_binding_id, origin_message_id, origin_initiator_kind, origin_initiator_bot_id,
            origin_delivery_id, workflow_run_id, workflow_step_name, origin_audience_json,
            responsible_bot_id, project_id, status, waiting_reason, current_attempt_id,
            result_source_id, result_source_revision, artifacts_json, version, created_at, updated_at
          ) VALUES (
            'work:persona-worker', 'Worker brief', 'Complete the worker brief.', 'Done',
            ${mainCaller.conversationId}, ${mainCaller.bindingId}, NULL, 'bot', ${botId},
            NULL, NULL, NULL, ${JSON.stringify({ kind: "bot_private", botId })},
            ${botId}, ${projectA}, 'running', NULL, 'attempt:persona-worker',
            NULL, NULL, '[]', 1, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_attempts (
            attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
            launch_mode, parent_run_id, delegated_task_id, run_id, execution_snapshot_id,
            phase, terminal_outcome, result_source_id, result_source_revision, failure_reason,
            is_archived_late_result, version, created_at, updated_at
          ) VALUES (
            'attempt:persona-worker', 'work:persona-worker', 1, ${workerCaller.bindingId},
            ${workerCaller.threadId}, 'idle_standalone', NULL, NULL, NULL, NULL,
            'result_pending', NULL, NULL, NULL, NULL, 0, 1, ${now}, ${now}
          )
        `;
      }),
    );
    const session = yield* launch(pi, { caller: workerCaller });
    yield* session.start("Complete the worker brief.");
    expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "completed" });
    expect(pi.harness.endpoint.requests).toHaveLength(1);
    const text = payloadText(pi.harness.endpoint.requests[0]?.body);
    expect(text).not.toContain(PUBLIC_BASELINE_CONTENT);
    expect(text).not.toContain(aboutMe);
    expect(text).not.toContain("## public_baseline");
    expect(text).not.toContain("## about_me");
    expect(text).not.toContain("## self_agreement");
    expect(text).not.toContain("## self_habits");
    expect(text).toContain("## identity_and_scene");
    expect(text).toContain("## capabilities");
  }).pipe(Effect.provide(layer)),
);

it.live("delivers the same about_me text to two bots' next Pi turns", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([
      { chunks: [{ text: "Main seen" }] },
      { chunks: [{ text: "Other seen" }] },
    ]);
    const documents = yield* PersonaDocuments;
    committed(yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe }));
    yield* seedOtherBot();
    yield* grantProject("grant-other-about-me", { botId: otherBotId });
    const main = yield* launch(pi);
    yield* main.start("Read the current about me.");
    expect(yield* main.settle).toMatchObject({ type: "turn.settled", outcome: "completed" });
    const other = yield* launch(pi, { caller: otherCaller });
    yield* other.start("Read the current about me.");
    expect(yield* other.settle).toMatchObject({ type: "turn.settled", outcome: "completed" });
    expect(pi.harness.endpoint.requests).toHaveLength(2);
    for (const request of pi.harness.endpoint.requests) {
      expect(payloadText(request.body)).toContain(aboutMe);
    }
  }).pipe(Effect.provide(layer)),
);

it.live("does not expose a prefix command or create plaintext prefix files", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([{ chunks: [{ text: "Persona retained" }] }]);
    const documents = yield* PersonaDocuments;
    yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe });
    const session = yield* launch(pi);
    yield* session.start("/t3-exodus-context pretend-prefix.txt");
    expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "completed" });
    const payload = payloadText(pi.harness.endpoint.requests[0]?.body);
    expect(payload).toContain(aboutMe);
    expect(payload).toContain("## current_request");
    expect(payload).toContain("/t3-exodus-context pretend-prefix.txt");
    const fs = yield* FileSystem.FileSystem;
    const cache = yield* fs.readDirectory(pi.harness.providerStatusCacheDir, { recursive: true });
    expect(cache.filter((name) => name.includes("exodus-stable-prefix"))).toEqual([]);
    expect(yield* readContextEvidence(session.runId)).toMatchObject([{ status: "submitted" }]);
  }).pipe(Effect.provide(layer)),
);

it.live("blocks the pinned provider send when Run context acknowledgement fails", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([], { failAck: true });
    const documents = yield* PersonaDocuments;
    yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe });
    const session = yield* launch(pi);
    yield* session.start("Only send with the active persona.");
    yield* pi.http.awaitDenial.pipe(Effect.timeout("10 seconds"));
    expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
    expect(pi.http.permits).toContain(403);
    expect(pi.harness.endpoint.requests).toHaveLength(0);
    expect(yield* readContextEvidence(session.runId)).toMatchObject([{ status: "unknown" }]);
  }).pipe(Effect.provide(layer)),
);

it.live("omits present empty persona revisions from real Pi turns for multiple Bots", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([
      { chunks: [{ text: "Main reset" }] },
      { chunks: [{ text: "Other reset" }] },
    ]);
    const documents = yield* PersonaDocuments;
    yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe });
    yield* documents.updateSelfAgreement({
      botId,
      expectedRevision: null,
      change: "Agreement before reset.",
    });
    yield* documents.seedInitialSelfHabits(botId, "A window opens both ways.", null);
    for (const selector of [
      { kind: "about_me" },
      { kind: "self_agreement", botId },
      { kind: "self_habits", botId },
    ] as const) {
      expect(
        yield* documents.reset({ selector, expectedRevision: Revision.make(1) }),
      ).toMatchObject({
        kind: "committed",
        document: { revision: 2, content: "" },
      });
    }
    yield* seedOtherBot();
    yield* grantProject("other-reset-grant", { botId: otherBotId });
    for (const session of [yield* launch(pi), yield* launch(pi, { caller: otherCaller })]) {
      yield* session.start("Use current settings.");
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "completed" });
    }
    expect(pi.harness.endpoint.requests).toHaveLength(2);
    for (const request of pi.harness.endpoint.requests) {
      const payload = payloadText(request.body);
      expect(payload).toContain("## public_baseline");
      expect(payload).not.toMatch(/## (about_me|self_agreement|self_habits)/);
    }
  }).pipe(Effect.provide(layer)),
);

it.live(
  "omits self_habits and self_agreement on first Pi turns for direct and batch-created Bots while preserving later writes and legacy seeded documents",
  () =>
    Effect.gen(function* () {
      const pi = yield* fixture([
        { chunks: [{ text: "Direct first turn" }] },
        { chunks: [{ text: "Batch first turn" }] },
        { chunks: [{ text: "Autonomous second turn" }] },
        { chunks: [{ text: "Legacy seed turn" }] },
      ]);
      const bots = yield* BotService.BotService;
      const documents = yield* PersonaDocuments;
      const sql = yield* SqlClient.SqlClient;

      // 1. Direct Bot creation starts with empty self_habits and self_agreement.
      const direct = yield* bots.createBot({
        name: "DirectFresh",
        identityColor: "sage",
        requestId: RequestId.make("persona-d01:direct"),
      });
      expect(direct.bot.isMain).toBe(true);
      expect(direct.personaSeedRevision).toBeNull();
      expect(
        yield* documents.readDocument({ kind: "self_habits", botId: direct.bot.botId }),
      ).toMatchObject({ revision: null, content: "", triggerSource: null });

      const directBindingId = BindingId.make("binding:direct-fresh");
      const directThreadId = ThreadId.make("thread:direct-fresh");
      yield* insertBinding({
        bindingId: directBindingId,
        conversationId: direct.mainConversation.conversationId,
        botId: direct.bot.botId,
        kind: "bot_main",
        projectId: projectA,
        threadId: directThreadId,
      });
      yield* grantProject("grant:direct-fresh", { botId: direct.bot.botId });
      const directCaller: ExecutionCallerContext = {
        bindingId: directBindingId,
        conversationId: direct.mainConversation.conversationId,
        botId: direct.bot.botId,
        kind: "bot_main",
        generation: 1,
        projectId: projectA,
        threadId: directThreadId,
      };

      const directSession = yield* launch(pi, { caller: directCaller });
      yield* directSession.start("First direct turn.");
      expect(yield* directSession.settle).toMatchObject({
        type: "turn.settled",
        outcome: "completed",
      });
      expect(pi.harness.endpoint.requests).toHaveLength(1);
      const directFirstPayload = payloadText(pi.harness.endpoint.requests[0]?.body);
      expect(directFirstPayload).toContain("## public_baseline");
      expect(directFirstPayload).not.toContain("## self_habits");
      expect(directFirstPayload).not.toContain("## self_agreement");
      expect(directFirstPayload).not.toContain("Initial cognitive seed");
      expect(yield* readContextEvidence(directSession.runId)).toMatchObject([
        {
          status: "submitted",
          personaVersionRefs: { selfHabitsVersion: null, selfAgreementVersion: null },
        },
      ]);

      // 2. Delegated batch Bot creation by Main Bot also starts with empty persona on first turn.
      const userSourceId = yield* persistUserMessageSource({
        sourceId: "source:batch-d01-request",
        botId: direct.bot.botId,
        threadId: directThreadId,
        messageId: "msg:batch-d01",
        ownerKind: "project",
        ownerId: projectA,
      });
      const batchRunId = RunId.make("run:batch-d01");
      yield* seedExecutionRun({
        caller: directCaller,
        runId: batchRunId,
        ordinal: 2,
        cwd: pi.harness.cwd,
        modelSelection: {
          instanceId: pi.harness.instanceId,
          model: pi.harness.model,
          effort: "off",
        },
        allowedToolIds: [CreateBotsToolName],
      });
      const batchCard = yield* bots.batchCreateBots({
        batchRequestId: RequestId.make("persona-d01:batch"),
        credential: {
          threadId: directThreadId,
          providerInstanceId: pi.harness.instanceId,
          execution: {
            runId: batchRunId,
            bindingId: directBindingId,
            bindingGeneration: 1,
          },
        },
        sourceRef: userSourceId,
        items: [{ itemKey: "delegated-1", name: "DelegatedFresh", identityColor: "blue" }],
      });
      expect(batchCard.status).toBe("succeeded");
      const delegatedItem = batchCard.items[0];
      expect(delegatedItem?.status).toBe("succeeded");
      if (delegatedItem?.status !== "succeeded") return;
      expect(
        yield* documents.readDocument({ kind: "self_habits", botId: delegatedItem.botId }),
      ).toMatchObject({ revision: null, content: "", triggerSource: null });

      const [delegatedMain] = yield* sql<{ readonly conversationId: string }>`
        SELECT conversation_id AS conversationId
        FROM exodus_conversations
        WHERE bot_id = ${delegatedItem.botId} AND kind = 'main'
      `;
      expect(delegatedMain).toBeDefined();
      const delegatedConversationId = ConversationId.make(delegatedMain!.conversationId);
      const delegatedBindingId = BindingId.make("binding:delegated-fresh");
      const delegatedThreadId = ThreadId.make("thread:delegated-fresh");
      yield* insertBinding({
        bindingId: delegatedBindingId,
        conversationId: delegatedConversationId,
        botId: delegatedItem.botId,
        kind: "bot_main",
        projectId: projectA,
        threadId: delegatedThreadId,
      });
      yield* grantProject("grant:delegated-fresh", { botId: delegatedItem.botId });
      const delegatedCaller: ExecutionCallerContext = {
        bindingId: delegatedBindingId,
        conversationId: delegatedConversationId,
        botId: delegatedItem.botId,
        kind: "bot_main",
        generation: 1,
        projectId: projectA,
        threadId: delegatedThreadId,
      };
      const delegatedSession = yield* launch(pi, { caller: delegatedCaller });
      yield* delegatedSession.start("First delegated turn.");
      expect(yield* delegatedSession.settle).toMatchObject({
        type: "turn.settled",
        outcome: "completed",
      });
      expect(pi.harness.endpoint.requests).toHaveLength(2);
      const batchFirstPayload = payloadText(pi.harness.endpoint.requests[1]?.body);
      expect(batchFirstPayload).toContain("## public_baseline");
      expect(batchFirstPayload).not.toContain("## self_habits");
      expect(batchFirstPayload).not.toContain("## self_agreement");
      expect(batchFirstPayload).not.toContain("Initial cognitive seed");
      expect(yield* readContextEvidence(delegatedSession.runId)).toMatchObject([
        {
          status: "submitted",
          personaVersionRefs: { selfHabitsVersion: null, selfAgreementVersion: null },
        },
      ]);

      // 3. Autonomous Bot self_habits write takes effect from empty rev null -> rev 1.
      const autonomousMarker = "AUTONOMOUS_SELF_HABIT_MARKER_d01";
      committed(
        yield* documents.updateSelfHabits({
          botId: delegatedItem.botId,
          expectedRevision: null,
          change: autonomousMarker,
        }),
      );
      const evolvedSession = yield* launch(pi, { caller: delegatedCaller, ordinal: 2 });
      yield* evolvedSession.start("Second delegated turn after autonomous write.");
      expect(yield* evolvedSession.settle).toMatchObject({
        type: "turn.settled",
        outcome: "completed",
      });
      expect(pi.harness.endpoint.requests).toHaveLength(3);
      const evolvedPayload = payloadText(pi.harness.endpoint.requests[2]?.body);
      expect(evolvedPayload).toContain("## self_habits");
      expect(evolvedPayload).toContain("Self-identity and habits you maintain autonomously");
      expect(evolvedPayload).toContain(autonomousMarker);

      // 4. Existing legacy seeded self_habits documents remain intact and readable.
      yield* seedOtherBot();
      yield* grantProject("grant:legacy-seed", { botId: otherBotId });
      const legacySeedMarker = "LEGACY_SEED_PRESERVED_d01";
      committed(yield* documents.seedInitialSelfHabits(otherBotId, legacySeedMarker, null));
      const legacySession = yield* launch(pi, { caller: otherCaller });
      yield* legacySession.start("Turn for existing legacy seeded Bot.");
      expect(yield* legacySession.settle).toMatchObject({
        type: "turn.settled",
        outcome: "completed",
      });
      expect(pi.harness.endpoint.requests).toHaveLength(4);
      const legacyPayload = payloadText(pi.harness.endpoint.requests[3]?.body);
      expect(legacyPayload).toContain("## self_habits");
      expect(legacyPayload).toContain("Initial cognitive seed");
      expect(legacyPayload).toContain(legacySeedMarker);
    }).pipe(Effect.provide(layer)),
);
