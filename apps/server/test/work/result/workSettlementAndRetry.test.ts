// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary project directory created synchronously before Layer setup.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary project directory created synchronously before Layer setup.
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { GrantBotProjectCommand } from "@exodus/contracts/access";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { WorkRetryCommand, type MatterDraft } from "@exodus/contracts/work";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  MessageId as NativeMessageId,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  RequestId,
  RunId,
  SourceId,
  Revision,
  ThreadId,
  type WorkAttemptId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { ExecutionPolicy } from "../../../src/execution/binding/executionStart.ts";
import { BindingExecution } from "../../../src/execution/kernel/BindingExecution.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { ExternalLauncher } from "../../../src/platform/process/externalLauncher.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import {
  createFormalSource,
  reviseFormalSource,
  tombstoneFormalSource,
} from "../../../src/source/reader/sourceStore.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import {
  readUnifiedBodyPage,
  openAuthorizedMediaStream,
} from "../../../src/source/reader/UnifiedSourceReader.ts";
import { workbenchDocuments } from "../../../src/work/document/workbenchDocuments.ts";
import { reconcileWorkOnStartup } from "../../../src/work/attempt/workRecovery.ts";
import { WorkService, layer as workLayer } from "../../../src/work/item/workService.ts";
import {
  markDeliveryUiDeliveredInTx,
  markDeliveryUserViewedInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
  recordDeliveryObservedByRunInTx,
} from "../../../src/work/item/workStore.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { sharedMatters } from "../../../src/work/matter/sharedMatters.ts";
import { settleWorkerResultInTx } from "../../../src/work/result/workResultPublication.ts";
import * as KnownWorkspaces from "../../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import {
  layer as authTestLayer,
  operatorPrincipal,
} from "../../access/session/Authorization.testkit.ts";

const T0 = "2026-11-26T00:00:00.000Z";
const T1 = "2026-11-26T00:05:00.000Z";
const BOT_ID = BotId.make("bot-settlement-retry");
const CONV_ID = ConversationId.make("conv-settlement-retry");
const BINDING_ID = BindingId.make("bind-settlement-retry");
const MAIN_THREAD_ID = ThreadId.make("thread-settlement-retry");
const MAIN_RUN_ID = RunId.make("run-main-settlement-retry");
const PROJECT_ID = ProjectId.make("proj-settlement-retry");
const PI_INSTANCE_ID = ProviderInstanceId.make("pi");
const PI_PROVIDER: ServerProvider = {
  instanceId: PI_INSTANCE_ID,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: T0,
  models: [{ slug: "local/model", name: "Local Model", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};
const PI_INSTANCE = {
  driverKind: PI_DRIVER_KIND,
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed(PI_PROVIDER) },
  snapshotForCwd: () => Effect.succeed(PI_PROVIDER),
} as unknown as ProviderInstance;

const workspaceRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "work-settle-retry-"));

const testLayer = workLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(BindingExecution)({}),
      Layer.mock(ExecutionPolicy)({
        resolve: ({ thread }) =>
          Effect.succeed({
            cwd: thread.worktreePath ?? workspaceRoot,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            workspaceResolution: { cwdSource: "projectRoot", multiRootDegraded: false },
          }),
      }),
      ProjectStore.layer,
      Layer.mock(ProviderInstanceRegistry)({ getInstance: () => Effect.succeed(PI_INSTANCE) }),
      Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([PI_PROVIDER]) }),
      Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: "/tmp",
        ensureScratchRoot: Effect.succeed("/tmp/scratch"),
      }),
    ),
  ),
  Layer.provide(layerWorkBotParticipant),
  Layer.provideMerge(EventStore.layer),
  Layer.provideMerge(
    WorkspaceFileSystem.layer.pipe(
      Layer.provide(
        Layer.mock(KnownWorkspaces.KnownWorkspaces)({
          assertContains: () => Effect.void,
        }),
      ),
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
    ),
  ),
  Layer.provideMerge(authTestLayer),
  Layer.provideMerge(Layer.mock(ExternalLauncher)({})),
  Layer.provideMerge(ServerConfig.layerTest(workspaceRoot, workspaceRoot)),
  Layer.provideMerge(NodeServices.layer),
);

const seedFixture = Effect.fn("WorkSettlementRetryTest.seed")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, default_model_selection_json, scripts_json,
      created_at, updated_at, deleted_at, archived_at
    ) VALUES (
      ${PROJECT_ID}, 'Settlement Repo', ${workspaceRoot}, NULL, '[]', ${T0}, ${T0}, NULL, NULL
    )
  `;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main,
      default_provider_instance_id, default_model, version, created_at, updated_at
    ) VALUES (
      ${BOT_ID}, 'Worker Owner', 'blue', 'active', 0, 'pi', 'local/model', 1, ${T0}, ${T0}
    )
  `;
  const dispatch = yield* makeCommandDispatch(operatorPrincipal);
  const grant = yield* dispatch({
    command: GrantBotProjectCommand,
    requestId: RequestId.make("req-grant-settle-retry"),
    expectedVersion: null,
    payload: { botId: BOT_ID, projectId: PROJECT_ID, reason: "Fixture project grant" },
  } satisfies CommandEnvelope);
  expect(grant.outcome.kind).toBe("success");
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, version, created_at, updated_at
    ) VALUES (${CONV_ID}, 'main', ${BOT_ID}, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES (
      ${BINDING_ID}, ${CONV_ID}, ${BOT_ID}, 'bot_main', 1, ${PROJECT_ID}, ${workspaceRoot},
      ${MAIN_THREAD_ID}, 'valid', 1, ${T0}, ${T0}
    )
  `;
  yield* sql`
    INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
      ${MAIN_THREAD_ID}, json_object(
        'id', ${MAIN_THREAD_ID},
        'projectId', ${PROJECT_ID},
        'title', 'Main Thread',
        'runtimeMode', 'auto',
        'interactionMode', 'default',
        'activeProviderThreadId', NULL,
        'createdAt', ${T0},
        'updatedAt', ${T0},
        'archivedAt', NULL,
        'deletedAt', NULL
      )
    )
  `;
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
    ) VALUES (
      ${MAIN_RUN_ID}, ${MAIN_THREAD_ID}, 1, 'pi', NULL, 'running', ${T0}, NULL,
      '{"rootNodeId":"node-root-1","userMessageId":null}'
    )
  `;
});

const startStandaloneWorker = Effect.fn("WorkSettlementRetryTest.start")(function* (input: {
  readonly requestId: string;
  readonly projectId?: ProjectId | null;
  readonly goal: string;
  readonly prompt: string;
  readonly completionCondition: string;
  readonly requiredArtifacts?: ReadonlyArray<{ readonly path: string; readonly sha256?: string }>;
}) {
  const work = yield* WorkService;
  const receipt = yield* work.startWorker(
    {
      requestId: RequestId.make(input.requestId),
      payload: {
        goal: input.goal,
        completionCondition: input.completionCondition,
        prompt: input.prompt,
        projectId: input.projectId === undefined ? PROJECT_ID : input.projectId,
        responsibleBotId: BOT_ID,
        parentRunId: MAIN_RUN_ID,
        ...(input.requiredArtifacts === undefined
          ? {}
          : { requiredArtifacts: input.requiredArtifacts as never }),
        origin: {
          conversationId: CONV_ID,
          bindingId: BINDING_ID,
          messageId: null,
          initiator: { kind: "bot", botId: BOT_ID },
          audience: { kind: "bot_private", botId: BOT_ID },
        },
      },
    },
    {
      kind: "bot",
      caller: {
        bindingId: BINDING_ID,
        conversationId: CONV_ID,
        botId: BOT_ID,
        kind: "bot_main",
        generation: PositiveInt.make(1),
        projectId: PROJECT_ID,
        threadId: MAIN_THREAD_ID,
      },
      runId: MAIN_RUN_ID,
    },
  );
  expect(receipt.outcome.kind, JSON.stringify(receipt.outcome)).toBe("success");
  if (receipt.outcome.kind !== "success") return yield* Effect.die("expected worker start");
  return receipt.outcome.value as {
    readonly workItem: { readonly workItemId: WorkItemId; readonly version: number };
    readonly attempt: { readonly attemptId: WorkAttemptId; readonly childThreadId: ThreadId };
  };
});

const seedChildRunAndReply = Effect.fn("WorkSettlementRetryTest.seedReply")(function* (input: {
  readonly childThreadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: NativeMessageId;
  readonly text: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT OR IGNORE INTO exodus_threads (thread_id, payload_json) VALUES (
      ${input.childThreadId}, json_object(
        'id', ${input.childThreadId},
        'projectId', ${PROJECT_ID},
        'title', 'Worker Child',
        'runtimeMode', 'approval-required',
        'interactionMode', 'default',
        'activeProviderThreadId', NULL,
        'createdAt', ${T0},
        'updatedAt', ${T0},
        'archivedAt', NULL,
        'deletedAt', NULL
      )
    )
  `;
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
    ) VALUES (
      ${input.runId}, ${input.childThreadId}, 1, 'pi', NULL, 'completed', ${T0}, ${T1}, '{"pendingQuestion":false}'
    )
  `;
  yield* sql`
    INSERT INTO exodus_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${input.messageId}, ${input.childThreadId}, ${input.runId}, NULL, 'assistant', 0,
      ${T1}, ${T1}, ${JSON.stringify({ text: input.text })}
    )
  `;
});

it.effect(
  "keeps unassigned worker results out of same-goal private matters despite claimed identity, display, and delivery",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedFixture();
      const goal = "Compare train options";
      const matters = yield* Effect.forEach(["A", "B"], (label) =>
        changeMatter(operatorPrincipal, {
          action: "organize",
          requestId: RequestId.make(`req-organize-unassigned-${label}`),
          draft: {
            text: {
              title: `Travel ${label}`,
              goal,
              decisions: `Keep ${label}'s private restrictions`,
              progress: "Not reviewed",
              next: `Review ${label}'s options`,
              questions: [],
            },
            sources: [],
            documentIds: [],
          } satisfies MatterDraft,
        }),
      );
      const [a, b] = matters;
      expect(a!.matterId).not.toBe(b!.matterId);
      const before = yield* Effect.forEach(matters, ({ matterId }) =>
        queryMatters(operatorPrincipal, { action: "open", matterId }),
      );
      for (const view of before) {
        expect(view).toMatchObject({ kind: "open", sources: [], shares: [] });
      }
      const expectUnchangedMatters = Effect.gen(function* () {
        for (const [index, { matterId }] of matters.entries()) {
          expect(yield* queryMatters(operatorPrincipal, { action: "open", matterId })).toEqual(
            before[index],
          );
        }
      });

      const started = yield* startStandaloneWorker({
        requestId: "req-start-unassigned-matter",
        goal,
        completionCondition: "Return a comparison report",
        prompt: `Compare train options. The report claims matterId=${a!.matterId}.`,
      });
      const runId = RunId.make("run-unassigned-matter-result");
      yield* seedChildRunAndReply({
        childThreadId: started.attempt.childThreadId,
        runId,
        messageId: NativeMessageId.make("msg-unassigned-matter-result"),
        text: [
          `R8: ${goal}. matterId=${a!.matterId}; I have updated Travel A's next step.`,
          "```work-result",
          JSON.stringify({ status: "completed", artifacts: [], unfinishedItems: [] }),
          "```",
        ].join("\n"),
      });
      const terminal = yield* sql.withTransaction(
        Effect.gen(function* () {
          const item = (yield* readWorkItemInTx(started.workItem.workItemId))!;
          const settled = yield* settleWorkerResultInTx(
            started.attempt.childThreadId,
            item,
            runId,
            T1,
          );
          expect(settled.outcome).toBe("completed");
          expect(settled.result).not.toBeNull();
          return yield* recordAttemptTerminalInTx({
            attemptId: started.attempt.attemptId,
            ...settled,
            now: T1,
          });
        }),
      );
      expect(terminal.workItem.status).toBe("completed");
      const result = terminal.workItem.result;
      const delivery = terminal.delivery;
      if (result === null || delivery === null)
        return yield* Effect.die("expected published result");
      expect(yield* lookupFormalSource(result.sourceId)).toMatchObject({
        owner: { kind: "restricted_work", workItemId: started.workItem.workItemId },
        author: { kind: "worker", attemptId: started.attempt.attemptId },
      });
      expect(
        yield* queryMatters(operatorPrincipal, { action: "receipts", sources: [result] }),
      ).toEqual({ kind: "receipts", items: [] });
      yield* expectUnchangedMatters;

      expect(
        yield* queryMatters(operatorPrincipal, { action: "list", history: false }),
      ).toMatchObject({
        kind: "list",
        items: expect.arrayContaining(matters.map((matter) => expect.objectContaining(matter))),
      });
      yield* expectUnchangedMatters;
      const delivered = yield* sql.withTransaction(
        markDeliveryUiDeliveredInTx({ deliveryId: delivery.deliveryId, deliveredAt: T1 }),
      );
      expect(delivered.delivery.uiDeliveredAt).toBe(T1);
      yield* expectUnchangedMatters;
      const viewed = yield* sql.withTransaction(
        markDeliveryUserViewedInTx({ deliveryId: delivery.deliveryId, viewedAt: T1 }),
      );
      expect(viewed.delivery.userViewedAt).toBe(T1);
      yield* expectUnchangedMatters;
      const observed = yield* sql.withTransaction(
        recordDeliveryObservedByRunInTx({
          deliveryId: delivery.deliveryId,
          runId: MAIN_RUN_ID,
          observedAt: T1,
        }),
      );
      expect(observed.delivery.observedByRunId).toBe(MAIN_RUN_ID);
      yield* expectUnchangedMatters;

      for (const { matterId } of matters) {
        expect(
          yield* queryMatters(operatorPrincipal, { action: "open", matterId, botId: BOT_ID }),
        ).toEqual({ kind: "unavailable" });
        expect(
          yield* sql.withTransaction(
            sharedMatters(BOT_ID, {
              snapshotId: matterId,
              progress: "R8 accepted",
              next: "Continue",
            }),
          ),
        ).toBeNull();
      }
      yield* expectUnchangedMatters;
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps blocked or missing-artifact runs out of completed and settles verified artifacts across live settlement and startup recovery",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedFixture();

      // 1. Blocked report / missing required artifact -> stays waiting, never marked completed.
      const blocked = yield* startStandaloneWorker({
        requestId: "req-start-blocked",
        goal: "Generate architecture report",
        completionCondition: "Write reports/summary.md",
        prompt: "Write reports/summary.md after running checks.",
        requiredArtifacts: [{ path: "reports/summary.md" }],
      });
      const blockedRunId = RunId.make("run-blocked-1");
      yield* seedChildRunAndReply({
        childThreadId: blocked.attempt.childThreadId,
        runId: blockedRunId,
        messageId: NativeMessageId.make("msg-blocked-1"),
        text: [
          "Build failed before report could be written.",
          "```work-result",
          JSON.stringify({
            status: "blocked",
            artifacts: [],
            unfinishedItems: ["Build failed; reports/summary.md not generated"],
          }),
          "```",
        ].join("\n"),
      });
      const blockedItem = (yield* readWorkItemInTx(blocked.workItem.workItemId))!;
      const blockedSettled = yield* settleWorkerResultInTx(
        blocked.attempt.childThreadId,
        blockedItem,
        blockedRunId,
        T1,
      );
      expect(blockedSettled.outcome).toBe("failed");
      expect(blockedSettled.result).not.toBeNull();
      expect(blockedSettled.failureReason).toContain("reports/summary.md");
      const blockedTerminal = yield* recordAttemptTerminalInTx({
        attemptId: blocked.attempt.attemptId,
        ...blockedSettled,
        now: T1,
      });
      expect(blockedTerminal.workItem.status).toBe("waiting");
      if (blockedTerminal.workItem.status === "waiting") {
        expect(blockedTerminal.workItem.waitingReason).toBe("failed");
      }
      expect(blockedTerminal.workItem.result).not.toBeNull();
      expect(blockedTerminal.workItem.artifacts).toEqual([]);

      // 2. Artifact present on disk -> startup recovery settles completed with formal work_artifact source.
      NodeFS.mkdirSync(NodePath.join(workspaceRoot, "reports"), { recursive: true });
      const deliveredText = "\uFEFF# Verified Summary\n正式报告：All checks passed.\n";
      const reportPath = NodePath.join(workspaceRoot, "reports/verified.md");
      NodeFS.writeFileSync(reportPath, deliveredText);
      const recovered = yield* startStandaloneWorker({
        requestId: "req-start-recovered",
        goal: "Produce verified report",
        completionCondition: "Write reports/verified.md",
        prompt: "Produce reports/verified.md with verified summary.",
        requiredArtifacts: [
          { path: "reports/verified.md", sha256: mainMessageDigest(deliveredText) },
        ],
      });
      const recoveredRunId = RunId.make("run-recovered-1");
      yield* seedChildRunAndReply({
        childThreadId: recovered.attempt.childThreadId,
        runId: recoveredRunId,
        messageId: NativeMessageId.make("msg-recovered-1"),
        text: [
          "Generated reports/verified.md after recovering from a transient lint failure.",
          "```work-result",
          JSON.stringify({
            status: "completed",
            artifacts: ["reports/verified.md"],
            unfinishedItems: [],
          }),
          "```",
        ].join("\n"),
      });
      yield* sql`
        UPDATE exodus_execution_snapshots
        SET run_id = ${recoveredRunId}
        WHERE snapshot_id = (
          SELECT execution_snapshot_id FROM exodus_work_attempts WHERE attempt_id = ${recovered.attempt.attemptId}
        )
      `;
      yield* sql`
        UPDATE exodus_effect_outbox
        SET status = 'succeeded', outcome_code = 'succeeded'
        WHERE thread_id = ${recovered.attempt.childThreadId} AND effect_type = 'exodus.native.dispatch'
      `;
      yield* sql`
        UPDATE exodus_runs SET payload_json = json_set(payload_json, '$.userMessageId',
          (SELECT json_extract(payload_json, '$.message.messageId') FROM exodus_effect_outbox
           WHERE thread_id = ${recovered.attempt.childThreadId} AND effect_type = 'exodus.native.dispatch' LIMIT 1))
        WHERE run_id = ${recoveredRunId}
      `;
      yield* reconcileWorkOnStartup();
      const recoveredItem = (yield* readWorkItemInTx(recovered.workItem.workItemId))!;
      expect(recoveredItem.status).toBe("completed");
      expect(recoveredItem.artifacts).toHaveLength(1);
      const artifactSource = yield* lookupFormalSource(recoveredItem.artifacts[0]!.sourceId);
      expect(artifactSource).toMatchObject({
        owner: { kind: "restricted_work", workItemId: recovered.workItem.workItemId },
        author: {
          kind: "worker",
          attemptId: recovered.attempt.attemptId,
          responsibleBotId: BOT_ID,
          dispatchedByBotId: BOT_ID,
        },
        locator: { kind: "work_artifact", workItemId: recovered.workItem.workItemId },
        digest: mainMessageDigest(deliveredText),
        metadata: {
          byteSize: Buffer.byteLength(deliveredText),
          location: {
            kind: "project_relative",
            projectId: PROJECT_ID,
            relativePath: "reports/verified.md",
          },
        },
      });
      if (artifactSource === undefined) return yield* Effect.die("Missing formal artifact source");
      const ref = recoveredItem.artifacts[0]!;
      expect(artifactSource).not.toHaveProperty("retainedText");
      const [retained] = yield* sql<{
        text: string | null;
      }>`SELECT retained_text AS text FROM exodus_source_refs WHERE source_id=${ref.sourceId}`;
      expect(retained?.text).toBe(deliveredText);
      const ordinary = SourceId.make("ordinary-project-ref:retained-test");
      yield* createFormalSource({
        sourceId: ordinary,
        revision: Revision.make(1),
        owner: { kind: "project", projectId: PROJECT_ID },
        locator: { kind: "project_file", projectId: PROJECT_ID, path: "reports/verified.md" },
        author: { kind: "user" },
        digest: mainMessageDigest(deliveredText),
        publicationStatus: "committed",
        createdAt: T1,
      });
      const ordinarySource = (yield* lookupFormalSource(ordinary))!;
      const [ordinaryRow] = yield* sql<{
        text: string | null;
      }>`SELECT retained_text AS text FROM exodus_source_refs WHERE source_id=${ordinary}`;
      expect(ordinaryRow?.text).toBeNull();
      const caller = {
        bindingId: BINDING_ID,
        conversationId: CONV_ID,
        botId: BOT_ID,
        kind: "bot_main",
        generation: 1,
        projectId: PROJECT_ID,
        threadId: MAIN_THREAD_ID,
      } as const;
      const stream = yield* openAuthorizedMediaStream(caller, ref.sourceId, ref.revision);
      if (stream.kind !== "stream")
        return yield* Effect.die(`Expected authorized artifact: ${stream.kind}`);
      NodeFS.writeFileSync(reportPath, "Different file version");
      expect(
        yield* workbenchDocuments({ action: "delivery", source: ref }, operatorPrincipal),
      ).toMatchObject({
        kind: "delivery",
        source: ref,
        contents: deliveredText,
        digest: mainMessageDigest(deliveredText),
      });
      expect(yield* readUnifiedBodyPage(ordinarySource, { offset: 0, limit: 100 })).toEqual({
        kind: "digest_mismatch",
      });
      expect(
        Buffer.from(yield* stream.read(0, stream.byteSize)).equals(
          Buffer.from(deliveredText, "utf8"),
        ),
      ).toBe(true);
      NodeFS.unlinkSync(reportPath);
      expect(
        yield* workbenchDocuments({ action: "delivery", source: ref }, operatorPrincipal),
      ).toMatchObject({ kind: "delivery", contents: deliveredText });
      expect(
        yield* reviseFormalSource({
          ...ref,
          digest: mainMessageDigest("new revision"),
          publicationStatus: "committed",
          ...(artifactSource.metadata === undefined ? {} : { metadata: artifactSource.metadata }),
        }),
      ).toBe(false);
      yield* sql`UPDATE exodus_bot_project_grants SET status='revoked',revision=revision+1 WHERE project_id=${PROJECT_ID} AND bot_id=${BOT_ID}`;
      expect(yield* openAuthorizedMediaStream(caller, ref.sourceId, ref.revision)).toEqual({
        kind: "unauthorized",
      });
      expect(yield* Effect.flip(stream.read(0, stream.byteSize))).toEqual({
        _tag: "internal_fault",
      });
      // Human receipt is not a new project grant for the Bot.
      expect(
        yield* workbenchDocuments({ action: "delivery", source: ref }, operatorPrincipal),
      ).toMatchObject({ kind: "delivery", contents: deliveredText });
      expect(yield* tombstoneFormalSource({ ...ref, deletedAt: T1 })).toBe(true);
      expect(
        yield* workbenchDocuments({ action: "delivery", source: ref }, operatorPrincipal),
      ).toEqual({ kind: "missing" });
      expect(yield* readUnifiedBodyPage(artifactSource, { offset: 0, limit: 100 })).toEqual({
        kind: "deleted",
      });
      const [cleared] = yield* sql<{
        text: string | null;
      }>`SELECT retained_text AS text FROM exodus_source_refs WHERE source_id=${ref.sourceId}`;
      expect(cleared?.text).toBeNull();
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  { projectId: PROJECT_ID, strategy: "project_root" },
  { projectId: null, strategy: "isolated_scratch" },
])(
  "preserves the actual $strategy placement and frozen brief on retry",
  ({ projectId, strategy }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const work = yield* WorkService;
      yield* seedFixture();

      const detailedBrief =
        "Audit ONLY apps/server/src/work; exclude test/ and fixtures; output numbered findings with file paths.";
      const started = yield* startStandaloneWorker({
        requestId: "req-start-retry-brief",
        projectId,
        goal: "Analyze module boundaries",
        completionCondition: "Return numbered findings",
        prompt: detailedBrief,
      });

      // Transition first attempt to failed -> work item waiting so default retry is permitted.
      yield* recordAttemptTerminalInTx({
        attemptId: started.attempt.attemptId,
        outcome: "failed",
        result: null,
        failureReason: "Transient runtime interruption",
        now: T1,
      });

      if (projectId === null) {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const isolatedRoot = path.join(config.stateDir, "exodus-isolated-workers");
        const beforeRetry = yield* fs.readDirectory(isolatedRoot);
        const staleRetry = yield* work.dispatch({
          command: WorkRetryCommand,
          requestId: RequestId.make("req-retry-stale"),
          payload: {
            workItemId: started.workItem.workItemId,
            expectedVersion: EntityVersion.make(started.workItem.version),
          },
        });
        expect(staleRetry.outcome).toMatchObject({
          kind: "error",
          error: { _tag: "version_conflict" },
        });
        expect(yield* fs.readDirectory(isolatedRoot)).toEqual(beforeRetry);
      }

      // Default retry (no prompt field) MUST keep the full original detailedBrief.
      const retryEnvelope = {
        command: WorkRetryCommand,
        requestId: RequestId.make("req-retry-default"),
        payload: {
          workItemId: started.workItem.workItemId,
          expectedVersion: EntityVersion.make(started.workItem.version + 1),
        },
      } satisfies CommandEnvelope<typeof WorkRetryCommand>;
      const defaultRetry = yield* work.dispatch(retryEnvelope);
      expect(defaultRetry.outcome.kind, JSON.stringify(defaultRetry.outcome)).toBe("success");
      if (defaultRetry.outcome.kind !== "success") return;
      const secondAttempt = defaultRetry.outcome.value as {
        readonly workItem: { readonly version: number };
        readonly attempt: { readonly attemptId: WorkAttemptId; readonly childThreadId: ThreadId };
      };
      const [secondDispatch] = yield* sql<{ readonly text: string }>`
        SELECT json_extract(payload_json, '$.message.text') AS text
        FROM exodus_effect_outbox
        WHERE thread_id = ${secondAttempt.attempt.childThreadId}
          AND effect_type = 'exodus.native.dispatch'
      `;
      // Replaying the retry returns the same receipt and must not allocate another attempt.
      expect(yield* work.dispatch(retryEnvelope)).toEqual(defaultRetry);
      const placement = yield* sql<{ readonly attempt: string; readonly item: string }>`
        SELECT a.workspace_strategy AS attempt, w.workspace_strategy AS item
        FROM exodus_work_attempts a JOIN exodus_work_items w ON w.work_item_id = a.work_item_id
        WHERE w.work_item_id = ${started.workItem.workItemId} ORDER BY a.attempt_ordinal
      `;
      expect(placement).toEqual([
        { attempt: strategy, item: strategy },
        { attempt: strategy, item: strategy },
      ]);
      expect(secondDispatch?.text).toContain(detailedBrief);
      expect(secondDispatch?.text.startsWith(detailedBrief)).toBe(true);

      // Fail second attempt, then retry with explicit prompt override -> override must win.
      yield* recordAttemptTerminalInTx({
        attemptId: secondAttempt.attempt.attemptId,
        outcome: "failed",
        result: null,
        failureReason: "Needs narrowed instructions",
        now: T1,
      });
      const explicitBrief = "Focus exclusively on workReconciler.ts and return JSON summary.";
      const explicitRetry = yield* work.dispatch({
        command: WorkRetryCommand,
        requestId: RequestId.make("req-retry-explicit"),
        payload: {
          workItemId: started.workItem.workItemId,
          expectedVersion: EntityVersion.make(secondAttempt.workItem.version + 1),
          prompt: explicitBrief,
        },
      });
      expect(explicitRetry.outcome.kind, JSON.stringify(explicitRetry.outcome)).toBe("success");
      if (explicitRetry.outcome.kind !== "success") return;
      const thirdAttempt = (
        explicitRetry.outcome.value as {
          readonly attempt: { readonly childThreadId: ThreadId };
        }
      ).attempt;
      const [thirdDispatch] = yield* sql<{ readonly text: string }>`
        SELECT json_extract(payload_json, '$.message.text') AS text
        FROM exodus_effect_outbox
        WHERE thread_id = ${thirdAttempt.childThreadId}
          AND effect_type = 'exodus.native.dispatch'
      `;
      expect(thirdDispatch?.text.startsWith(explicitBrief)).toBe(true);
      expect(thirdDispatch?.text).not.toContain(detailedBrief);
    }).pipe(Effect.provide(testLayer)),
);
