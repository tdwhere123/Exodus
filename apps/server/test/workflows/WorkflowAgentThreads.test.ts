import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerEnvironment } from "../../src/environment/ServerEnvironment.ts";
import {
  botId,
  grantProject,
  layer as authorization,
  projectA,
  projectB,
  revokeProject,
  seedMainBot,
  threadId,
} from "../exodus/authorization/Authorization.testkit.ts";
import { MainService } from "../../src/exodus/main/MainService.ts";
import { WorkService } from "../../src/exodus/work/workService.ts";
import { ThreadIssueService } from "../../src/orchestration-v2/threads/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../src/orchestration-v2/threads/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../src/orchestration-v2/threads/ThreadManagementService.ts";
import { PeerLinks } from "../../src/peer/PeerLinks.ts";
import { PeerMcpClient } from "../../src/peer/PeerMcpClient.ts";
import { ProjectService } from "../../src/project/ProjectService.ts";
import { ProviderRegistry } from "../../src/provider/registry/ProviderRegistry.ts";
import { ServerSettingsService } from "../../src/settings/serverSettings.ts";
import { WorkflowAgents } from "../../src/workflows/WorkflowAgents.ts";
import { layer } from "../../src/workflows/WorkflowAgentThreads.ts";
import { unavailable, WorkflowForge } from "../../src/workflows/WorkflowForge.ts";
import * as WorkflowStore from "../../src/workflows/WorkflowStore.ts";

it.effect(
  "rejects denied Exodus starts and continuations before formal admission or native dispatch",
  () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const unexpected = (call: string) =>
        Effect.sync(() => void calls.push(call)).pipe(Effect.andThen(Effect.die(new Error(call))));
      const services = Layer.mergeAll(
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
        }),
        Layer.mock(ProjectService)({
          getById: (id) => Effect.succeedSome({ id, deletedAt: null } as never),
        }),
        Layer.mock(MainService)({ send: () => unexpected("main.send") }),
        Layer.mock(WorkService)({ startWorker: () => unexpected("work.startWorker") }),
        Layer.mock(ThreadManagementService)({ sendToThread: () => unexpected("native.send") }),
        Layer.mock(ThreadLaunchService)({ launch: () => unexpected("native.launch") }),
        Layer.mock(ThreadIssueService)({}),
        Layer.mock(ProviderRegistry)({}),
        Layer.mock(ServerSettingsService)({}),
        Layer.mock(PeerLinks)({}),
        Layer.mock(PeerMcpClient)({}),
        Layer.succeed(WorkflowForge, unavailable),
        NodeCrypto.layer,
      );
      yield* seedMainBot();
      assert.equal((yield* grantProject("initial-grant")).outcome.kind, "success");
      yield* Effect.gen(function* () {
        const agents = yield* WorkflowAgents;
        const input = {
          key: "workflow-run/step",
          origin: { runId: "workflow-run", workflow: "workflow", step: "step" },
          title: "Handle a task",
          prompt: "Report the status.",
          outputSchema: undefined,
          model: undefined,
          project: projectA,
          environment: undefined,
          thread: threadId,
        };
        const sql = yield* SqlClient.SqlClient;
        assert.match((yield* agents.start(input).pipe(Effect.flip)).reason, /explicitly assigned Bot/);
        const store = yield* WorkflowStore.make;
        yield* store.runStarted({
          runId: input.origin.runId, workflow: "workflow", version: 2,
          engineTag: "workflow@2", idempotencyKey: "agent-target", input: {},
        });
        assert.match(
          (yield* agents.start({ ...input, botId }).pipe(Effect.flip)).reason,
          /Migration required for workflow workflow@2, step step/,
        );
        assert.match(
          (yield* agents
            .start({
              ...input,
              thread: undefined,
              botId,
              allowedProjectIds: [projectB],
            })
            .pipe(Effect.flip)).reason,
          /outside.*scope/,
        );

        assert.equal((yield* revokeProject("revoke-grant")).outcome.kind, "success");
        assert.match(
          (yield* agents.start({ ...input, botId, thread: undefined }).pipe(Effect.flip)).reason,
          /no active grant/,
        );
        yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${botId}`;
        assert.match(
          (yield* agents
            .start({ ...input, botId, project: undefined, thread: undefined })
            .pipe(Effect.flip)).reason,
          /no longer active/,
        );
        assert.deepStrictEqual(calls, []);
        assert.lengthOf(yield* sql`SELECT 1 FROM exodus_work_items`, 0);
      }).pipe(Effect.provide(layer.pipe(Layer.provide(services))));
    }).pipe(Effect.provide(authorization)),
);
