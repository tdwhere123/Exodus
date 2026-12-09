import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { DEFAULT_SERVER_SETTINGS, type ServerProvider } from "@exodus/contracts/host";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import type { Project } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";

import { makeCallerContext } from "../../../../src/transport/mcp/access/callerContext.ts";
import type { McpInvocationScope } from "../../../../src/protocol/command/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../access/McpToolAccess.testkit.ts";
import {
  makeCapabilities,
  requireAdvertisedModel,
  withWorkspaceModels,
} from "../../../../src/transport/mcp/orchestrator/capabilities.ts";

const piInstanceId = ProviderInstanceId.make("pi");
const secondaryPiId = ProviderInstanceId.make("pi-work");
const projectId = ProjectId.make("project:capabilities");
const parentThreadId = ThreadId.make("thread:capabilities-parent");
const isoNow = "2026-09-13T00:00:00.000Z";

const makeScope = (overrides?: Partial<McpInvocationScope>): McpInvocationScope => ({
  environmentId: EnvironmentId.make("env:capabilities"),
  requestNamespace: "provider-session:capabilities",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session:capabilities",
    providerInstanceId: piInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  ...overrides,
});

const makeProvider = (overrides?: Partial<ServerProvider>): ServerProvider => ({
  instanceId: piInstanceId,
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  installed: true,
  version: "1.2.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-13T00:00:00.000Z",
  models: [
    {
      slug: "openai/gpt-5.4",
      name: "GPT-5.4",
      aliases: ["gpt-5.4"],
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Effort",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "High", isDefault: true },
            ],
          },
          { id: "fast", label: "Fast", type: "boolean" },
        ],
      },
    },
  ],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const makeParent = (overrides?: {
  readonly worktreePath?: string | null;
  readonly model?: string;
  readonly options?: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>;
}): OrchestrationV2ThreadProjection => {
  const shell = {
    ...liveThreadShell(parentThreadId),
    projectId,
    providerInstanceId: piInstanceId,
    worktreePath: overrides?.worktreePath ?? null,
    modelSelection: {
      instanceId: piInstanceId,
      model: overrides?.model ?? "openai/gpt-5.4",
      ...(overrides?.options === undefined ? {} : { options: overrides.options }),
    },
  };
  return idleThreadProjection(shell);
};

const makeProject = (workspaceRoot: string): Project => ({
  id: projectId,
  title: "Capabilities project",
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: isoNow,
  updatedAt: isoNow,
  deletedAt: null,
});

describe("capabilities", () => {
  it("applies workspace snapshot models only when cwd matches", () => {
    const folderModel = {
      slug: "local/custom",
      name: "Local Custom",
      isCustom: false,
      capabilities: null,
    };
    const provider = makeProvider({
      workspaceSnapshots: [
        {
          cwd: "/repo/a",
          checkedAt: "2026-09-13T00:00:00.000Z",
          slashCommands: [],
          skills: [],
          models: [folderModel],
        },
      ],
    });

    assert.deepEqual(withWorkspaceModels([provider], undefined), [provider]);
    assert.deepEqual(withWorkspaceModels([provider], "/repo/other"), [provider]);
    assert.deepEqual(withWorkspaceModels([provider], "/repo/a")[0]?.models, [folderModel]);
  });

  it.effect(
    "requireAdvertisedModel matches aliases, empty catalogs, hints, and minVersion errors",
    () =>
      Effect.gen(function* () {
        yield* requireAdvertisedModel(makeProvider({ models: [] }), "any-slug");
        yield* requireAdvertisedModel(makeProvider(), "GPT-5.4");

        const hintError = yield* requireAdvertisedModel(
          makeProvider({
            models: [
              { slug: "openrouter/gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null },
            ],
          }),
          "openai/gpt-5.4",
        ).pipe(Effect.flip);
        assert.equal(hintError.code, "model_unavailable");
        assert.include(hintError.message, "Did you mean openrouter/gpt-5.4?");

        const upgradeError = yield* requireAdvertisedModel(
          makeProvider({
            version: "1.0.0",
            installedVersion: null,
            updateRequiredModels: [
              { slug: "future-model", name: "Future Model", minVersion: "2.0.0" },
            ],
          }),
          "future-model",
        ).pipe(Effect.flip);
        assert.equal(upgradeError.code, "model_unavailable");
        assert.include(upgradeError.message, "at v2.0.0 or newer");
        assert.include(upgradeError.message, "v1.0.0");
      }),
  );

  it.effect("resolveTargetRechecking refreshes stale snapshots and validates options", () =>
    Effect.gen(function* () {
      const parent = makeParent({
        options: [
          { id: "effort", value: "high" },
          { id: "stale", value: true },
        ],
      });
      const initialProvider = makeProvider();
      const refreshedProvider = makeProvider({
        models: [
          ...initialProvider.models,
          { slug: "openai/gpt-5.5", name: "GPT-5.5", isCustom: false, capabilities: null },
        ],
      });
      const scanned: Array<string> = [];
      const callerContext = makeCallerContext({
        getThreadRecords: () => Effect.succeed(parent),
        getThreadShell: () => Effect.succeed(null),
        getProjectThreadRecords: () => Effect.succeed(parent),
      });
      const service = makeCapabilities({
        threadManagement: {
          assertProviderInstanceEnabled: () => Effect.void,
          isProviderInstanceEnabledForProject: () => Effect.succeed(true),
        },
        callerContext,
        providerRegistry: {
          getProviders: Effect.succeed([initialProvider]),
          refreshInstance: () => Effect.succeed([initialProvider]),
          refreshWorkspaceSnapshot: ({ cwd }) => {
            scanned.push(cwd);
            return Effect.succeed([
              {
                ...initialProvider,
                workspaceSnapshots: [
                  {
                    cwd,
                    checkedAt: "2026-09-13T00:00:00.000Z",
                    slashCommands: [],
                    skills: [],
                    models: refreshedProvider.models,
                  },
                ],
              },
            ]);
          },
        },
        providerAdapters: { list: () => Effect.succeed([piInstanceId]) },
        projects: {
          getById: () => Effect.succeedSome(makeProject("/repo/work")),
          workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
        },
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
      });

      const inherited = yield* service.resolveTargetRechecking({
        parent,
        target: undefined,
        providers: [initialProvider],
        cwd: "/repo/work",
      });
      assert.deepEqual(inherited.modelSelection, {
        instanceId: piInstanceId,
        model: "openai/gpt-5.4",
        options: [{ id: "effort", value: "high" }],
      });

      const cleared = yield* service.resolveTargetRechecking({
        parent,
        target: { options: [] },
        providers: [initialProvider],
        cwd: "/repo/work",
      });
      assert.deepEqual(cleared.modelSelection.options, []);

      const rechecked = yield* service.resolveTargetRechecking({
        parent,
        target: { model: "openai/gpt-5.5" },
        providers: [initialProvider],
        cwd: "/repo/work",
      });
      assert.equal(rechecked.modelSelection.model, "openai/gpt-5.5");
      assert.deepEqual(scanned, ["/repo/work"]);

      const invalidOption = yield* service
        .resolveTargetRechecking({
          parent,
          target: { options: [{ id: "fast", value: "yes" }] },
          providers: [initialProvider],
          cwd: "/repo/work",
        })
        .pipe(Effect.flip);
      assert.equal(invalidOption.code, "invalid_request");
      assert.include(invalidOption.message, "expects a boolean value");
    }),
  );

  it.effect("capabilities scans unscanned enabled workspaces and enforces project enablement", () =>
    Effect.gen(function* () {
      const parent = makeParent({
        worktreePath: "/repo/wt",
        options: [
          { id: "effort", value: "high" },
          { id: "obsolete", value: "x" },
        ],
      });
      const primary = makeProvider();
      const disabledForProject = makeProvider({ instanceId: secondaryPiId });
      let providers = [primary, disabledForProject];
      const scannedInstances: Array<ProviderInstanceId> = [];
      const callerContext = makeCallerContext({
        getThreadRecords: () => Effect.succeed(parent),
        getThreadShell: () => Effect.succeed(null),
        getProjectThreadRecords: () => Effect.succeed(parent),
      });
      const service = makeCapabilities({
        threadManagement: {
          assertProviderInstanceEnabled: () => Effect.void,
          isProviderInstanceEnabledForProject: () => Effect.succeed(true),
        },
        callerContext,
        providerRegistry: {
          getProviders: Effect.sync(() => providers),
          refreshInstance: () => Effect.sync(() => providers),
          refreshWorkspaceSnapshot: ({ instanceId, cwd }) =>
            Effect.sync(() => {
              scannedInstances.push(instanceId);
              providers = providers.map((entry) =>
                entry.instanceId === instanceId
                  ? {
                      ...entry,
                      workspaceSnapshots: [
                        {
                          cwd,
                          checkedAt: "2026-09-13T00:00:00.000Z",
                          slashCommands: [],
                          skills: [],
                          models: [
                            ...entry.models,
                            {
                              slug: "folder/only",
                              name: "Folder Only",
                              isCustom: false,
                              capabilities: null,
                            },
                          ],
                        },
                      ],
                    }
                  : entry,
              );
              return providers;
            }),
        },
        providerAdapters: { list: () => Effect.succeed([piInstanceId, secondaryPiId]) },
        projects: {
          getById: () => Effect.succeedNone,
          workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
        },
        serverSettings: {
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            providerInstances: {
              [secondaryPiId]: { driver: ProviderDriverKind.make("pi"), enabled: true },
            },
            projectSettingsOverrides: {
              [projectId]: {
                providerInstances: { [secondaryPiId]: { enabled: false } },
              },
            },
          }),
        },
      });

      const result = yield* service.capabilities(makeScope());
      assert.deepEqual(scannedInstances, [piInstanceId, secondaryPiId]);
      assert.deepEqual(result.inheritedOptions, [{ id: "effort", value: "high" }]);
      assert.equal(result.providers[0]?.canRunChildTask, true);
      assert.include(
        (result.providers[0]?.models ?? []).map((model) => model.id),
        "folder/only",
      );
      assert.equal(result.providers[1]?.canRunChildTask, false);
      assert.deepEqual(result.providers[1]?.constraints, ["Provider instance is disabled."]);
      yield* service.assertTargetEnabledForProject(parent, CommandId.make("cmd:1"), {
        modelSelection: { instanceId: piInstanceId, model: "openai/gpt-5.4" },
        supportedRuntimeModes: undefined,
      });
    }),
  );
});
