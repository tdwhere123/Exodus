import { resolveToolExposureTier } from "../../../../src/access/policy/PolicyEngine.ts";
import { NodeHttpServer } from "@effect/platform-node";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
} from "@exodus/contracts/protocol/identity";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { CreateBotsToolName } from "@exodus/contracts/bot";
import { ToolId } from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { expect, it } from "@effect/vitest";
import { Tool, Toolkit } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { SourceAuthorization } from "../../../../src/access/disclosure/SourceAuthorization.ts";
import {
  buildToolCatalog,
  ExodusToolCategoryTag,
  ExodusToolExposureHintsTag,
  TOOL_SEARCH_NAME,
  type ExodusToolCategory,
} from "../../../../src/access/tool-policy/toolCatalog.ts";
import * as McpHttpServer from "../../../../src/transport/mcp/server/McpHttpServer.ts";
import * as McpInvocationContext from "../../../../src/protocol/command/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../../../src/transport/mcp/server/McpSessionRegistry.ts";
import * as McpToolAccess from "../../../../src/transport/mcp/access/McpToolAccess.ts";
import * as McpToolExposure from "../../../../src/transport/mcp/access/McpToolExposure.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const makeNativeScope = (id: string): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("env-test"),
  requestNamespace: id,
  thread: {
    threadId: ThreadId.make(`thread-${id}`),
    providerSessionId: `session-${id}`,
    providerInstanceId: ProviderInstanceId.make("local-pi"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const makeExecutionScope = (input: {
  readonly id: string;
  readonly caller: ExecutionCallerContext;
  readonly allowedToolIds: ReadonlyArray<string>;
  readonly runId?: RunId;
}): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("env-test"),
  requestNamespace: input.id,
  thread: {
    threadId: input.caller.threadId,
    providerSessionId: `session-${input.id}`,
    providerInstanceId: ProviderInstanceId.make("local-pi"),
    execution: {
      runId: input.runId ?? RunId.make(`run-${input.id}`),
      bindingId: input.caller.bindingId,
      bindingGeneration: input.caller.generation,
    },
  },
  executionKind: input.caller.kind,
  executionToolIds: new Set(input.allowedToolIds),
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const projectA = ProjectId.make("project:granted");
const baseCaller: ExecutionCallerContext = {
  bindingId: BindingId.make("binding:main"),
  conversationId: ConversationId.make("conversation:main"),
  botId: BotId.make("bot:main"),
  kind: "bot_main",
  generation: 1,
  projectId: projectA,
  threadId: ThreadId.make("thread:main"),
};

const workerCaller: ExecutionCallerContext = {
  bindingId: BindingId.make("binding:worker"),
  conversationId: ConversationId.make("conversation:worker"),
  botId: BotId.make("bot:main"),
  kind: "ephemeral_worker",
  generation: 1,
  projectId: projectA,
  threadId: ThreadId.make("thread:worker"),
};

const projectlessCaller: ExecutionCallerContext = {
  bindingId: BindingId.make("binding:projectless"),
  conversationId: ConversationId.make("conversation:projectless"),
  botId: BotId.make("bot:main"),
  kind: "bot_main",
  generation: 1,
  projectId: null,
  threadId: ThreadId.make("thread:projectless"),
};

const roomCaller: ExecutionCallerContext = {
  bindingId: BindingId.make("binding:room"),
  conversationId: ConversationId.make("conversation:room"),
  botId: BotId.make("bot:main"),
  kind: "room_member",
  generation: 1,
  projectId: projectA,
  threadId: ThreadId.make("thread:room"),
};

const sampleCatalog = buildToolCatalog([
  {
    name: "pull_request_list",
    description: "List pull requests in a project.",
    annotations: Tool.make("pull_request_list", {
      description: "List pull requests in a project.",
      success: Schema.Struct({}),
    }).annotate(ExodusToolCategoryTag, "project_pull_request").annotations,
  },
  {
    name: CreateBotsToolName,
    description: "Create bots.",
    annotations: Tool.make(CreateBotsToolName, {
      description: "Create bots.",
      success: Schema.Struct({}),
    }).annotate(ExodusToolCategoryTag, "bot_management").annotations,
  },
  {
    name: "delegate_task",
    description: "Delegate a coding task.",
    annotations: Tool.make("delegate_task", {
      description: "Delegate a coding task.",
      success: Schema.Struct({}),
    })
      .annotate(ExodusToolCategoryTag, "project_orchestration")
      .annotate(ExodusToolExposureHintsTag, { nativeDirect: true }).annotations,
  },
  {
    name: "update_self_agreement",
    description: "Update self agreement.",
    annotations: Tool.make("update_self_agreement", {
      description: "Update self agreement.",
      success: Schema.Struct({}),
    }).annotate(ExodusToolCategoryTag, "persona_self_write").annotations,
  },
  {
    name: "exodus_submit_output",
    description: "Submit structured output.",
    annotations: Tool.make("exodus_submit_output", {
      description: "Submit structured output.",
      success: Schema.Struct({}),
    }).annotate(ExodusToolCategoryTag, "conversation_core").annotations,
  },
  {
    name: TOOL_SEARCH_NAME,
    description: "Search deferred tools.",
    annotations: Tool.make(TOOL_SEARCH_NAME, {
      description: "Search deferred tools.",
      success: Schema.Struct({}),
    }).annotate(ExodusToolCategoryTag, "discovery").annotations,
  },
]);

it.effect("isolates loaded search results per session and honors search predicate", () =>
  Effect.gen(function* () {
    let announcements = 0;
    const exposure = McpToolExposure.createToolExposureService({
      getCatalog: () => sampleCatalog,
      announceListChanged: () =>
        Effect.sync(() => {
          announcements += 1;
        }),
    });

    const restricted = yield* exposure.searchDeferredTools(
      "session-a",
      "pull_request",
      (entry) => entry.name !== "pull_request_list",
    );
    expect(restricted).toEqual([]);
    expect(announcements).toBe(0);
    expect(exposure.isToolLoaded("session-a", "pull_request_list")).toBe(false);

    const found = yield* exposure.searchDeferredTools("session-a", "pull_request");
    expect(found.map((item) => item.name)).toEqual(["pull_request_list"]);
    expect(announcements).toBe(1);
    expect(exposure.isToolLoaded("session-a", "pull_request_list")).toBe(true);
    expect(exposure.isToolLoaded("session-b", "pull_request_list")).toBe(false);
    expect(exposure.isToolListed("session-a", "delegate_task")).toBe(true);
  }),
);

it.effect("resolves live SourceAuthorization grant and fails closed without live caller", () =>
  Effect.gen(function* () {
    let caller: ExecutionCallerContext | undefined = baseCaller;
    let grantDecision: "allow" | "deny" = "allow";

    const layer = Layer.mock(SourceAuthorization)({
      readLiveCallerByThread: () => Effect.succeed(caller),
      authorizeProjectAccess: () =>
        Effect.die("Tool exposure must not use write-capable project auth"),
      checkProjectAccessReadOnly: () =>
        Effect.succeed(
          grantDecision === "allow"
            ? { decision: "allow" as const, subject: "exodus" as const }
            : { decision: "deny" as const, reason: "project_grant_missing" as const },
        ),
    });

    const nativeSession = yield* McpToolExposure.resolveToolExposureSession(
      makeNativeScope("native"),
      { deferredToolSearchEnabled: true },
    ).pipe(Effect.provide(layer));
    expect(nativeSession.kind).toBe("native_thread");
    expect(resolveToolExposureTier(sampleCatalog, nativeSession, "pull_request_list")).toBe(
      "deferred",
    );

    const grantedScope = makeExecutionScope({
      id: "granted",
      caller: baseCaller,
      allowedToolIds: ["mcp__exodus__pull_request_list", `mcp__exodus__${CreateBotsToolName}`],
    });
    const grantedSession = yield* McpToolExposure.resolveToolExposureSession(grantedScope, {
      deferredToolSearchEnabled: true,
    }).pipe(Effect.provide(layer));
    expect(grantedSession.hasActiveProjectGrant).toBe(true);
    expect(grantedSession.isMainBot).toBe(true);
    expect(resolveToolExposureTier(sampleCatalog, grantedSession, "pull_request_list")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(sampleCatalog, grantedSession, "delegate_task")).toBe(
      "forbidden",
    );

    grantDecision = "deny";
    const revokedScope = makeExecutionScope({
      id: "revoked",
      caller: baseCaller,
      allowedToolIds: ["mcp__exodus__pull_request_list"],
    });
    const revokedSession = yield* McpToolExposure.resolveToolExposureSession(revokedScope, {
      deferredToolSearchEnabled: true,
    }).pipe(Effect.provide(layer));
    expect(revokedSession.hasActiveProjectGrant).toBe(false);
    expect(resolveToolExposureTier(sampleCatalog, revokedSession, "pull_request_list")).toBe(
      "forbidden",
    );

    caller = undefined;
    const missingCallerScope = makeExecutionScope({
      id: "missing-caller",
      caller: baseCaller,
      allowedToolIds: ["mcp__exodus__update_self_agreement"],
    });
    const closedSession = yield* McpToolExposure.resolveToolExposureSession(missingCallerScope, {
      deferredToolSearchEnabled: true,
    }).pipe(Effect.provide(layer));
    expect(closedSession.failClosed).toBe(true);
    expect(resolveToolExposureTier(sampleCatalog, closedSession, "update_self_agreement")).toBe(
      "forbidden",
    );

    const noAuthScope = makeExecutionScope({
      id: "no-auth",
      caller: baseCaller,
      allowedToolIds: ["mcp__exodus__update_self_agreement"],
    });
    const noAuthSession = yield* McpToolExposure.resolveToolExposureSession(noAuthScope, {
      deferredToolSearchEnabled: true,
    });
    expect(noAuthSession.failClosed).toBe(true);
    expect(resolveToolExposureTier(sampleCatalog, noAuthSession, "update_self_agreement")).toBe(
      "forbidden",
    );
  }),
);

it.effect("retries a failed authorization lookup within the same request", () =>
  Effect.gen(function* () {
    let attempts = 0;
    const scope = makeExecutionScope({ id: "retry", caller: baseCaller, allowedToolIds: [] });
    const check = McpToolExposure.resolveToolExposureSession(scope, {
      deferredToolSearchEnabled: true,
    });
    const auth = Layer.mock(SourceAuthorization)({
      readLiveCallerByThread: () =>
        ++attempts === 1
          ? Effect.fail({ _tag: "internal_fault" } as const)
          : Effect.succeed(baseCaller),
      checkProjectAccessReadOnly: () => Effect.succeed({ decision: "allow", subject: "exodus" }),
    });
    expect((yield* check.pipe(Effect.provide(auth))).failClosed).toBe(true);
    expect((yield* check.pipe(Effect.provide(auth))).hasActiveProjectGrant).toBe(true);
    expect(attempts).toBe(2);
  }),
);

it.effect(
  "fails fast in toolkitRegistration when tool categories are missing, invalid, or duplicated",
  () =>
    Effect.gen(function* () {
      const reads = McpToolAccess.reads(() => Effect.succeed({}));

      const MissingCategoryToolkit = Toolkit.make(
        Tool.make("unannotated_probe", {
          description: "Missing category.",
          success: Schema.Struct({}),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
        }),
      );
      const missingExit = yield* Layer.build(
        McpHttpServer.toolkitRegistration(
          MissingCategoryToolkit,
          McpToolAccess.toLayer(MissingCategoryToolkit, { unannotated_probe: reads }),
        ).pipe(Layer.provide(McpHttpServer.layerInProcessMcpServer)),
      ).pipe(Effect.scoped, Effect.exit);
      expect(Exit.isFailure(missingExit) && Cause.hasDies(missingExit.cause)).toBe(true);
      if (Exit.isFailure(missingExit)) {
        expect(Cause.pretty(missingExit.cause)).toContain(
          'MCP tool "unannotated_probe" is missing a required ExodusToolCategory annotation.',
        );
      }

      const InvalidCategoryToolkit = Toolkit.make(
        Tool.make("bad_category_probe", {
          description: "Invalid category.",
          success: Schema.Struct({}),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
        }).annotate(ExodusToolCategoryTag, "bogus_category" as ExodusToolCategory),
      );
      const invalidExit = yield* Layer.build(
        McpHttpServer.toolkitRegistration(
          InvalidCategoryToolkit,
          McpToolAccess.toLayer(InvalidCategoryToolkit, { bad_category_probe: reads }),
        ).pipe(Layer.provide(McpHttpServer.layerInProcessMcpServer)),
      ).pipe(Effect.scoped, Effect.exit);
      expect(Exit.isFailure(invalidExit) && Cause.hasDies(invalidExit.cause)).toBe(true);
      if (Exit.isFailure(invalidExit)) {
        expect(Cause.pretty(invalidExit.cause)).toContain(
          'declared invalid ExodusToolCategory "bogus_category"',
        );
      }

      const FirstToolkit = Toolkit.make(
        Tool.make("shared_probe", {
          description: "First.",
          success: Schema.Struct({}),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
        }).annotate(ExodusToolCategoryTag, "conversation_core"),
      );
      const DuplicateToolkit = Toolkit.make(
        Tool.make("shared_probe", {
          description: "Duplicate.",
          success: Schema.Struct({}),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
        }).annotate(ExodusToolCategoryTag, "project_issue"),
      );
      const duplicateExit = yield* Layer.build(
        Layer.mergeAll(
          McpHttpServer.toolkitRegistration(
            FirstToolkit,
            McpToolAccess.toLayer(FirstToolkit, { shared_probe: reads }),
          ),
          McpHttpServer.toolkitRegistration(
            DuplicateToolkit,
            McpToolAccess.toLayer(DuplicateToolkit, { shared_probe: reads }),
          ),
        ).pipe(Layer.provide(McpHttpServer.layerInProcessMcpServer)),
      ).pipe(Effect.scoped, Effect.exit);
      expect(Exit.isFailure(duplicateExit) && Cause.hasDies(duplicateExit.cause)).toBe(true);
      if (Exit.isFailure(duplicateExit)) {
        expect(Cause.pretty(duplicateExit.cause)).toContain(
          'Duplicate MCP tool ID "shared_probe" is already registered.',
        );
      }

      const SearchCollisionToolkit = Toolkit.make(
        Tool.make(TOOL_SEARCH_NAME, {
          description: "Collides with tool_search.",
          success: Schema.Struct({}),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
        }).annotate(ExodusToolCategoryTag, "discovery"),
      );
      const collisionExit = yield* Layer.build(
        Layer.mergeAll(
          McpHttpServer.layerToolSearch,
          McpHttpServer.toolkitRegistration(
            SearchCollisionToolkit,
            McpToolAccess.toLayer(SearchCollisionToolkit, { [TOOL_SEARCH_NAME]: reads }),
          ),
        ).pipe(Layer.provide(McpHttpServer.layerInProcessMcpServer)),
      ).pipe(Effect.scoped, Effect.exit);
      expect(Exit.isFailure(collisionExit) && Cause.hasDies(collisionExit.cause)).toBe(true);
      if (Exit.isFailure(collisionExit)) {
        expect(Cause.pretty(collisionExit.cause)).toContain(
          `Duplicate MCP tool ID "${TOOL_SEARCH_NAME}" is already registered.`,
        );
      }
    }),
);

it.effect(
  "enforces live authorization and Worker boundaries on tools/call even after tool_search discovery",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const callers = new Map<ThreadId, ExecutionCallerContext>([
          [baseCaller.threadId, baseCaller],
          [projectlessCaller.threadId, projectlessCaller],
          [roomCaller.threadId, roomCaller],
          [workerCaller.threadId, workerCaller],
        ]);
        let grantDecision: "allow" | "deny" = "allow";
        const handlerCalls = new Map<string, number>();
        const recordCall = (name: string) =>
          McpToolAccess.reads(() =>
            Effect.sync(() => {
              handlerCalls.set(name, (handlerCalls.get(name) ?? 0) + 1);
              return { ok: true };
            }),
          );

        const PolicyToolkit = Toolkit.make(
          Tool.make(CreateBotsToolName, {
            description: "Create bots in the workspace.",
            success: Schema.Struct({ ok: Schema.Boolean }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
          }).annotate(ExodusToolCategoryTag, "bot_management"),
          Tool.make("exodus_submit_output", {
            description: "Submit final output.",
            success: Schema.Struct({ ok: Schema.Boolean }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
          }).annotate(ExodusToolCategoryTag, "conversation_core"),
          Tool.make("pull_request_list", {
            description: "List pull requests in a project.",
            success: Schema.Struct({ ok: Schema.Boolean }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
          }).annotate(ExodusToolCategoryTag, "project_pull_request"),
        );

        const allPolicyToolIds = [
          `mcp__exodus__${CreateBotsToolName}`,
          "mcp__exodus__exodus_submit_output",
          "mcp__exodus__pull_request_list",
          `mcp__exodus__${TOOL_SEARCH_NAME}`,
        ].map((id) => ToolId.make(id));
        const sharedRunId = RunId.make("run:mcp-test");
        const scopes = new Map([
          [
            "mainToken",
            makeExecutionScope({
              id: "mainToken",
              caller: baseCaller,
              allowedToolIds: allPolicyToolIds,
              runId: sharedRunId,
            }),
          ],
          [
            "projectlessToken",
            makeExecutionScope({
              id: "projectlessToken",
              caller: projectlessCaller,
              allowedToolIds: allPolicyToolIds,
              runId: sharedRunId,
            }),
          ],
          [
            "roomToken",
            makeExecutionScope({
              id: "roomToken",
              caller: roomCaller,
              allowedToolIds: allPolicyToolIds,
              runId: sharedRunId,
            }),
          ],
          [
            "workerToken",
            makeExecutionScope({
              id: "workerToken",
              caller: workerCaller,
              allowedToolIds: allPolicyToolIds,
              runId: sharedRunId,
            }),
          ],
        ]);

        const serverLayer = McpHttpServer.layerMcpTransport(
          Layer.mergeAll(
            McpHttpServer.toolkitRegistration(
              PolicyToolkit,
              McpToolAccess.toLayer(PolicyToolkit, {
                [CreateBotsToolName]: recordCall(CreateBotsToolName),
                exodus_submit_output: recordCall("exodus_submit_output"),
                pull_request_list: recordCall("pull_request_list"),
              }),
            ),
            McpHttpServer.layerToolSearch,
          ),
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: (token) => Effect.succeed(scopes.get(token)),
            }),
          ),
          Layer.provide(
            Layer.mock(SourceAuthorization)({
              readLiveCallerByThread: (tid) => Effect.succeed(callers.get(tid)),
              readAuthorizedToolIds: () => Effect.succeed(allPolicyToolIds),
              authorizeProjectAccess: () =>
                Effect.die("Tool exposure must not use write-capable project auth"),
              checkProjectAccessReadOnly: () =>
                Effect.succeed(
                  grantDecision === "allow"
                    ? { decision: "allow" as const, subject: "exodus" as const }
                    : { decision: "deny" as const, reason: "project_grant_missing" as const },
                ),
            }),
          ),
        );

        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const httpClient = yield* HttpClient.HttpClient;
        const openSession = (token: string) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${token}`,
              "t3-tool-exposure": "deferred",
            };
            const initialize = yield* httpClient.post("/mcp", {
              headers,
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
                "application/json",
              ),
            });
            expect(initialize.status).toBe(200);
            const rpc = (method: string, params: object) =>
              httpClient
                .post("/mcp", {
                  headers: {
                    ...headers,
                    "mcp-session-id": initialize.headers["mcp-session-id"]!,
                    "mcp-protocol-version": "2025-06-18",
                  },
                  body: HttpBody.text(
                    JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                    "application/json",
                  ),
                })
                .pipe(
                  Effect.flatMap((response) => response.text),
                  Effect.map((text) =>
                    text
                      .split("\n")
                      .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                      .map(
                        (line) =>
                          JSON.parse(line.replace(/^data: /u, "")) as {
                            id?: number;
                            error?: unknown;
                            result?: {
                              tools?: ReadonlyArray<{ name: string }>;
                              isError?: boolean;
                              structuredContent?: unknown;
                            };
                          },
                      )
                      .find((message) => message.id === 2),
                  ),
                );
            return {
              listed: () =>
                rpc("tools/list", {}).pipe(
                  Effect.map((body) =>
                    (body?.result?.tools ?? []).map((entry) => entry.name).sort(),
                  ),
                ),
              call: (name: string, args: object) => rpc("tools/call", { name, arguments: args }),
            };
          });

        const mainSession = yield* openSession("mainToken");
        expect(yield* mainSession.listed()).toEqual([
          CreateBotsToolName,
          "exodus_submit_output",
          TOOL_SEARCH_NAME,
        ]);

        const discovered = yield* mainSession.call(TOOL_SEARCH_NAME, { query: "pull request" });
        expect(discovered?.result?.structuredContent).toEqual({
          tools: [{ name: "pull_request_list", description: "List pull requests in a project." }],
        });
        expect(yield* mainSession.listed()).toEqual([
          CreateBotsToolName,
          "exodus_submit_output",
          "pull_request_list",
          TOOL_SEARCH_NAME,
        ]);

        const allowedPrCall = yield* mainSession.call("pull_request_list", {});
        expect(allowedPrCall?.error).toBeUndefined();
        expect(allowedPrCall?.result?.structuredContent).toEqual({ ok: true });
        expect(handlerCalls.get("pull_request_list")).toBe(1);

        // Revoking the live project grant immediately blocks further execution, even though the tool was loaded.
        grantDecision = "deny";
        expect(yield* mainSession.listed()).toEqual([
          CreateBotsToolName,
          "exodus_submit_output",
          TOOL_SEARCH_NAME,
        ]);
        const revokedPrCall = yield* mainSession.call("pull_request_list", {});
        expect(revokedPrCall?.error !== undefined || revokedPrCall?.result?.isError === true).toBe(
          true,
        );
        expect(handlerCalls.get("pull_request_list")).toBe(1);

        // Workers cannot discover or directly invoke Main-only bot management tools.
        grantDecision = "allow";
        const workerSession = yield* openSession("workerToken");
        expect(yield* workerSession.listed()).toEqual(["exodus_submit_output", TOOL_SEARCH_NAME]);
        const workerSearch = yield* workerSession.call(TOOL_SEARCH_NAME, { query: "create bots" });
        expect(workerSearch?.result?.structuredContent).toEqual({ tools: [] });
        const workerDeniedCall = yield* workerSession.call(CreateBotsToolName, {});
        expect(
          workerDeniedCall?.error !== undefined || workerDeniedCall?.result?.isError === true,
        ).toBe(true);
        expect(handlerCalls.get(CreateBotsToolName) ?? 0).toBe(0);

        const workerAllowedCall = yield* workerSession.call("exodus_submit_output", {});
        expect(workerAllowedCall?.result?.structuredContent).toEqual({ ok: true });
        expect(handlerCalls.get("exodus_submit_output")).toBe(1);

        // Projectless Main keeps direct Main tools while blocking project-scoped tools at search and call.
        const projectlessSession = yield* openSession("projectlessToken");
        expect(yield* projectlessSession.listed()).toEqual([
          CreateBotsToolName,
          "exodus_submit_output",
          TOOL_SEARCH_NAME,
        ]);
        const projectlessSearch = yield* projectlessSession.call(TOOL_SEARCH_NAME, {
          query: "pull request",
        });
        expect(projectlessSearch?.result?.structuredContent).toEqual({ tools: [] });
        const projectlessDeniedCall = yield* projectlessSession.call("pull_request_list", {});
        expect(
          projectlessDeniedCall?.error !== undefined ||
            projectlessDeniedCall?.result?.isError === true,
        ).toBe(true);
        expect(handlerCalls.get("pull_request_list")).toBe(1);

        // Room members cannot discover or invoke Main-only bot management, yet can discover granted project tools.
        const roomSession = yield* openSession("roomToken");
        expect(yield* roomSession.listed()).toEqual(["exodus_submit_output", TOOL_SEARCH_NAME]);
        const roomBotSearch = yield* roomSession.call(TOOL_SEARCH_NAME, { query: "create bots" });
        expect(roomBotSearch?.result?.structuredContent).toEqual({ tools: [] });
        const roomDeniedBotCall = yield* roomSession.call(CreateBotsToolName, {});
        expect(
          roomDeniedBotCall?.error !== undefined || roomDeniedBotCall?.result?.isError === true,
        ).toBe(true);
        expect(handlerCalls.get(CreateBotsToolName) ?? 0).toBe(0);

        const roomPrSearch = yield* roomSession.call(TOOL_SEARCH_NAME, { query: "pull request" });
        expect(roomPrSearch?.result?.structuredContent).toEqual({
          tools: [{ name: "pull_request_list", description: "List pull requests in a project." }],
        });
        const roomPrCall = yield* roomSession.call("pull_request_list", {});
        expect(roomPrCall?.result?.structuredContent).toEqual({ ok: true });
        expect(handlerCalls.get("pull_request_list")).toBe(2);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
