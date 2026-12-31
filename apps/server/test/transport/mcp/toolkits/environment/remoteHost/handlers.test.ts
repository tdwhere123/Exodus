import * as NodeServices from "@effect/platform-node/NodeServices";
import { ServerConfig } from "../../../../../../src/platform/config/ServerConfig.ts";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, RunId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../../../../src/access/disclosure/SourceAuthorization.ts";
import { runMigrations } from "../../../../../../src/composition/startup/migrations/Migrations.ts";
import { ThreadManagementService } from "../../../../../../src/execution/threads/ThreadManagementService.ts";
import { ServerEnvironment } from "../../../../../../src/host/connection/endpoints/ServerEnvironment.ts";
import { McpInvocationContext } from "../../../../../../src/protocol/command/McpInvocationContext.ts";
import { HandlersLayer } from "../../../../../../src/transport/mcp/access/McpToolAccess.ts";
import { decodeAsAdvertised } from "../../../../../../src/transport/mcp/transport/specialTools.ts";
import { layer } from "../../../../../../src/transport/mcp/toolkits/environment/remoteHost/handlers.ts";
import { RemoteHostToolkit } from "../../../../../../src/transport/mcp/toolkits/environment/remoteHost/tools.ts";
import {
  RemoteWorkerPeer,
  type RemoteWorkerPeerShape,
} from "../../../../../../src/work/remote/remoteWorkerDriver.ts";
import {
  insertBot,
  mainCaller,
  otherBotId,
  projectA,
  projectB,
} from "../../../../../access/session/Authorization.testkit.ts";
import { liveThreadShell } from "../../../access/McpToolAccess.testkit.ts";

const providerInstanceId = ProviderInstanceId.make("local-pi");
const runId = RunId.make("run-remote-host-test");
const hostA = EnvironmentId.make("host-a");
const hostB = EnvironmentId.make("host-b");
const localEnvironmentId = EnvironmentId.make("local-fixture");
const localEnvironment = Layer.mock(ServerEnvironment)({
  getEnvironmentId: Effect.succeed(localEnvironmentId),
});
const t0 = "2026-12-29T00:00:00.000Z";
const denied = {
  _tag: "OrchestratorMcpFailure",
  code: "capability_denied",
  message: "This remote host tool is not available to this caller.",
};
const advertisedRead =
  decodeAsAdvertised(RemoteHostToolkit).tools.exodus_remote_workspace_read.parametersSchema;
const originalPathOnly = { path: "." };
const filledRead = {
  environmentId: hostA,
  projectId: projectA,
  kind: "file" as const,
  path: ".",
  port: null,
};

it.effect(
  "reports an unavailable authorization decision using the published MCP failure schema",
  () =>
    Effect.gen(function* () {
      const tools = yield* RemoteHostToolkit;
      const list = yield* tools
        .handle("exodus_hosts_list", {})
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(list.at(-1)?.result).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "orchestration_error",
      });
      const read = yield* tools
        .handle("exodus_remote_workspace_read", {
          environmentId: "remote-fixture",
          projectId: null,
          kind: "git_status",
          path: null,
          port: null,
        })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(read.at(-1)?.result).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "orchestration_error",
      });
    }).pipe(
      Effect.provide(
        HandlersLayer.layer(layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              localEnvironment,
              Layer.succeed(McpInvocationContext, {
                environmentId: localEnvironmentId,
                requestNamespace: "remote-host-test",
                thread: {
                  threadId: mainCaller.threadId,
                  providerSessionId: "remote-host-test",
                  providerInstanceId,
                  execution: {
                    runId,
                    bindingId: mainCaller.bindingId,
                    bindingGeneration: mainCaller.generation,
                  },
                },
                executionKind: mainCaller.kind,
                capabilities: new Set(["orchestration" as const]),
                client: undefined,
                issuedAt: 0,
              }),
              Layer.mock(ThreadManagementService)({
                getThreadShell: () =>
                  Effect.succeed({
                    ...liveThreadShell(mainCaller.threadId, { activeRunId: runId }),
                    providerInstanceId,
                  }),
              }),
              NodeSqliteClient.layer({ filename: ":memory:" }),
              Layer.mock(SourceAuthorization)({
                authorizeExecution: () => Effect.fail({ _tag: "internal_fault" }),
              }),
            ),
          ),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "remote-host-test-" }),
          ),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
);

it("rejects the original path-only remote workspace read at the advertised MCP contract", () => {
  const decode = Schema.decodeUnknownResult(advertisedRead);
  expect(Result.isFailure(decode(originalPathOnly))).toBe(true);
  expect(Result.isSuccess(decode(filledRead))).toBe(true);
});

it.effect(
  "allows, denies, revokes, and disconnects isolated dual-host remote workspace reads",
  () => {
    const inspects: Array<{
      readonly environmentId: string;
      readonly kind: string;
      readonly projectId: string | null;
      readonly path: string | null;
      readonly port: number | null;
    }> = [];
    let inspectFailure: "denied" | "unreachable" | "unavailable" | undefined;
    const unused = () => Effect.die("unused remote worker lease call");
    const peer: RemoteWorkerPeerShape = {
      accept: unused,
      status: unused,
      stop: unused,
      inspect: (environmentId, input) => {
        inspects.push({ environmentId, ...input });
        return inspectFailure === undefined
          ? Effect.succeed({ text: `${environmentId}:${input.path ?? ""}` })
          : Effect.fail(inspectFailure);
      },
    };
    const shell = {
      ...liveThreadShell(mainCaller.threadId, { activeRunId: runId }),
      providerInstanceId,
    };
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations();
      yield* insertBot(mainCaller.botId);
      yield* insertBot(otherBotId);
      yield* sql`
        INSERT INTO exodus_ssh_managed_peers (
          connection_key, alias, hostname, environment_id, enabled, created_at, updated_at
        ) VALUES
          ('ssh-a', 'a', 'a.example', ${hostA}, 1, ${t0}, ${t0}),
          ('ssh-b', 'b', 'b.example', ${hostB}, 1, ${t0}, ${t0})
      `;
      yield* sql`
        INSERT INTO exodus_bot_host_grants (
          bot_id, environment_id, project_id, project_key, capability_ceiling_json, status,
          revision, revoked_at, created_at, updated_at
        ) VALUES
          (${mainCaller.botId}, ${hostA}, ${projectA}, ${projectA}, '["read"]', 'active',
           1, NULL, ${t0}, ${t0}),
          (${otherBotId}, ${hostB}, NULL, '', '["read"]', 'active',
           1, NULL, ${t0}, ${t0})
      `;
      const tools = yield* RemoteHostToolkit;
      const read = (args: {
        readonly environmentId: string;
        readonly projectId: typeof projectA | typeof projectB | null;
        readonly kind: "file";
        readonly path: string | null;
        readonly port: number | null;
      }) =>
        tools.handle("exodus_remote_workspace_read", args).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((results) => results.at(-1)?.result),
        );

      expect(yield* read(filledRead)).toEqual({ text: `${hostA}:.` });
      expect(inspects).toEqual([
        {
          environmentId: hostA,
          kind: "file",
          projectId: projectA,
          path: ".",
          port: null,
        },
      ]);
      inspects.length = 0;

      expect(yield* read({ ...filledRead, projectId: projectB })).toMatchObject(denied);
      expect(yield* read({ ...filledRead, environmentId: hostB })).toMatchObject(denied);
      expect(
        yield* read({ ...filledRead, environmentId: EnvironmentId.make("local") }),
      ).toMatchObject(denied);
      expect(
        yield* read({ ...filledRead, environmentId: EnvironmentId.make("host-missing") }),
      ).toMatchObject(denied);
      expect(inspects).toEqual([]);

      yield* sql`
        UPDATE exodus_bot_host_grants
        SET status = 'revoked', revoked_at = ${t0}, revision = 2
        WHERE bot_id = ${mainCaller.botId} AND environment_id = ${hostA}
      `;
      expect(yield* read(filledRead)).toMatchObject(denied);
      expect(inspects).toEqual([]);

      yield* sql`
        UPDATE exodus_bot_host_grants
        SET status = 'active', revoked_at = NULL, revision = 3
        WHERE bot_id = ${mainCaller.botId} AND environment_id = ${hostA}
      `;
      for (const reason of ["denied", "unreachable", "unavailable"] as const) {
        inspectFailure = reason;
        expect(yield* read(filledRead)).toMatchObject(
          reason === "denied"
            ? denied
            : { _tag: "OrchestratorMcpFailure", code: "provider_unavailable" },
        );
        expect(inspects).toEqual([filledRead]);
        inspects.length = 0;
      }
    }).pipe(
      Effect.provideService(RemoteWorkerPeer, peer),
      Effect.provide(
        HandlersLayer.layer(layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              localEnvironment,
              Layer.succeed(McpInvocationContext, {
                environmentId: localEnvironmentId,
                requestNamespace: "remote-host-dual",
                thread: {
                  threadId: mainCaller.threadId,
                  providerSessionId: "remote-host-dual",
                  providerInstanceId,
                  execution: {
                    runId,
                    bindingId: mainCaller.bindingId,
                    bindingGeneration: mainCaller.generation,
                  },
                },
                executionKind: mainCaller.kind,
                capabilities: new Set(["orchestration" as const]),
                client: undefined,
                issuedAt: 0,
              }),
              Layer.mock(ThreadManagementService)({
                getThreadShell: () => Effect.succeed(shell),
              }),
              NodeSqliteClient.layer({ filename: ":memory:" }),
              Layer.mock(SourceAuthorization)({
                authorizeExecution: () => Effect.succeed({ decision: "allow", subject: "exodus" }),
                readLiveCallerByThread: () => Effect.succeed(mainCaller),
              }),
            ),
          ),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "remote-host-test-" }),
          ),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    );
  },
);
