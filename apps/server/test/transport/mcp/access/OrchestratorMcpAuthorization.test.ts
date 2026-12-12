import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SecretRequests from "../../../../src/access/secrets/SecretRequests.ts";
import * as ProviderAdapterRegistry from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../../../src/execution/engine/threads/ThreadLaunchService.ts";
import {
  makeThreadListPage,
  makeThreadReadQueries,
} from "../../../../src/execution/engine/threads/management/ThreadQueryService.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagementService from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as RemoteDelegation from "../../../../src/host/connection/peer/RemoteDelegation.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import type { McpInvocationScope } from "../../../../src/protocol/command/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../../../src/transport/mcp/services/OrchestratorMcpService.ts";
import * as ProjectService from "../../../../src/workspace/project/store/ProjectService.ts";
import * as GitVcsDriver from "../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import {
  grantProject,
  layer as authorizationLayer,
  otherThreadId,
  projectA,
  projectB,
  revokeProject,
  seedMainBot,
  seedOtherBot,
  threadId,
} from "../../../access/session/Authorization.testkit.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";

const nativeThreadId = ThreadId.make("thread:native-a");
const projectBThreadId = ThreadId.make("thread:project-b");
const instanceId = ProviderInstanceId.make("pi");

const shell = (id: ThreadId, projectId: ProjectId) => ({
  ...liveThreadShell(id),
  projectId,
});

const shells = [
  shell(threadId, projectA),
  shell(nativeThreadId, projectA),
  shell(otherThreadId, projectA),
  shell(projectBThreadId, projectB),
];

const projection = (id: ThreadId, projectId: ProjectId) =>
  idleThreadProjection(shell(id, projectId));

const callerScope = (id: ThreadId): McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:authz"),
  requestNamespace: "client:authz",
  thread: { threadId: id, providerSessionId: "session:authz", providerInstanceId: instanceId },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const nativeClient: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:authz"),
  requestNamespace: "client:authz",
  thread: undefined,
  client: { sessionId: "native", label: "MCP client", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const mcpLayer = OrchestratorMcpService.layer.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  Layer.provide(
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.mock(ProjectionStoreV2)({
        getTimelinePage: () =>
          Effect.succeed({ items: [], totalItems: 0, hasMore: false, hasEarlier: false }),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)(
        (() => {
          const getThreadRecords = (id: ThreadId) =>
            Effect.succeed(projection(id, id === projectBThreadId ? projectB : projectA));
          const getThreadShell = (id: ThreadId) =>
            Effect.succeed(shells.find((candidate) => candidate.id === id) ?? null);
          const getProjectThreadRecords = (
            input: { readonly threadId: ThreadId },
            _fields: ReadonlyArray<unknown>,
          ) =>
            input.threadId === projectBThreadId
              ? Effect.die("Denied target must not load its project projection")
              : Effect.succeed(
                  projection(
                    input.threadId,
                    input.threadId === projectBThreadId ? projectB : projectA,
                  ),
                );
          const getRunCount = (id: ThreadId) =>
            id === projectBThreadId
              ? Effect.die("Denied target must not query its run count")
              : Effect.succeed(0);
          const listProjectThreads = (input: { readonly projectId?: ProjectId | undefined }) =>
            Effect.succeed(
              shells.filter(
                (candidate) =>
                  input.projectId === undefined || candidate.projectId === input.projectId,
              ),
            );
          const getShellSnapshot = (options?: { readonly threadIds?: ReadonlyArray<ThreadId> }) =>
            Effect.succeed({
              threads: shells.filter(
                (candidate) =>
                  options?.threadIds === undefined || options.threadIds.includes(candidate.id),
              ),
            } as never);
          const listActiveShellIndex = () =>
            Effect.succeed(
              shells.map((thread) => ({ ...thread, mayBeLive: false, hasRemoteTasks: false })),
            );
          return {
            getThreadRecords,
            getThreadShell,
            getProjectThreadRecords,
            getRunCount,
            listProjectThreads,
            getShellSnapshot,
            listActiveShellIndex,
            listProjectThreadPage: makeThreadListPage({
              listProjectThreads,
              listActiveShellIndex,
              getShellSnapshot,
            }).listProjectThreadPage,
            ...makeThreadReadQueries({
              orchestrator: {
                getThreadShell,
                getRunCount,
                getThreadRecords,
                delegatedTaskResultPending: () => Effect.succeed(false),
              } as never,
              eventSink: {
                latestSequence: () => Effect.die("Unexpected authorization event cursor lookup"),
                stream: () => {
                  throw new Error("Unexpected authorization event subscription");
                },
              },
              getProjectThreadRecords,
              getThreadRecords,
            }),
          };
        })(),
      ),
      ServerSettings.layerTest(),
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
        list: () => Effect.succeed([]),
      }),
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) =>
          id === projectA || id === projectB
            ? Effect.succeedSome({
                id,
                title: id,
                workspaceRoot: `/projects/${id}`,
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-10-18T00:00:00.000Z",
                updatedAt: "2026-10-18T00:00:00.000Z",
                deletedAt: null,
              })
            : Effect.succeedNone,
      }),
      Layer.mock(SecretRequests.SecretRequests)({}),
      Layer.mock(RemoteDelegation.RemoteDelegation)({}),
    ),
  ),
);

const testLayer = Layer.mergeAll(mcpLayer, authorizationLayer);

it.effect("lets a granted bot list and read its project and denies an ungranted project", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* grantProject("request:grant");
    const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
    const scope = callerScope(threadId);
    const listed = yield* mcp.listThreads(scope, { projectId: projectA });
    assert.deepEqual(
      listed.threads.map((thread) => thread.threadId),
      [threadId, nativeThreadId],
    );

    const deniedList = yield* mcp.listThreads(scope, { projectId: projectB }).pipe(Effect.flip);
    assert.equal(deniedList.code, "capability_denied");
    assert.include(deniedList.message, "project_grant_missing");

    const deniedAll = yield* mcp.listThreads(scope, { allProjects: true }).pipe(Effect.flip);
    assert.equal(deniedAll.code, "capability_denied");
    assert.include(deniedAll.message, "every project");

    const own = yield* mcp.readThread(scope, { threadId });
    assert.equal(own.thread.threadId, threadId);

    const native = yield* mcp.readThread(scope, { threadId: nativeThreadId });
    assert.equal(native.thread.threadId, nativeThreadId);

    const otherBot = yield* mcp.readThread(scope, { threadId: otherThreadId }).pipe(Effect.flip);
    assert.equal(otherBot.code, "capability_denied");
    assert.include(otherBot.message, "cross_conversation_denied");

    const ungranted = yield* mcp
      .readThread(scope, { threadId: projectBThreadId })
      .pipe(Effect.flip);
    assert.equal(ungranted.code, "capability_denied");
    assert.include(ungranted.message, "project_grant_missing");

    const sendDenied = yield* mcp
      .sendToThread(scope, { threadId: projectBThreadId, message: "hello" })
      .pipe(Effect.flip);
    assert.equal(sendDenied.code, "capability_denied");
    assert.include(sendDenied.message, "project_grant_missing");

    yield* revokeProject("request:revoke");
    const afterRevoke = yield* mcp.listThreads(scope, { projectId: projectA }).pipe(Effect.flip);
    assert.equal(afterRevoke.code, "capability_denied");
    assert.include(afterRevoke.message, "binding_invalidated");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("leaves native T3 callers unconstrained when the authorization service is present", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("request:grant");
    const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
    const listed = yield* mcp.listThreads(nativeClient, { allProjects: true });
    assert.equal(listed.projectId, null);
    assert.deepEqual(
      listed.threads.map((thread) => thread.threadId),
      [threadId, nativeThreadId, otherThreadId, projectBThreadId],
    );
  }).pipe(Effect.provide(testLayer)),
);
