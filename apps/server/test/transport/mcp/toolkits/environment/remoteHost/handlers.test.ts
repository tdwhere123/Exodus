import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";

import { SourceAuthorization } from "../../../../../../src/access/disclosure/SourceAuthorization.ts";
import { ThreadManagementService } from "../../../../../../src/execution/engine/threads/ThreadManagementService.ts";
import { McpInvocationContext } from "../../../../../../src/protocol/command/McpInvocationContext.ts";
import { HandlersLayer } from "../../../../../../src/transport/mcp/access/McpToolAccess.ts";
import { layer } from "../../../../../../src/transport/mcp/toolkits/environment/remoteHost/handlers.ts";
import { RemoteHostToolkit } from "../../../../../../src/transport/mcp/toolkits/environment/remoteHost/tools.ts";
import { mainCaller } from "../../../../../access/session/Authorization.testkit.ts";
import { liveThreadShell } from "../../../access/McpToolAccess.testkit.ts";

const providerInstanceId = ProviderInstanceId.make("local-pi");
const runId = RunId.make("run-remote-host-test");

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
              Layer.succeed(McpInvocationContext, {
                environmentId: EnvironmentId.make("local-fixture"),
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
        ),
      ),
    ),
);
