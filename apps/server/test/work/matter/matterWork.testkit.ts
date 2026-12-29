import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";
import { MainSendCommand, type MainSendResult } from "@exodus/contracts/conversation";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  BotId,
  ConversationId,
  ProviderInstanceId,
  RequestId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import type {
  MatterChangeResult,
  MatterDraft,
  StartWorkerPayload,
  WorkAttempt,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";
import {
  ExodusRuntimeAdapter,
  layer as mainLayer,
} from "../../../src/conversation/main/ExodusRuntimeAdapter.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { ExecutionPolicy } from "../../../src/execution/binding/executionStart.ts";
import { BindingExecution } from "../../../src/execution/kernel/BindingExecution.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import {
  WorkService,
  layer as workLayer,
  type StartWorkerReceipt,
} from "../../../src/work/item/workService.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { documentFiles } from "../document/documentFiles.testkit.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { layer as projectLayer } from "../../../src/workspace/project/store/ProjectStore.ts";
import {
  insertBot,
  insertConversation,
  layerWithManagedFolders,
  operatorPrincipal,
} from "../../access/session/Authorization.testkit.ts";

export { operatorPrincipal as principal };
export const botId = BotId.make("bot:matter-work");
const conversationId = ConversationId.make("conversation:matter-work");
export const now = "2026-12-01T00:00:00.000Z";
const instanceId = ProviderInstanceId.make("pi-matter-work");
const provider: ServerProvider = {
  instanceId,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: now,
  models: [{ slug: "local/model", name: "Local fixture", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};

export const draft = {
  text: {
    title: "Private matter A",
    goal: "Private goal never disclosed to the Bot",
    decisions: "Private budget ceiling 8000",
    progress: "Private shortlist",
    next: "Private next step",
    questions: ["Private question"],
  },
  sources: [],
  documentIds: [],
} satisfies MatterDraft;

// Main admission, Worker admission, authorization, migrations and outbox use production code.
// Execution is not drained: the test binds the admitted snapshot to a local runtime run below.
export const makeMatterRuntime = (database = layerReaderDatabase, withDocuments = false) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "matter-work-" });
      const folders = Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: path.join(root, "projects"),
        scratchRoot: Effect.succeedSome(root),
        ensureScratchRoot: Effect.succeed(root),
        folderForThread: ({ threadId }) =>
          fs
            .makeDirectory(path.join(root, threadId), { recursive: true })
            .pipe(Effect.as(path.join(root, threadId)), Effect.asSome, Effect.orDie),
      });
      const instance = {
        instanceId,
        driverKind: PI_DRIVER_KIND,
        enabled: true,
        snapshot: { getSnapshot: Effect.succeed(provider) },
        snapshotForCwd: () => Effect.succeed(provider),
      };
      const shared = Layer.mergeAll(
        withDocuments ? documentFiles() : Layer.empty,
        projectLayer,
        layerWorkBotParticipant,
        Layer.mock(BindingExecution)({
          readControlState: () => Effect.fail({ _tag: "BindingMissing" } as const),
        }),
        Layer.mock(ExecutionPolicy)({
          resolve: ({ thread }) =>
            Effect.succeed({
              cwd: thread.worktreePath ?? root,
              runtimeMode: thread.runtimeMode,
              interactionMode: thread.interactionMode,
              workspaceResolution: { cwdSource: "worktreePath", multiRootDegraded: false },
            }),
        }),
        Layer.mock(ProviderInstanceRegistry)({
          getInstance: () => Effect.succeed(instance as never),
        }),
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([provider]),
          getProvidersAfterFirstCheck: () => Effect.succeed([provider]),
        }),
      ).pipe(
        Layer.provideMerge(layerWithManagedFolders(folders, database)),
        Layer.provideMerge(PersonaDocuments.layer.pipe(Layer.provide(database))),
        Layer.provideMerge(ServerConfig.layerTest(root, { prefix: "matter-work-state-" })),
      );
      return Layer.merge(mainLayer, workLayer).pipe(Layer.provideMerge(shared));
    }),
  ).pipe(Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)));

export const runtime = makeMatterRuntime();

export const seed = Effect.fn("MatterWorkTest.seed")(function* () {
  yield* insertBot(botId);
  yield* insertConversation(conversationId, "main", botId, null);
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE exodus_bots SET default_provider_instance_id=${instanceId},
    default_model='local/model', default_effort='off' WHERE bot_id=${botId}`;
  return yield* changeMatter(operatorPrincipal, {
    action: "organize",
    requestId: RequestId.make("organize-matter-work"),
    draft,
  });
});

export const send = (
  id: string,
  matter?: MatterChangeResult,
  extra: { readonly documentDraft?: true } = {},
) => {
  const payload = {
    botId,
    text: "Start the first local Worker for this request.",
    ...(matter === undefined
      ? {}
      : { matterWork: { matterId: matter.matterId, expectedVersion: matter.version } }),
    ...extra,
  };
  return {
    command: MainSendCommand,
    requestId: RequestId.make(id),
    expectedVersion: null,
    payload,
  } satisfies CommandEnvelope<typeof MainSendCommand>;
};

export const admitMain = Effect.fn("MatterWorkTest.admitMain")(function* (
  envelope: ReturnType<typeof send>,
) {
  const main = yield* ExodusRuntimeAdapter;
  const receipt = yield* main.dispatchMainCommand<typeof MainSendCommand>(
    envelope,
    operatorPrincipal,
  );
  expect(receipt.outcome).toMatchObject({ kind: "success" });
  if (receipt.outcome.kind !== "success") return yield* Effect.die("Expected Main admission");
  return { receipt, result: receipt.outcome.value };
});

export const bindRun = Effect.fn("MatterWorkTest.bindRun")(function* (main: MainSendResult) {
  const sql = yield* SqlClient.SqlClient;
  const snapshot = yield* readExecutionSnapshot({ snapshotId: main.snapshotId });
  if (snapshot === undefined) return yield* Effect.die("Expected admitted Main snapshot");
  const runId = RunId.make(`run:${main.messageId}`);
  yield* sql`INSERT INTO exodus_threads(thread_id,payload_json) VALUES (${main.threadId},
    json_object('id',${main.threadId},'projectId',NULL,'title','Matter Main',
      'runtimeMode','full-access','interactionMode','default','worktreePath',${snapshot.workspaceIdentity.cwd},
      'createdAt',${now},'updatedAt',${now},'archivedAt',NULL,'deletedAt',NULL))
    ON CONFLICT(thread_id) DO NOTHING`;
  yield* sql`INSERT INTO exodus_runs
    (run_id,thread_id,ordinal,provider,provider_thread_id,status,requested_at,completed_at,payload_json)
    VALUES (${runId},${main.threadId},
      (SELECT COALESCE(MAX(ordinal),0)+1 FROM exodus_runs WHERE thread_id=${main.threadId}),
      'pi',NULL,'running',${now},NULL,
      json_object('rootNodeId',${`root:${runId}`},'userMessageId',${main.messageId}))`;
  yield* sql`INSERT INTO exodus_messages
    (message_id,thread_id,run_id,node_id,role,streaming,created_at,updated_at,payload_json)
    VALUES (${main.messageId},${main.threadId},${runId},${`root:${runId}`},'user',0,${now},${now},
      json_object('text','Start the first local Worker for this request.'))`;
  yield* sql`UPDATE exodus_execution_snapshots SET run_id=${runId}
    WHERE snapshot_id=${main.snapshotId} AND run_id IS NULL`;
  return {
    kind: "bot" as const,
    runId,
    caller: {
      bindingId: main.bindingId,
      conversationId: main.conversationId,
      botId: main.botId,
      kind: "bot_main" as const,
      generation: main.bindingGeneration,
      projectId: main.projectId,
      threadId: main.threadId,
    },
  };
});

export const bindWorker = Effect.fn("MatterWorkControlTest.bindWorker")(function* (
  attempt: WorkAttempt,
) {
  const sql = yield* SqlClient.SqlClient;
  const snapshot = yield* readExecutionSnapshot({ snapshotId: attempt.executionSnapshotId! });
  if (!snapshot) return yield* Effect.die("Expected Worker snapshot");
  const runId = RunId.make("run:matter-control-worker");
  const threadId = attempt.childThreadId;
  yield* sql`INSERT INTO exodus_threads(thread_id,payload_json) VALUES (${threadId},
    json_object('id',${threadId},'projectId',NULL,'title','Worker',
      'runtimeMode','full-access','interactionMode','default','worktreePath',${snapshot.workspaceIdentity.cwd},
      'createdAt',${now},'updatedAt',${now},'archivedAt',NULL,'deletedAt',NULL))
    ON CONFLICT(thread_id) DO NOTHING`;
  yield* sql`INSERT INTO exodus_runs
    (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
    VALUES (${runId},${threadId},1,'pi',${snapshot.modelSelection.instanceId},'running',${now},'{}')`;
  yield* sql`UPDATE exodus_execution_snapshots SET run_id=${runId}
    WHERE snapshot_id=${attempt.executionSnapshotId}`;
  return {
    threadId,
    providerInstanceId: snapshot.modelSelection.instanceId,
    execution: {
      runId,
      bindingId: snapshot.bindingId,
      bindingGeneration: snapshot.bindingGeneration,
    },
  };
});

export const workerRequest = (
  id: string,
  main: MainSendResult,
  extra: Partial<Omit<StartWorkerPayload, "origin">> = {},
) => ({
  requestId: RequestId.make(id),
  payload: {
    goal: "Produce a local summary",
    completionCondition: "Report the summary",
    prompt: "Complete the requested local work.",
    responsibleBotId: botId,
    projectId: null,
    origin: {
      conversationId: main.conversationId,
      bindingId: main.bindingId,
      messageId: null,
      initiator: { kind: "bot", botId },
      audience: { kind: "bot_private", botId },
    },
    ...extra,
  } satisfies StartWorkerPayload,
});

export const startOutcome = Effect.fn("MatterWorkTest.startOutcome")(function* (
  request: ReturnType<typeof workerRequest>,
  actor: Effect.Success<ReturnType<typeof bindRun>>,
) {
  const outcome = yield* Effect.result((yield* WorkService).startWorker(request, actor));
  return Result.isFailure(outcome)
    ? { kind: "error" as const, error: outcome.failure }
    : outcome.success.outcome;
});

export const startedWork = (receipt: StartWorkerReceipt) => {
  expect(receipt.outcome.kind, JSON.stringify(receipt.outcome)).toBe("success");
  if (receipt.outcome.kind !== "success" || !("attempt" in receipt.outcome.value)) {
    throw new Error("Expected an admitted local Worker attempt");
  }
  return receipt.outcome.value;
};

export const readRequests = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly snapshotId: string;
    readonly matterId: string;
    readonly matterVersion: number;
    readonly basis: string;
    readonly workItemId: string | null;
  }>`SELECT snapshot_id AS snapshotId,matter_id AS matterId,matter_version AS matterVersion,
    basis_json AS basis,work_item_id AS workItemId FROM exodus_matter_work_requests ORDER BY snapshot_id`;
});

export const workState = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    work: yield* sql`SELECT * FROM exodus_work_items ORDER BY work_item_id`,
    attempts: yield* sql`SELECT * FROM exodus_work_attempts ORDER BY attempt_id`,
    bindings: yield* sql`SELECT * FROM exodus_execution_bindings ORDER BY binding_id`,
    snapshots: yield* sql`SELECT * FROM exodus_execution_snapshots ORDER BY snapshot_id`,
    events: yield* sql`SELECT * FROM exodus_domain_events ORDER BY rowid`,
    outbox: yield* sql`SELECT * FROM exodus_effect_outbox ORDER BY rowid`,
    requests: yield* readRequests,
  };
});
