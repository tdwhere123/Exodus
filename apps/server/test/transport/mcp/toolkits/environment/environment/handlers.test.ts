import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { ToolId, type ExecutionThreadShell } from "@exodus/contracts/execution";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { SourceAuthorization } from "../../../../../../src/access/disclosure/SourceAuthorization.ts";
import { PublicFeedToolName } from "../../../../../../src/access/tool-policy/toolCatalog.ts";
import * as DelegatedFeed from "../../../../../../src/automation/rule/delegatedFeed.ts";
import { CommandAdmission } from "../../../../../../src/execution/binding/CommandAdmission.ts";
import { NewsSource } from "../../../../../../src/observation/subscription/newsSource.ts";
import { mainCaller } from "../../../../../access/session/Authorization.testkit.ts";
import * as Environment from "../../../../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../../../../src/execution/kernel/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../../../../src/execution/threads/ThreadManagementService.ts";
import * as PeerForwarding from "../../../../../../src/host/connection/peer/PeerForwarding.ts";
import * as Settings from "../../../../../../src/host/settings/serverSettings.ts";
import * as McpInvocationContext from "../../../../../../src/protocol/command/McpInvocationContext.ts";
import * as McpToolAccess from "../../../../../../src/transport/mcp/access/McpToolAccess.ts";
import { decodeAsAdvertised } from "../../../../../../src/transport/mcp/transport/specialTools.ts";
import { liveThreadShell } from "../../../access/McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "../../../../../../src/transport/mcp/toolkits/environment/environment/handlers.ts";
import { EnvironmentToolkit } from "../../../../../../src/transport/mcp/toolkits/environment/environment/tools.ts";

const environmentId = EnvironmentId.make("environment:preferences");
const threadId = ThreadId.make("thread:preferences");

it.effect(
  "binds a public follow to the live Main run and discloses only a generic refusal after revocation",
  () =>
    Effect.gen(function* () {
      const runId = RunId.make("run:follow");
      const toolId = ToolId.make(`mcp__exodus__${PublicFeedToolName}`);
      const { threadId, bindingId, botId, generation } = mainCaller;
      const scope = {
        environmentId,
        requestNamespace: "provider:feed",
        thread: {
          threadId,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerSessionId: "provider:feed",
          execution: { runId, bindingId, bindingGeneration: generation },
        },
        executionKind: "bot_main",
        executionToolIds: new Set([toolId]),
        capabilities: new Set(["orchestration" as const]),
        client: undefined,
        issuedAt: 0,
      } satisfies McpInvocationContext.McpInvocationScope;
      let checks = 0;
      let revoke = false;
      let stale = false;
      using follow = vi
        .spyOn(DelegatedFeed, "followPublicFeed")
        .mockImplementation(({ runId: current, verifyCaller }) =>
          Effect.gen(function* () {
            expect(current).toBe(runId);
            const first = yield* verifyCaller;
            if (!first) return yield* Effect.fail({ _tag: "permission_denied" } as const);
            expect(first).toEqual({ botId, bindingId, generation });
            if (!(yield* verifyCaller))
              return yield* Effect.fail({ _tag: "target_invalidated" } as const);
            return { status: "saved" } as const;
          }),
        );
      const dependencies = Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        Layer.mock(CommandAdmission)({}),
        Layer.mock(EnvironmentSourceRegistry)({ definitions: [] }),
        Layer.mock(NewsSource)({ stored: () => undefined }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(liveThreadShell(threadId, { activeRunId: runId })),
        }),
        Layer.mock(SourceAuthorization)({
          readAuthorizedToolIds: (credential) => {
            expect(credential.execution).toEqual(scope.thread.execution);
            checks++;
            return Effect.succeed(revoke && checks === 2 ? [] : [toolId]);
          },
          readLiveCallerByThread: () =>
            Effect.succeed(stale ? { ...mainCaller, generation: generation + 1 } : mainCaller),
        }),
      );
      yield* Effect.gen(function* () {
        const toolkit = yield* EnvironmentToolkit;
        const invoke = (caller: McpInvocationContext.McpInvocationScope = scope) =>
          toolkit.handle(PublicFeedToolName, {}).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((results) => results.at(-1)?.result),
            Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
          );
        expect(yield* invoke()).toEqual({ status: "saved" });
        expect(checks).toBe(2);
        checks = 0;
        revoke = true;
        const refused = yield* invoke();
        expect(refused).toMatchObject({
          code: "capability_denied",
          message: "Ask the user to confirm this public feed manually.",
        });
        expect(checks).toBe(2);
        stale = true;
        expect(yield* invoke()).toEqual(refused);
        expect(yield* invoke({ ...scope, thread: { ...scope.thread, subagent: true } })).toEqual(
          refused,
        );
        expect(yield* invoke({ ...scope, executionToolIds: new Set() })).toEqual(refused);
        expect(yield* invoke({ ...scope, executionKind: "bot_fork" })).toEqual(refused);
        expect(follow).toHaveBeenCalledTimes(3);
      }).pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
            Layer.provideMerge(dependencies),
          ),
        ),
      );
    }),
);

it.effect("refuses a preferences update when the caller's turn ends while it waits", () =>
  Effect.gen(function* () {
    const caller = yield* Ref.make<ExecutionThreadShell>(liveThreadShell(threadId));
    const updates = yield* Ref.make(0);
    const checked = yield* Deferred.make<void>();
    const layerDependencies = Layer.mergeAll(
      ThreadCommandExecutor.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:preferences",
        thread: {
          threadId,
          providerSessionId: "provider:preferences",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () =>
          Ref.get(caller).pipe(Effect.tap(() => Deferred.succeed(checked, undefined))),
      }),
      Layer.mock(Environment.ServerEnvironment)({
        getDescriptor: Effect.succeed({
          environmentId,
          label: "Test",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        }),
      }),
      Layer.mock(Settings.ServerSettingsService)({
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        updateSettings: () =>
          Ref.update(updates, (count) => count + 1).pipe(Effect.as(DEFAULT_SERVER_SETTINGS)),
      }),
    );
    yield* Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holder = yield* executor
        .withLock(
          threadId,
          Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(held);
      const update = yield* toolkit
        .handle("exodus_environment_preferences_update", { newWorktreesStartFromOrigin: true })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.forkChild);
      yield* Deferred.await(checked);
      yield* Ref.update(caller, (shell) => ({ ...shell, activeRunId: null }));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      const result = yield* Fiber.join(update);
      expect(result.at(-1)?.result).toMatchObject({ code: "parent_not_active" });
      expect(yield* Ref.get(updates)).toBe(0);
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  }),
);

it("keeps MCP preference output allowlisted and Unicode-bounded", () => {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    privateCredential: "must-not-escape",
    sourceControlWritingStyle: {
      ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
      customInstructions: "🙂".repeat(4001),
    },
  };
  const result = EnvironmentHandlers.preferences(settings);
  expect(result).not.toHaveProperty("privateCredential");
  expect(result).not.toHaveProperty("providers");
  expect(result.sourceControlWritingStyle).toMatchObject({
    customInstructions: "🙂".repeat(4000),
    truncated: true,
  });
});

const linkedEnvironmentId = EnvironmentId.make("environment:linked");
const environmentDescriptor = {
  environmentId,
  label: "Here",
  platform: { os: "linux" as const, arch: "x64" as const },
  serverVersion: "0.0.0",
  capabilities: { repositoryIdentity: false },
};
const currentEnvironmentRead = {
  environmentId,
  label: "Here",
  serverVersion: "0.0.0",
  platform: environmentDescriptor.platform,
  preferences: EnvironmentHandlers.preferences(DEFAULT_SERVER_SETTINGS),
};
const environmentReadThread = {
  threadId,
  providerSessionId: "provider:environment-read",
  providerInstanceId: ProviderInstanceId.make("codex"),
};
const environmentReadScope = (
  extras: Partial<McpInvocationContext.McpInvocationScope> = {},
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider:environment-read",
  thread: environmentReadThread,
  capabilities: new Set(["orchestration" as const]),
  client: undefined,
  issuedAt: 0,
  ...extras,
});

const environmentReadLayer = (input: {
  readonly scope: McpInvocationContext.McpInvocationScope;
  readonly descriptor?: typeof environmentDescriptor;
  readonly forwarding?: Layer.Layer<PeerForwarding.PeerForwarding>;
}) => {
  const dependencies = Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, input.scope),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
    }),
    Layer.mock(Environment.ServerEnvironment)({
      getDescriptor: Effect.succeed(input.descriptor ?? environmentDescriptor),
    }),
    Layer.mock(Settings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    }),
    ThreadCommandExecutor.layer,
    NodeSqliteClient.layer({ filename: ":memory:" }),
    Layer.mock(CommandAdmission)({}),
    Layer.mock(EnvironmentSourceRegistry)({ definitions: [] }),
    Layer.mock(NewsSource)({ stored: () => undefined }),
    Layer.mock(SourceAuthorization)({}),
  );
  return McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
    Layer.provideMerge(
      input.forwarding === undefined
        ? dependencies
        : Layer.mergeAll(dependencies, input.forwarding),
    ),
  );
};

const readEnvironment = (args: { readonly environmentId?: EnvironmentId } = {}) =>
  EnvironmentToolkit.pipe(
    Effect.flatMap((toolkit) =>
      toolkit.handle("exodus_environment_read", args).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((results) => results.at(-1)?.result),
      ),
    ),
  );

it("accepts empty environment_read arguments at the advertised MCP contract", () => {
  const decode = Schema.decodeUnknownResult(
    decodeAsAdvertised(EnvironmentToolkit).tools.exodus_environment_read.parametersSchema,
  );
  expect(Result.isSuccess(decode({}))).toBe(true);
  expect(Result.isSuccess(decode({ environmentId: linkedEnvironmentId }))).toBe(true);
});

it.effect("reads the current environment and checks caller identity before leaving it", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const read = (args: { readonly environmentId?: EnvironmentId } = {}) =>
      toolkit.handle("exodus_environment_read", args).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((results) => results.at(-1)?.result),
      );
    expect(yield* read()).toEqual(currentEnvironmentRead);
    expect(yield* read({ environmentId })).toEqual(currentEnvironmentRead);
  }).pipe(
    Effect.provide(
      environmentReadLayer({
        scope: environmentReadScope({
          thread: {
            ...environmentReadThread,
            execution: {
              runId: RunId.make("run:environment-read"),
              bindingId: mainCaller.bindingId,
              bindingGeneration: mainCaller.generation,
            },
          },
          executionKind: "bot_main",
        }),
        forwarding: Layer.mock(PeerForwarding.PeerForwarding)({
          call: () => Effect.die("current environment must not forward"),
        }),
      }),
    ),
  ),
);

it.effect("refuses another environment's credential on this host", () =>
  readEnvironment().pipe(
    Effect.map((result) =>
      expect(result).toMatchObject({
        code: "capability_denied",
        message: "This credential belongs to another environment.",
      }),
    ),
    Effect.provide(
      environmentReadLayer({
        scope: environmentReadScope(),
        descriptor: {
          ...environmentDescriptor,
          environmentId: EnvironmentId.make("environment:elsewhere"),
        },
      }),
    ),
  ),
);

it.effect("keeps a protected execution from reading a linked environment", () =>
  readEnvironment({ environmentId: linkedEnvironmentId }).pipe(
    Effect.map((result) =>
      expect(result).toMatchObject({
        code: "capability_denied",
        message: "A protected execution cannot use local project grants in a linked environment.",
      }),
    ),
    Effect.provide(
      environmentReadLayer({
        scope: environmentReadScope({
          thread: {
            ...environmentReadThread,
            execution: {
              runId: RunId.make("run:environment-read"),
              bindingId: mainCaller.bindingId,
              bindingGeneration: mainCaller.generation,
            },
          },
          executionKind: "bot_main",
        }),
        forwarding: Layer.mock(PeerForwarding.PeerForwarding)({
          call: () => Effect.die("protected execution must not forward"),
        }),
      }),
    ),
  ),
);

it.effect(
  "forwards environment_read to a linked environment when the caller is not a protected run",
  () =>
    readEnvironment({ environmentId: linkedEnvironmentId }).pipe(
      Effect.map((result) =>
        expect(result).toEqual({
          ...currentEnvironmentRead,
          environmentId: linkedEnvironmentId,
          label: "Linked",
        }),
      ),
      Effect.provide(
        environmentReadLayer({
          scope: environmentReadScope(),
          forwarding: Layer.mock(PeerForwarding.PeerForwarding)({
            call: (_scope, _tool, target) =>
              Effect.succeed({
                ...currentEnvironmentRead,
                environmentId: target,
                label: "Linked",
              } as never),
          }),
        }),
      ),
    ),
);

it.effect("refuses a linked environment_read when this host cannot reach links", () =>
  readEnvironment({ environmentId: linkedEnvironmentId }).pipe(
    Effect.map((result) =>
      expect(result).toMatchObject({
        code: "orchestration_error",
        message: "This environment cannot reach linked environments.",
      }),
    ),
    Effect.provide(environmentReadLayer({ scope: environmentReadScope() })),
  ),
);

it.effect("refuses a linked environment_read when linked environments are off", () =>
  readEnvironment({ environmentId: linkedEnvironmentId }).pipe(
    Effect.map((result) =>
      expect(result).toMatchObject({
        code: "capability_denied",
        message: PeerForwarding.linkedEnvironmentsOff.message,
      }),
    ),
    Effect.provide(
      environmentReadLayer({
        scope: environmentReadScope({ linkedEnvironments: false }),
        forwarding: Layer.mock(PeerForwarding.PeerForwarding)({
          call: () => Effect.die("disabled links must not forward"),
        }),
      }),
    ),
  ),
);
