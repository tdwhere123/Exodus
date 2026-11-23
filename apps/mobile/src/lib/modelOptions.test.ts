import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
  type ServerConfig,
  type ServerSettings,
} from "@t3tools/contracts";

import {
  buildModelOptions,
  describeUnavailableModelSelection,
  groupByProvider,
  isModelSelectionUnavailable,
  resolveDefaultableModelSelection,
  resolveNewTaskModelSelection,
  resolveSelectableModelSelection,
  withStoredThreadModelOptions,
  type ModelOption,
} from "./modelOptions";
import { groupModelsBySubProvider } from "@t3tools/client-runtime/providerSubProviders";

function piProvider(
  instanceId: string,
  overrides: Record<string, unknown> = {},
): ServerConfig["providers"][number] {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("pi"),
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: [{ slug: "test", name: "Test", capabilities: null }],
    ...overrides,
  } as unknown as ServerConfig["providers"][number];
}

describe("mobile model options", () => {
  it("distinguishes same-name Pi models without changing their routing", () => {
    const sources = [
      { id: "anthropic", label: "Anthropic" },
      { id: "openai", label: "OpenAI" },
      { id: "openrouter", label: "OpenRouter" },
    ];
    const config = {
      providers: [
        {
          instanceId: "pi_work",
          driver: "pi",
          displayName: "Pi Work",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: sources.map((source) => ({
            slug: `${source.id}/claude-fable-5`,
            name: "Claude Fable 5",
            subProvider: source.label,
            isCustom: false,
            capabilities: null,
          })),
        },
      ],
    } as unknown as ServerConfig;
    const selection = {
      instanceId: ProviderInstanceId.make("pi_work"),
      model: "openai/claude-fable-5",
    };

    const options = buildModelOptions(config, selection, undefined, null);

    expect(options).toMatchObject(
      sources.map((source) => ({
        key: `pi_work:${source.id}/claude-fable-5`,
        label: "Claude Fable 5",
        subtitle: source.label,
        providerLabel: "Pi Work",
        selection: {
          instanceId: "pi_work",
          model: `${source.id}/claude-fable-5`,
        },
      })),
    );
    expect(groupByProvider(options)).toEqual([
      { providerKey: "pi_work", providerLabel: "Pi Work", models: options },
    ]);
  });

  it("groups Pi models under its backends, keeping a signed-out backend", () => {
    const subProviders = [
      { name: "OpenAI" },
      { name: "Anthropic", unavailableReason: "Signed out." },
    ];
    const config = {
      providers: [
        {
          instanceId: "pi",
          driver: "pi",
          displayName: "Pi",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          subProviders,
          models: [
            { slug: "default", name: "Default (gpt-5.5)", isCustom: false, capabilities: null },
            {
              slug: "openai:gpt-5.5",
              name: "gpt-5.5",
              subProvider: "OpenAI",
              isCustom: false,
              capabilities: null,
            },
          ],
        },
      ],
    } as unknown as ServerConfig;

    const [group] = groupByProvider(buildModelOptions(config, null, undefined, null));
    expect(group?.subProviders).toEqual(subProviders);
    const { ungrouped, groups } = groupModelsBySubProvider(
      group?.models ?? [],
      group?.subProviders ?? [],
      (option) => option.subtitle,
    );
    expect(ungrouped.map((option) => option.key)).toEqual(["pi:default"]);
    expect(groups.map(({ subProvider, models }) => [subProvider.name, models.length])).toEqual([
      ["OpenAI", 1],
      ["Anthropic", 0],
    ]);
  });

  it("does not materialize catalog defaults for missing stored options", () => {
    const config = {
      providers: [
        {
          instanceId: "pi",
          driver: "pi",
          displayName: "Pi",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [
            {
              slug: "gpt-test",
              name: "GPT Test",
              isCustom: false,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "serviceTier",
                    label: "Service Tier",
                    type: "select",
                    options: [
                      { id: "default", label: "Standard", isDefault: true },
                      { id: "priority", label: "Fast" },
                    ],
                    currentValue: "default",
                  },
                ],
              },
            },
          ],
        },
      ],
    } as unknown as ServerConfig;

    const [option] = buildModelOptions(
      config,
      {
        instanceId: ProviderInstanceId.make("pi"),
        model: "gpt-test",
      },
      undefined,
      null,
    );

    expect(option?.capabilities?.optionDescriptors?.[0]?.id).toBe("serviceTier");
    expect(option?.selection.options).toBeUndefined();

    const [emptyOption] = buildModelOptions(
      config,
      {
        instanceId: ProviderInstanceId.make("pi"),
        model: "gpt-test",
        options: [],
      },
      undefined,
      null,
    );
    expect(emptyOption?.selection).toEqual(option?.selection);

    const [explicitOption] = buildModelOptions(
      config,
      {
        instanceId: ProviderInstanceId.make("pi"),
        model: "gpt-test",
        options: [{ id: "serviceTier", value: "priority" }],
      },
      undefined,
      null,
    );
    expect(explicitOption?.selection.options).toEqual([{ id: "serviceTier", value: "priority" }]);
  });

  it("carries a thread's stored options onto an optionless pick of its own model", () => {
    const pi = ProviderInstanceId.make("pi");
    const stored: ModelSelection = {
      instanceId: pi,
      model: "gpt-5.4",
      options: [{ id: "effort", value: "high" }],
    };
    expect(withStoredThreadModelOptions({ instanceId: pi, model: stored.model }, stored)).toEqual(
      stored,
    );
    const remembered: ModelSelection = { ...stored, options: [{ id: "effort", value: "low" }] };
    expect(withStoredThreadModelOptions(remembered, stored)).toBe(remembered);
    const otherInstance: ModelSelection = {
      instanceId: ProviderInstanceId.make("pi_work"),
      model: stored.model,
    };
    expect(withStoredThreadModelOptions(otherInstance, stored)).toBe(otherInstance);
    const otherModel: ModelSelection = { instanceId: pi, model: "gpt-5.5" };
    expect(withStoredThreadModelOptions(otherModel, stored)).toBe(otherModel);
  });

  it("limits existing threads to their continuation group while new tasks keep every Pi instance", () => {
    const providers = ["pi", "pi_work"].map((instanceId) =>
      piProvider(instanceId, { continuation: { groupKey: instanceId } }),
    );
    const config = { providers } as unknown as ServerConfig;
    const selection = { instanceId: ProviderInstanceId.make("pi"), model: "test" };

    expect(
      buildModelOptions(config, selection, undefined, null).map((option) => option.providerKey),
    ).toEqual(["pi", "pi_work"]);
    expect(buildModelOptions(config, selection, selection.instanceId, null)).toEqual(
      buildModelOptions(config, selection, undefined, null).filter(
        (option) => option.providerKey === "pi",
      ),
    );
  });

  it("keeps Pi accounts in the continuation group and excludes other instances", () => {
    const config = {
      providers: [
        { instanceId: "pi", driver: "pi", continuation: { groupKey: "shared" } },
        { instanceId: "pi_work", driver: "pi", continuation: { groupKey: "shared" } },
        { instanceId: "pi_other", driver: "pi", continuation: { groupKey: "other" } },
        { instanceId: "claude", driver: "claudeAgent", continuation: { groupKey: "shared" } },
      ].map((provider) => piProvider(provider.instanceId, provider)),
    } as unknown as ServerConfig;
    expect(
      buildModelOptions(config, null, ProviderInstanceId.make("pi"), null).map(
        (option) => option.providerKey,
      ),
    ).toEqual(["pi", "pi_work"]);
  });

  it("leaves non-Pi runtimes out of the picker", () => {
    const config = {
      providers: [
        piProvider("pi"),
        piProvider("codex", { driver: "codex" }),
        piProvider("google", { driver: "antigravity" }),
      ],
    } as unknown as ServerConfig;
    expect(
      buildModelOptions(config, null, undefined, null).map((option) => option.providerKey),
    ).toEqual(["pi"]);
    expect(
      buildModelOptions(config, null, ProviderInstanceId.make("codex"), null).map(
        (option) => option.providerKey,
      ),
    ).toEqual([]);
  });

  it("carries account badges into catalog and saved fallback models", () => {
    const config = {
      providers: [
        piProvider("pi", { displayName: "Personal" }),
        piProvider("pi_work", { displayName: "Work", accentColor: "#123456" }),
      ],
    } as unknown as ServerConfig;
    const selection = { instanceId: ProviderInstanceId.make("pi_work"), model: "saved" };
    const options = buildModelOptions(config, selection, undefined, null);
    expect(options[0]?.providerBadge).toEqual({ displayName: "Personal", showBadge: true });
    expect(options[1]?.providerBadge).toEqual({
      displayName: "Work",
      accentColor: "#123456",
      showBadge: true,
    });
    expect(options[2]?.providerBadge).toEqual(options[1]?.providerBadge);
    expect(
      buildModelOptions(
        { ...config, providers: config.providers.slice(0, 1) },
        null,
        undefined,
        null,
      )[0]?.providerBadge?.showBadge,
    ).toBe(false);
  });

  it("rejects stored selections whose provider is not usable", () => {
    const config = {
      providers: [
        piProvider("pi", { models: [] }),
        piProvider("pi_work", { enabled: false, models: [] }),
      ],
    } as unknown as ServerConfig;

    const usable = {
      instanceId: ProviderInstanceId.make("pi"),
      model: "gpt-5.6-sol",
    };
    const disabled = {
      instanceId: ProviderInstanceId.make("pi_work"),
      model: "gpt-5.6-sol",
    };
    const removed = {
      instanceId: ProviderInstanceId.make("pi_personal"),
      model: "gpt-5.6-sol",
    };

    expect(resolveSelectableModelSelection(config, usable, null)).toBe(usable);
    expect(resolveSelectableModelSelection(config, disabled, null)).toBeNull();
    expect(resolveSelectableModelSelection(config, removed, null)).toBeNull();
    expect(isModelSelectionUnavailable(config, disabled, null)).toBe(true);
    expect(isModelSelectionUnavailable(config, removed, null)).toBe(false);
    expect(resolveSelectableModelSelection(null, disabled, null)).toBe(disabled);
  });

  it("keeps legacy models out of implicit defaults", () => {
    const config = {
      providers: [
        piProvider("pi", {
          displayName: "Pi",
          models: [
            { slug: "gpt-5.6-sol", name: "GPT-5.6 Sol", isCustom: false, capabilities: null },
            {
              slug: "gpt-5.4",
              name: "GPT-5.4",
              isCustom: false,
              isLegacy: true,
              capabilities: null,
            },
          ],
        }),
      ],
    } as unknown as ServerConfig;

    const current = { instanceId: ProviderInstanceId.make("pi"), model: "gpt-5.6-sol" };
    const legacy = { instanceId: ProviderInstanceId.make("pi"), model: "gpt-5.4" };

    expect(resolveDefaultableModelSelection(config, current, null)).toBe(current);
    expect(resolveDefaultableModelSelection(config, legacy, null)).toBeNull();
    expect(resolveDefaultableModelSelection(null, legacy, null)).toBe(legacy);
  });

  it("resolves new tasks from draft, project, sticky, then provider defaults", () => {
    const draft = { instanceId: ProviderInstanceId.make("pi"), model: "draft" };
    const project = { instanceId: ProviderInstanceId.make("pi"), model: "project" };
    const sticky = { instanceId: ProviderInstanceId.make("pi"), model: "sticky" };
    const providerDefault = {
      selection: { instanceId: ProviderInstanceId.make("pi"), model: "default" },
      isDefault: true,
    } as ModelOption;
    const resolve = (
      draftSelection: ModelSelection | null,
      projectDefaultSelection: ModelSelection | null,
      stickySelection: ModelSelection | null,
    ) =>
      resolveNewTaskModelSelection({
        draftSelection,
        projectDefaultSelection,
        stickySelection,
        modelOptions: [providerDefault],
      });

    expect(resolve(draft, project, sticky)).toBe(draft);
    expect(resolve(null, project, sticky)).toBe(project);
    expect(resolve(null, null, sticky)).toBe(sticky);
    expect(resolve(null, null, null)).toBe(providerDefault.selection);

    const unavailable = { ...providerDefault, isUnavailable: true };
    expect(
      resolveNewTaskModelSelection({
        draftSelection: null,
        projectDefaultSelection: null,
        stickySelection: null,
        modelOptions: [unavailable],
      }),
    ).toBeNull();
  });

  describe("project-aware enablement", () => {
    const projectId = ProjectId.make("project-a");
    const instanceId = ProviderInstanceId.make("pi_work");

    function configWith(settings: ServerSettings): ServerConfig {
      return {
        providers: [
          piProvider(instanceId, {
            displayName: "Pi Work",
            models: [{ slug: "model-a", name: "Model A", isCustom: false, capabilities: null }],
          }),
        ],
        settings,
      } as unknown as ServerConfig;
    }

    it("refuses to send a model the project turned off", () => {
      const settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make("pi"), enabled: true },
        },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      };
      const selection = { instanceId, model: "model-a" };

      expect(isModelSelectionUnavailable(configWith(settings), selection, projectId)).toBe(true);
      expect(isModelSelectionUnavailable(configWith(settings), selection, null)).toBe(false);
    });

    it("hides an instance the project disables even though the machine enables it", () => {
      const settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make("pi"), enabled: true },
        },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      };

      expect(buildModelOptions(configWith(settings), null, undefined, projectId)).toEqual([]);
    });

    it("hides a machine-disabled instance for a project with no override, even though another project's keep-alive left it running", () => {
      const otherProjectId = ProjectId.make("project-b");
      const settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make("pi"), enabled: false },
        },
        projectSettingsOverrides: {
          [otherProjectId]: { providerInstances: { [instanceId]: { enabled: true } } },
        },
      };

      expect(buildModelOptions(configWith(settings), null, undefined, projectId)).toEqual([]);
    });

    it("refuses to send an instance the project merely inherits as disabled, not just an explicit override", () => {
      const settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make("pi"), enabled: false },
        },
      };
      const selection = { instanceId, model: "model-a" };

      expect(isModelSelectionUnavailable(configWith(settings), selection, projectId)).toBe(true);
      expect(
        describeUnavailableModelSelection(configWith(settings), selection, projectId).title,
      ).toBe("Model turned off for this project");
      expect(isModelSelectionUnavailable(configWith(settings), selection, null)).toBe(true);
    });

    it("marks a project-disabled instance's fallback selection unavailable instead of reviving it", () => {
      const settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make("pi"), enabled: true },
        },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      };
      const fallback = { instanceId, model: "model-a" };

      const options = buildModelOptions(configWith(settings), fallback, undefined, projectId);

      expect(options).toHaveLength(1);
      expect(options[0]).toMatchObject({ selection: fallback, isUnavailable: true });
    });
  });
});

describe("synchronized mobile model visibility", () => {
  const provider = ProviderInstanceId.make("pi_work");
  const other = ProviderInstanceId.make("pi_personal");
  const models = [
    { slug: "hidden", name: "Hidden", isCustom: false, capabilities: null },
    { slug: "first", name: "First", isCustom: false, capabilities: null },
    { slug: "second", name: "Second", isCustom: false, capabilities: null },
    { slug: "custom", name: "Custom", isCustom: true, capabilities: null },
  ];
  const config = {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [provider]: { driver: ProviderDriverKind.make("pi"), enabled: true },
        [other]: { driver: ProviderDriverKind.make("pi"), enabled: true },
      },
      providerModelPreferences: {
        [provider]: {
          hiddenModels: ["hidden", "custom", "missing"],
          modelOrder: ["second", "first"],
        },
      },
    },
    providers: [provider, other].map((instanceId) =>
      piProvider(instanceId, {
        continuation: { groupKey: instanceId },
        models,
      }),
    ),
  } as unknown as ServerConfig;

  it("applies server visibility and ordering independently to each provider instance", () => {
    const options = buildModelOptions(config, null, undefined, null);
    expect(
      options
        .filter((option) => option.providerKey === provider)
        .map((option) => option.selection.model),
    ).toEqual(["second", "first", "custom"]);
    expect(
      options
        .filter((option) => option.providerKey === other)
        .map((option) => option.selection.model),
    ).toEqual(["hidden", "first", "second", "custom"]);
  });

  it("exposes hidden built-ins for management without offering custom visibility controls", () => {
    const options = buildModelOptions(
      config,
      { instanceId: provider, model: "hidden" },
      provider,
      null,
      true,
    );
    expect(options.map((option) => option.selection.model)).toEqual([
      "second",
      "first",
      "hidden",
      "custom",
    ]);
    expect(options.find((option) => option.selection.model === "hidden")).toMatchObject({
      isHidden: true,
      canHide: true,
    });
    expect(options.find((option) => option.selection.model === "custom")).toMatchObject({
      isHidden: false,
      canHide: false,
    });
  });

  it.each(["hidden", "missing"])("does not resurrect the hidden fallback %s", (model) => {
    expect(
      buildModelOptions(config, { instanceId: provider, model }, provider, null).map(
        (option) => option.selection.model,
      ),
    ).toEqual(["second", "first", "custom"]);
  });

  it("keeps custom models visible and restores built-in models when the server clears hidden models", () => {
    expect(
      buildModelOptions(config, { instanceId: provider, model: "custom" }, provider, null).map(
        (option) => option.selection.model,
      ),
    ).toContain("custom");
    const cleared = { ...config, settings: { ...config.settings, providerModelPreferences: {} } };
    expect(
      buildModelOptions(cleared, null, provider, null).map((option) => option.selection.model),
    ).toEqual(["hidden", "first", "second", "custom"]);
  });

  describe("managed provider policy", () => {
    const config = {
      providers: [
        piProvider("pi", {
          models: [{ slug: "gpt-5.6-sol", name: "GPT", isCustom: false, capabilities: null }],
        }),
        piProvider("claudeAgent", {
          driver: "claudeAgent",
          models: [
            { slug: "claude-sonnet-5", name: "Sonnet", isCustom: false, capabilities: null },
          ],
        }),
      ],
      managedPolicy: {
        organization: "Example Corp",
        lockedSettings: [],
        limits: { providers: { allowedDrivers: [ProviderDriverKind.make("pi")] } },
      },
    } as unknown as ServerConfig;
    const disallowed = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-5",
    };

    it("leaves drivers the policy does not allow out of the picker", () => {
      expect(
        buildModelOptions(config, null, undefined, null).map((option) => option.providerKey),
      ).toEqual(["pi"]);
    });

    it("marks a thread's selection on a disallowed driver unavailable with the policy reason", () => {
      expect(isModelSelectionUnavailable(config, disallowed, null)).toBe(true);
      expect(describeUnavailableModelSelection(config, disallowed, null)).toEqual({
        title: "Provider not allowed",
        detail: "Example Corp's policy does not allow the Claude provider. Choose another model.",
      });
    });
  });
});
