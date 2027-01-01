import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  BindingId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import { HostsListToolName } from "../../../src/access/tool-policy/toolCatalog.ts";
import { checkNativeProjectAccess } from "../../../src/conversation/segment/nativeProjectAccess.ts";
import * as ThreadManagement from "../../../src/execution/threads/ThreadManagementService.ts";
import { ServerEnvironment } from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import { ExecutionHostRegistry } from "../../../src/host/connection/peer/ExecutionHostRegistry.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import {
  botId,
  grantProject,
  insertBinding,
  mainCaller,
  projectA,
  projectB,
  revokeProject,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { liveThreadShell } from "../../transport/mcp/access/McpToolAccess.testkit.ts";
import { layer as authorizationLayer } from "../persona/personaRuntime.testkit.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
  seedExecutionRun,
} from "./executionHttpTestkit.ts";

it.live(
  "discovers only current Main's authorized canonical local roots without granting or disclosing revoked files",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const serverConfig = yield* ServerConfig;
      const rootA = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const rootB = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const revokedRoot = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const revoked = ProjectId.make("already-revoked"),
        internal = ProjectId.make("protected-internal"),
        isolated = ProjectId.make("exodus-isolated-worker:fixture");
      const now = "2026-12-31T00:00:00.000Z";
      const runId = RunId.make("local-root-discovery-run"),
        instanceId = ProviderInstanceId.make("local-pi");
      yield* seedMainBot();
      const projects = [
        { projectId: projectA, title: "Work", path: rootA },
        { projectId: projectB, title: "Read", path: rootB },
        { projectId: revoked, title: "Revoked", path: revokedRoot },
        { projectId: internal, title: "Protected", path: serverConfig.stateDir },
        { projectId: isolated, title: "Isolated", path: "/invalid/isolated-fixture" },
      ];
      for (const p of projects)
        yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES(${p.projectId},${p.title},${p.path},'[]',${now},${now})`;
      yield* grantProject("local-root-work", { projectId: projectA, access: "work" });
      yield* grantProject("grant-then-revoke-root", { projectId: revoked });
      yield* revokeProject("revoke-root-before-list", { projectId: revoked });
      yield* sql`UPDATE exodus_execution_bindings SET cwd=${rootA} WHERE binding_id=${mainCaller.bindingId}`;
      yield* sql`INSERT INTO exodus_current_bindings(binding_id,conversation_id,bot_id,binding_kind,version,updated_at) VALUES(${mainCaller.bindingId},${mainCaller.conversationId},${botId},'bot_main',1,${now})`;
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: rootA,
        modelSelection: { instanceId, model: "local/fixture", effort: "off" },
        allowedToolIds: [HostsListToolName, "read"],
        caller: mainCaller,
      });
      const localId = EnvironmentId.make("execution-http");
      const profile = {
        environmentId: localId,
        access: "local" as const,
        presence: "online" as const,
        label: "Local",
        os: null,
        arch: null,
        piReadiness: "ready" as const,
        projects: projects.map(({ projectId, title }) => ({ projectId, title })),
        resources: null,
      };
      const http = yield* makeExecutionHttp(
        McpHttpServer.layerRemoteHostToolkit.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig, serverConfig),
              Layer.succeed(FileSystem.FileSystem, fs),
              Layer.succeed(Path.Path, path),
              Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(localId) }),
              Layer.mock(ExecutionHostRegistry)({
                list: () => Effect.succeed({ hosts: [profile] }),
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                getThreadShell: (id) =>
                  Effect.succeed({
                    ...liveThreadShell(id, { activeRunId: runId }),
                    providerInstanceId: instanceId,
                    projectId: projectA,
                  }),
              }),
            ),
          ),
        ),
      );
      const { config } = yield* http.issue(runId, instanceId);
      const session = yield* initializeMcp(config);
      const list = (environmentId?: string) =>
        mcpRequest(
          config,
          "tools/call",
          {
            name: HostsListToolName,
            arguments: environmentId === undefined ? {} : { environmentId },
          },
          session,
        ).pipe(
          Effect.flatMap((response) =>
            Effect.promise(() => response.text()).pipe(
              Effect.map((body) => {
                expect(response.status).toBe(200);
                const line = body
                  .split("\n")
                  .map((line) => (line.startsWith("data:") ? line.slice(5).trim() : line.trim()))
                  .find((line) => line.startsWith("{"));
                const result = JSON.parse(line!).result;
                expect(result.isError).not.toBe(true);
                return result.structuredContent;
              }),
            ),
          ),
        );
      expect((yield* list()).localReadRoots).toEqual([
        { projectId: projectA, title: "Work", path: rootA, access: "work" },
        { projectId: projectB, title: "Read", path: rootB, access: "read" },
      ]);
      expect((yield* list("remote-fixture")).localReadRoots).toBeUndefined();
      expect(
        yield* sql`SELECT 1 FROM exodus_binding_source_dependencies WHERE binding_id=${mainCaller.bindingId} AND project_id=${projectB}`,
      ).toEqual([]);
      const target = path.join(rootB, "ordinary-note.txt");
      yield* fs.writeFileString(target, "fixture");
      yield* grantProject("explicit-root-read", { projectId: projectB });
      yield* revokeProject("revoke-after-discovery", { projectId: projectB });
      expect((yield* list()).localReadRoots).toEqual([
        { projectId: projectA, title: "Work", path: rootA, access: "work" },
      ]);
      expect(
        Result.isFailure(
          yield* Effect.result(
            checkNativeProjectAccess(
              mainCaller,
              runId,
              { id: "read-revoked-file", tool: "read", path: target },
              false,
            ),
          ),
        ),
      ).toBe(true);
      const next = {
        ...mainCaller,
        bindingId: BindingId.make("different-main"),
        threadId: ThreadId.make("different-main-thread"),
        generation: 2,
        projectId: null,
      };
      yield* insertBinding(next);
      yield* sql`UPDATE exodus_current_bindings SET binding_id=${next.bindingId},version=2 WHERE conversation_id=${mainCaller.conversationId}`;
      expect((yield* list()).localReadRoots).toBeUndefined();
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          authorizationLayer,
          ServerConfig.layerTest(process.cwd(), { prefix: "roots-projection-test-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    ),
);
