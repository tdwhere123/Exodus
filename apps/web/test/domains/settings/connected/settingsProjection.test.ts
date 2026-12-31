import { Persona } from "@exodus/client-runtime/bot";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import { USAGE_CONTRACT_VERSION, UsageDay, type UsageSummary } from "@exodus/contracts/execution";
import {
  ClientServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  type ServerProvider,
} from "@exodus/contracts/host";
import {
  BotId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { pickModelSelection, withModelThinkingLevel } from "@exodus/shared/model";
import type { AttributedUsageSummary } from "@exodus/shared/exodusUsageAttribution";
import {
  clearProjectSettingsOverrides,
  resolveWorktreeCleanup,
} from "@exodus/shared/projectSettings";
import { applyServerSettingsPatch } from "@exodus/shared/serverSettings";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import {
  mapUsagePreferences,
  parseUsagePrice,
  usageAliasDestination,
  usagePriceDraft,
} from "~/domains/settings/fields/usagePreferences";
import { describe, expect, it } from "vite-plus/test";

import type { ExodusPhysicalResourceState } from "~/environments/exodus";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore } from "~/space/spaceStore";
import {
  mapDiagnosticsFromResources,
  mapGeneralFromSettings,
  mapModelsFromProviders,
  mapProfileFromProjection,
  mapProjectsFromState,
  mapSpacesFromStore,
  parseAboutMePersonaDocument,
  resolveUsageTotalsAndCompleteness,
  serializeAboutMePersonaDocument,
} from "~/domains/settings/connected/settingsProjection";

const EN_IDENTITY = (message: { readonly value?: string; readonly text?: string } | string) =>
  typeof message === "string" ? message : (message.text ?? message.value ?? "");

function makeAttributedUsage(overrides: Partial<AttributedUsageSummary>): AttributedUsageSummary {
  return {
    knownTotals: {
      inputTokens: 120,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 80,
      reasoningTokens: 0,
    },
    exactTotals: {
      inputTokens: 120,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 80,
      reasoningTokens: 0,
    },
    knownRunCount: 2,
    partialRunCount: 0,
    unknownRunCount: 0,
    totalRunCount: 2,
    completeness: "complete",
    hasUnknownUsage: false,
    ...overrides,
  };
}

describe("settingsProjection", () => {
  it("preserves the host reply mode and defaults to paragraph delivery", () => {
    expect(
      mapGeneralFromSettings({ serverSettings: { responseStreamingMode: "turn" } })
        .responseStreamingMode,
    ).toBe("turn");
    expect(mapGeneralFromSettings({}).responseStreamingMode).toBe("continuous");
  });

  it("resolves unknown, partial, or missing usage strictly to totalTokens: null (never 0)", () => {
    expect(resolveUsageTotalsAndCompleteness({})).toEqual({
      totalTokens: null,
      completeness: "unavailable",
      knownRunCount: null,
      partialRunCount: null,
      unknownRunCount: null,
    });

    const unknownSummary = resolveUsageTotalsAndCompleteness({
      attributedUsage: makeAttributedUsage({
        completeness: "unknown",
        exactTotals: null,
        unknownRunCount: 3,
        hasUnknownUsage: true,
      }),
    });
    expect(unknownSummary.completeness).toBe("unknown");
    expect(unknownSummary.totalTokens).toBeNull();

    const partialSummary = resolveUsageTotalsAndCompleteness({
      attributedUsage: makeAttributedUsage({
        completeness: "partial",
        exactTotals: null,
        partialRunCount: 1,
        hasUnknownUsage: true,
      }),
    });
    expect(partialSummary.completeness).toBe("partial");
    expect(partialSummary.totalTokens).toBeNull();

    const usageSummaryPartial: UsageSummary = {
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt: "2026-11-30T00:00:00Z",
      timeZone: "UTC",
      sinceDay: UsageDay.make("2026-11-01"),
      untilDay: UsageDay.make("2026-11-30"),
      pricing: {
        status: "fresh",
        source: "pi",
        fetchedAt: "2026-11-30T00:00:00Z",
        knownModels: 1,
      },
      scanDurationMs: 12,
      sources: [
        {
          fingerprint: {
            hostId: "host-1",
            provider: "pi",
            resolvedHomePath: "/home/dev/.pi",
            volumeId: "vol-1",
          },
          status: "missing",
          scannedFiles: 0,
          skippedFiles: 0,
          malformedRecords: 0,
          distinctSessions: 0,
          message: null,
        },
      ],
      buckets: [
        {
          day: UsageDay.make("2026-11-29"),
          provider: "pi",
          model: "pi/sonnet",
          totals: {
            uncachedInputTokens: 500,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 100,
            reasoningTokens: 0,
          },
          costUsd: 0,
          cacheSavingsUsd: 0,
          costSource: "unpriced",
          records: 1,
          unpricedRecords: 1,
          sessions: 1,
        },
      ],
    };
    const partialFromSummary = resolveUsageTotalsAndCompleteness({
      usageSummary: usageSummaryPartial,
    });
    expect(partialFromSummary.totalTokens).toBeNull();
    expect(partialFromSummary.completeness).toBe("partial");

    const zeroComplete = resolveUsageTotalsAndCompleteness({
      attributedUsage: makeAttributedUsage({
        knownRunCount: 0,
        totalRunCount: 0,
        completeness: "complete",
        hasUnknownUsage: false,
        exactTotals: {
          inputTokens: 0,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
      }),
    });
    expect(zeroComplete.completeness).toBe("complete");
    expect(zeroComplete.totalTokens).toBe(0);
  });

  it("parses and updates Persona about_me documents while keeping Personal Center free of software versions/licenses", () => {
    const emptyDoc = Persona.emptyPersonaDocument({ kind: "about_me" });
    const parsedEmpty = parseAboutMePersonaDocument(emptyDoc);
    expect(parsedEmpty.format).toBe("empty");
    expect(parsedEmpty.bio).toBe("");

    const serialized = serializeAboutMePersonaDocument(emptyDoc, {
      displayName: "Linus",
      handle: "@linus",
      bio: "Prefer concise reviews and verified diffs.",
      preferences: {
        language: "en",
        replyStyle: "concise",
        workingHours: "10:00 - 19:00",
      },
    });
    const updatedDoc = {
      ...emptyDoc,
      revision: Revision.make(2),
      content: serialized,
    };

    const projection = emptyDomainProjectionState;
    const result = mapProfileFromProjection({
      domainProjection: projection,
      personaAboutMe: updatedDoc,
      usageCompleteness: "unknown",
    });

    expect(result.revision).toBe(2);
    expect(result.profile.displayName).toBe("Linus");
    expect(result.profile.handle).toBe("@linus");
    expect(result.profile.bio).toBe("Prefer concise reviews and verified diffs.");
    expect(result.profile.preferences.replyStyle).toBe("concise");
    expect(result.profile.stats.totalTokens).toBeNull();
    expect(result.profile.activityTotalLabel).toBeNull();
    expect("sqlitePath" in result.profile).toBe(false);
    expect("licenses" in result.profile).toBe(false);

    const plainTextParsed = parseAboutMePersonaDocument({
      ...emptyDoc,
      content: "Keep responses direct.",
    });
    expect(plainTextParsed.format).toBe("text");
    expect(plainTextParsed.bio).toBe("Keep responses direct.");
  });

  it("excludes internal scratch projects and counts only active Bot grants", () => {
    const envId = EnvironmentId.make("env-1");
    const scratchProject: EnvironmentProject = {
      id: ProjectId.make("proj-scratch"),
      environmentId: envId,
      title: "Scratch",
      workspaceRoot: "/tmp/.exodus-scratch",
      isScratch: true,
    } as EnvironmentProject;
    const realProject: EnvironmentProject = {
      id: ProjectId.make("proj-exodus"),
      environmentId: envId,
      title: "Exodus",
      workspaceRoot: "/home/dev/Exodus",
    } as EnvironmentProject;

    const projection = emptyDomainProjectionState;
    const withGrants = {
      ...projection,
      grants: {
        "bot-1:proj-exodus": {
          botId: BotId.make("bot-1"),
          projectId: realProject.id,
          status: "active" as const,
          revision: Revision.make(1),
          createdAt: "2026-11-30T00:00:00Z",
          updatedAt: "2026-11-30T00:00:00Z",
        },
        "bot-2:proj-exodus": {
          botId: BotId.make("bot-2"),
          projectId: realProject.id,
          status: "revoked" as const,
          revision: Revision.make(2),
          createdAt: "2026-11-30T00:00:00Z",
          updatedAt: "2026-11-30T01:00:00Z",
        },
      },
    };

    const mapped = mapProjectsFromState({
      environmentId: envId,
      projects: [scratchProject, realProject],
      domainProjection: withGrants,
      serverSettings: {
        ...DEFAULT_SERVER_SETTINGS,
        newWorktreesStartFromOrigin: false,
        worktreeSubmodules: "none",
      },
    });
    expect(mapped.worktreeDefaults).toMatchObject({
      newWorktreesStartFromOrigin: false,
      worktreeSubmodules: "none",
    });
    expect(mapped.folders).toHaveLength(1);
    expect(mapped.folders[0]?.id).toBe("proj-exodus");
    expect(mapped.folders[0]?.name).toBe("Exodus");
    expect(mapped.folders[0]?.scopeLabel).toContain("1");
    expect(mapped.folders[0]?.activeGrantCount).toBe(1);

    const revokedOnly = mapProjectsFromState({
      environmentId: envId,
      projects: [realProject],
      serverSettings: { ...DEFAULT_SERVER_SETTINGS, worktreeSubmodules: null },
      domainProjection: {
        ...projection,
        grants: {
          "bot-2:proj-exodus": withGrants.grants["bot-2:proj-exodus"]!,
        },
      },
    });
    expect(revokedOnly.worktreeDefaults?.worktreeSubmodules).toBeNull();
    expect(revokedOnly.folders[0]?.activeGrantCount).toBe(0);
    expect(revokedOnly.folders[0]?.scopeLabel).toBe("No Bots granted");
  });

  it("selects the same host for folder actions and visible grants, even when project IDs collide", () => {
    const host = EnvironmentId.make("workstation");
    const other = EnvironmentId.make("notebook");
    const projects = [other, host].map(
      (environmentId) =>
        ({
          id: ProjectId.make("same-id"),
          environmentId,
          title: String(environmentId),
          workspaceRoot: "/" + environmentId,
        }) as EnvironmentProject,
    );
    const current = mapProjectsFromState({ environmentId: host, projects, serverSettings: null });
    expect(current.folders.map((folder) => folder.path)).toEqual(["/workstation"]);
    expect(current.hostProjects).toEqual([projects[1]]);
    expect(current.worktreeDefaults).toBeUndefined();
    const unbound = mapProjectsFromState({
      environmentId: null,
      projects,
      serverSettings: DEFAULT_SERVER_SETTINGS,
    });
    expect(unbound.folders).toHaveLength(0);
    expect(unbound.hostProjects).toHaveLength(0);
    expect(unbound.worktreeDefaults).toBeUndefined();
  });

  it("reads effective cleanup, isolated project overrides and resets without inventing retention or extra triggers", () => {
    const environmentId = EnvironmentId.make("workstation");
    const project = ProjectId.make("special");
    const host = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      storageCleanup: {
        worktreeAfterDays: null,
        worktreeSettledAfterDays: 0,
        worktreeOnMerge: true,
        worktreeKeepWhen: "any-local-files",
      },
      projectSettingsOverrides: { [project]: { worktreeCleanup: { mode: "off" } } },
    });
    const read = (serverSettings: typeof host) =>
      mapProjectsFromState({ environmentId, serverSettings }).worktreeDefaults;
    expect(read(host)).toMatchObject({
      cleanupMode: "inherit",
      cleanupRules: {
        worktreeAfterDays: null,
        worktreeSettledAfterDays: 0,
        worktreeOnMerge: true,
      },
    });
    const edited = applyServerSettingsPatch(host, {
      worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 23 } },
    });
    expect(read(edited)).toMatchObject({
      cleanupMode: "custom",
      cleanupRules: {
        worktreeAfterDays: 23,
        worktreeSettledAfterDays: 0,
        worktreeOnMerge: true,
        worktreeOnDelete: false,
        worktreeUnchanged: false,
        worktreeKeepWhen: "any-local-files",
      },
    });
    expect(resolveWorktreeCleanup(edited, project).worktreeAfterDays).toBeNull();
    const restored = applyServerSettingsPatch(edited, {
      projectSettingsOverrides: {
        [project]: clearProjectSettingsOverrides(edited, project, ["worktreeCleanup"]),
      },
    });
    expect(resolveWorktreeCleanup(restored, project)).toEqual(read(edited)?.cleanupRules);
    const off = applyServerSettingsPatch(restored, { worktreeCleanup: { mode: "off" } });
    expect(read(off)).toMatchObject({
      cleanupMode: "off",
      cleanupRules: {
        worktreeOnMerge: false,
        worktreeAfterDays: null,
        worktreeSettledAfterDays: null,
      },
    });
    expect(read(applyServerSettingsPatch(off, { worktreeCleanup: null }))).toEqual(read(host));
  });

  it("maps Pi server providers, custom models, favorites, and visibility filters", () => {
    const provider: ServerProvider = {
      instanceId: ProviderInstanceId.make("pi"),
      driver: ProviderDriverKind.make("pi"),
      displayName: "Pi Runtime",
      enabled: true,
      installed: true,
      version: "0.9.1",
      status: "ready",
      models: [
        {
          slug: "pi/sonnet",
          name: "Sonnet",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning effort",
                type: "select",
                role: "reasoning",
                options: [
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                ],
              },
              {
                id: "fastMode",
                label: "Fast mode",
                type: "boolean",
              },
            ],
          },
        },
        {
          slug: "pi/hidden",
          name: "Hidden",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning effort",
                type: "select",
                role: "reasoning",
                options: [{ id: "medium", label: "Medium" }],
              },
            ],
          },
        },
      ],
      auth: { status: "authenticated", type: "api_key", label: "API Key" },
      checkedAt: "2026-11-30T00:00:00Z",
      slashCommands: [],
      skills: [],
    };

    const modelsData = mapModelsFromProviders({
      providers: [provider],
      runtimeVersion: "Pi 0.9.1",
      serverSettings: {
        ...DEFAULT_SERVER_SETTINGS,
        favorites: [{ provider: provider.instanceId, model: "pi/sonnet" }],
        providerModelPreferences: {
          [provider.instanceId]: { hiddenModels: ["pi/hidden"], modelOrder: [] },
        },
      },
    });

    expect(modelsData.runtime.status).toBe("healthy");
    expect(modelsData.runtime.version).toBe("Pi 0.9.1");
    expect(modelsData.providers).toHaveLength(1);
    expect(modelsData.availableModels.map((entry) => entry.id)).toEqual(["pi/sonnet"]);
    expect(modelsData.providers[0]?.models?.[0]?.favorite).toBe(true);
    expect(modelsData.providers[0]?.models?.[0]?.effortCount).toBe(3);
    expect(modelsData.providers[0]?.models?.[0]?.supportsFastMode).toBe(true);
    expect(modelsData.providers[0]?.models?.[1]?.visible).toBe(false);
  });

  it("round trips Pi effort independently, preserving unrelated options only on the same target", () => {
    const instanceId = ProviderInstanceId.make("pi");
    const caps = {
      optionDescriptors: [
        {
          type: "select" as const,
          id: "thinking",
          label: "Thinking",
          options: [
            { id: "off", label: "Off" },
            { id: "high", label: "High" },
            { id: "prompt", label: "Only by prompt" },
          ],
          promptInjectedValues: ["prompt"],
        },
      ],
    };
    const tier = { id: "serviceTier", value: "default" };
    const selection = {
      instanceId,
      model: "demo/a",
      options: [tier, { id: "reasoningEffort", value: "high" }],
    };
    const old = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      textGenerationModelSelection: selection,
      fallbackModelSelection: { ...selection, options: [{ id: "thinking", value: "off" }] },
    });
    expect(mapModelsFromProviders({ serverSettings: old })).toMatchObject({
      reasoningEffort: "high",
      fallbackReasoningEffort: "off",
    });
    const save = withModelThinkingLevel(selection, caps, "off")!;
    const patch = decodeSettingsPatch({
      textGenerationModelSelection: save,
    });
    const updated = applyServerSettingsPatch(old, patch);
    expect(updated.textGenerationModelSelection.options).toEqual([
      tier,
      { id: "thinking", value: "off" },
    ]);
    expect(updated.fallbackModelSelection).toEqual(old.fallbackModelSelection);
    expect(withModelThinkingLevel(save, caps, null)?.options).toEqual([tier]);
    expect(withModelThinkingLevel(save, caps, "prompt")).toBeNull();
    expect(withModelThinkingLevel(save, null, "off")).toBeNull();
    expect(pickModelSelection(save, instanceId, "demo/b").options).toBeUndefined();
    expect(
      pickModelSelection(save, ProviderInstanceId.make("pi-2"), save.model).options,
    ).toBeUndefined();
    expect(
      mapModelsFromProviders({ serverSettings: DEFAULT_SERVER_SETTINGS }).reasoningEffort,
    ).toBeUndefined();
  });

  it("keeps same-named models scoped to their instance and reads host preference changes before local history", () => {
    const first = ProviderInstanceId.make("first");
    const second = ProviderInstanceId.make("second");
    const model = "anthropic/shared";
    const providers: ServerProvider[] = [first, second].map((instanceId) => ({
      instanceId,
      driver: ProviderDriverKind.make("pi"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-04T00:00:00Z",
      models: [
        {
          slug: model,
          name: "Shared",
          isCustom: false,
          subProvider: "anthropic",
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
    }));
    const read = (serverSettings: typeof DEFAULT_SERVER_SETTINGS) =>
      mapModelsFromProviders({ providers, serverSettings });
    const host = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      favorites: [],
      providerModelPreferences: {},
      textGenerationModelSelection: { instanceId: second, model },
      fallbackModelSelection: { instanceId: first, model },
    });
    const clean = read(host);
    expect(clean.availableModels.map((entry) => entry.id)).toEqual([model, model]);
    expect(clean.availableModels.map((entry) => entry.instanceId)).toEqual([first, second]);
    expect(clean.defaultInstanceId).toBe(second);
    expect(clean.fallbackInstanceId).toBe(first);
    const selected = applyServerSettingsPatch(host, {
      setModelFavorites: [{ provider: second, model, favorite: true }],
      setModelsHidden: [{ provider: first, model, hidden: true }],
    });
    const updated = read(selected);
    expect(updated.providers.map((provider) => provider.models?.[0])).toMatchObject([
      { instanceId: first, visible: false, favorite: false },
      { instanceId: second, visible: true, favorite: true },
    ]);
    expect(updated.availableModels.map((entry) => entry.instanceId)).toEqual([second]);
    expect(read(host).providers.map((provider) => provider.models?.[0])).toMatchObject([
      { instanceId: first, visible: true, favorite: false },
      { instanceId: second, visible: true, favorite: false },
    ]);
    expect(
      read(DEFAULT_SERVER_SETTINGS).providers.map((provider) => provider.models?.[0]),
    ).toMatchObject([
      { instanceId: first, visible: true, favorite: false },
      { instanceId: second, visible: true, favorite: false },
    ]);
  });

  it("uses the probed Pi version and treats missing upstream sign-in as healthy", () => {
    const pi: ServerProvider = {
      instanceId: ProviderInstanceId.make("work-pi"),
      driver: ProviderDriverKind.make("pi"),
      enabled: true,
      installed: true,
      version: " 1.8.0 ",
      status: "warning",
      message: "Sign in to discover models.",
      auth: { status: "unauthenticated" },
      checkedAt: "2026-12-04T00:00:00Z",
      models: [],
      slashCommands: [],
      skills: [],
    };
    const other: ServerProvider = {
      ...pi,
      instanceId: ProviderInstanceId.make("other"),
      driver: ProviderDriverKind.make("other"),
      version: "2.0.0",
      status: "ready",
      auth: { status: "authenticated" },
    };

    expect(mapModelsFromProviders({ providers: [other, pi], runtimeVersion: " " }).runtime).toEqual(
      {
        status: "healthy",
        version: "1.8.0",
      },
    );
    expect(mapModelsFromProviders({ providers: [other] }).runtime).toEqual({
      status: "offline",
      version: "Pi",
    });

    const warning = { ...pi, auth: { status: "unknown" as const }, message: "Checking Pi CLI." };
    expect(mapModelsFromProviders({ providers: [warning] }).runtime).toEqual({
      status: "degraded",
      version: "1.8.0",
      detail: "Checking Pi CLI.",
    });
    const failed = { ...warning, status: "error" as const, message: "Pi CLI timed out." };
    expect(mapModelsFromProviders({ providers: [other, failed] }).runtime).toMatchObject({
      status: "degraded",
      detail: "Pi CLI timed out.",
    });
    expect(mapModelsFromProviders({ providers: [{ ...pi, enabled: false }] }).runtime.status).toBe(
      "offline",
    );
    expect(
      mapModelsFromProviders({ providers: [{ ...pi, installed: false }] }).runtime.status,
    ).toBe("offline");
  });

  it("lists optional Workflow, Device, Artifacts, and Observations with no coming-soon views", () => {
    const store = createSpaceStore({
      storage: null,
      persistDebounceMs: 0,
      viewManifests: EXODUS_VIEW_MANIFESTS,
    });
    const output = mapSpacesFromStore(store.getSnapshot(), store.registry);

    expect(output.spaces.spaces).toHaveLength(1);
    expect(output.metadataByKind.contacts?.disableable).toBe(false);
    // Core non-disableable views are omitted from the user-facing plugin catalog.
    for (const coreId of [
      "contacts",
      "bot-profile",
      "conversation",
      "attention",
      "activity-feed",
      "background-work",
      "automation",
    ]) {
      expect(output.viewCapabilities.find((cap) => cap.id === coreId)).toBeUndefined();
    }
    const optionalIds = output.viewCapabilities
      .filter((cap) => !cap.comingSoon)
      .map((cap) => cap.id);
    expect(optionalIds).toEqual([
      "daily-files",
      "file",
      "diff",
      "git",
      "terminal",
      "preview",
      "pr",
      "issue",
      "workflow",
      "device",
      "artifact",
      "observation",
    ]);
    expect(output.viewCapabilities.find((cap) => cap.id === "workflow")?.enabled).toBe(false);
    expect(output.viewCapabilities.find((cap) => cap.id === "device")?.enabled).toBe(false);

    const comingSoonIds = output.viewCapabilities
      .filter((cap) => cap.comingSoon)
      .map((cap) => cap.id);
    expect(comingSoonIds).toEqual([]);
  });

  it("maps HostResources pressure, process telemetry, usage completeness, and license metadata into Diagnostics", () => {
    const physicalResource: ExodusPhysicalResourceState = {
      admission: { status: "idle", state: null, error: null },
      hostResources: {
        status: "ready",
        state: {
          epoch: "epoch-1",
          revision: 1,
          sampledAt: 1_700_000_000_000,
          freshness: { status: "fresh", maxStalenessMs: 10_000 },
          measurementScope: {
            containment: "cgroup_and_host",
            memoryDomain: "cgroup_clamped_host",
            cgroupPath: "/",
          },
          provenance: {
            cpuUtilization: "cgroup_v2",
            cpuCount: "cgroup_v2",
            availableMemoryBytes: "cgroup_v2",
            totalMemoryBytes: "cgroup_v2",
            cgroupHeadroom: "cgroup_v2",
          },
          cpuCount: 8,
          cpuUtilization: 0.425,
          totalMemoryBytes: 16 * 1024 ** 3,
          availableMemoryBytes: 6 * 1024 ** 3,
          limitingHeadroomBytes: 3 * 1024 ** 3,
          swapFreeBytes: 2 * 1024 ** 3,
          cpuQuotaPercent: 400,
        },
        error: null,
      },
      telemetry: {
        status: "ready",
        state: {
          readAt: DateTime.makeUnsafe("2026-11-30T00:00:00Z"),
          sampleIntervalMs: 5_000,
          processes: [],
          groups: {
            allT3: {
              processCount: 4,
              currentCpuPercent: 18.2,
              cpuTimeMs: 0,
              currentRssBytes: 512 * 1024 ** 2,
              peakRssBytes: 768 * 1024 ** 2,
              ioReadBytes: 0,
              ioWriteBytes: 0,
              ioReadBytesPerSecond: 0,
              ioWriteBytesPerSecond: 0,
              processStarts: 0,
              processExits: 0,
            },
          },
        } as unknown as NonNullable<ExodusPhysicalResourceState["telemetry"]["state"]>,
        error: null,
      },
      waitSummary: {
        status: "constrained",
        containment: "cgroup_and_host",
        memoryDomain: "cgroup_clamped_host",
        freshnessStatus: "fresh",
        availableBytes: 6 * 1024 ** 3,
        totalBytes: 16 * 1024 ** 3,
        limitingHeadroomBytes: 3 * 1024 ** 3,
        cpuUtilization: 0.425,
        cpuQuotaPercent: 400,
        trackedProcessCount: 4,
      },
    };

    const diagnostics = mapDiagnosticsFromResources({
      physicalResource,
      usage: {
        totalTokens: null,
        completeness: "unknown",
        knownRunCount: 1,
        partialRunCount: 0,
        unknownRunCount: 2,
      },
      appDisplayName: "Exodus",
      appVersion: "1.2.3",
      thirdPartyLicenseCount: 42,
    });

    const ids = diagnostics.extraMetrics?.map((row) => row.id) ?? [];
    expect(ids).toContain("host-resources-pressure");
    expect(ids).toContain("host-memory-headroom");
    expect(ids).toContain("host-cpu-utilization");
    expect(ids).toContain("host-telemetry-processes");
    expect(ids).toContain("usage-completeness");
    expect(ids).toContain("app-version-and-licenses");
    expect(
      diagnostics.extraMetrics?.find((row) => row.id === "host-resources-pressure")?.sizeLabel,
    ).toBe("constrained");
    expect(
      diagnostics.extraMetrics?.find((row) => row.id === "host-cpu-utilization")?.sizeLabel,
    ).toBe("42.5% (8 cores)");
    expect(diagnostics.diagnosticsSummaryText).toContain("Host CPU utilization: 42.5% (8 cores)");
    expect(diagnostics.diagnosticsSummaryText).not.toContain("Host CPU utilization: 0.4%");
    expect(
      diagnostics.extraMetrics?.find((row) => row.id === "app-version-and-licenses")?.sizeLabel,
    ).toBe("Exodus 1.2.3");

    const halfCpu = mapDiagnosticsFromResources({
      physicalResource: {
        ...physicalResource,
        hostResources: {
          ...physicalResource.hostResources,
          state: { ...physicalResource.hostResources.state!, cpuUtilization: 0.5 },
        },
      },
    });
    expect(halfCpu.extraMetrics?.find((row) => row.id === "host-cpu-utilization")?.sizeLabel).toBe(
      "50.0% (8 cores)",
    );
    expect(halfCpu.diagnosticsSummaryText).toContain("Host CPU utilization: 50.0% (8 cores)");
    expect(halfCpu.diagnosticsSummaryText).not.toContain("0.5%");
  });

  it("keeps sqlitePath as em-dash instead of falling back to logsDirectoryPath and avoids broken license route", () => {
    const diagnostics = mapDiagnosticsFromResources({
      sqlitePath: null,
      serverConfig: {
        environment: {
          environmentId: EnvironmentId.make("env-1"),
          label: "Local",
          kind: "localDesktop",
          serverVersion: "1.0.0",
        },
        observability: {
          logsDirectoryPath: "/var/log/exodus",
          serverLogPath: "/var/log/exodus/server.log",
        },
      } as never,
      translate: EN_IDENTITY as never,
    });

    expect(diagnostics.sqlitePath).toBe("—");
    expect(diagnostics.logsDirectoryPath).toBe("/var/log/exodus");
    expect(diagnostics.logsSizeLabel).toBe("—");
    const licensesDetail =
      diagnostics.extraMetrics?.find((row) => row.id === "app-version-and-licenses")?.detail ?? "";
    expect(licensesDetail).toContain("/third-party-licenses.json");
    expect(licensesDetail).not.toContain("/settings/open-source-licenses");
  });

  it("serializes and clears avatarUrl in about_me persona documents", () => {
    const updated = serializeAboutMePersonaDocument(null, {
      displayName: "Ada",
      avatarUrl: "data:image/webp;base64,AAAA",
    });
    expect(JSON.parse(updated).avatarUrl).toBe("data:image/webp;base64,AAAA");

    const parsedDoc = {
      ...Persona.emptyPersonaDocument({ kind: "about_me" }),
      content: updated,
    };
    const cleared = serializeAboutMePersonaDocument(parsedDoc, { avatarUrl: null });
    expect(JSON.parse(cleared).avatarUrl).toBeUndefined();
  });
});

const encodeSettingsPatch = Schema.encodeSync(ClientServerSettingsPatch);
const decodeSettingsPatch = Schema.decodeSync(ClientServerSettingsPatch);

describe("Host usage preferences", () => {
  it("follows the same alias chains as Host aggregation and refuses self, indirect and incoming loops", () => {
    const aliases = { "demo/middle": "demo/end", loop: "loop", nested: "demo/preview" };
    expect(usageAliasDestination(aliases, "demo/preview", " demo/middle ")).toBe("demo/end");
    for (const dest of ["", "demo/preview", "nested", "loop"]) {
      expect(usageAliasDestination(aliases, "demo/preview", dest)).toBeUndefined();
    }
  });
  it("round-trips zero prices and inherited cache rates and rejects missing, negative or non-finite rates", () => {
    const valid = { input: "0.25", output: "1", cacheRead: "0", cacheWrite: "" };
    const price = parseUsagePrice(valid);
    expect(price).toEqual({
      inputCostPerMillionTokens: 0.25,
      outputCostPerMillionTokens: 1,
      cacheReadCostPerMillionTokens: 0,
    });
    expect(usagePriceDraft(price ?? undefined)).toEqual(valid);
    for (const raw of ["-1", "Infinity", "1e999", "0x2", "$1", "bad"]) {
      expect(parseUsagePrice({ ...valid, cacheWrite: raw })).toBeNull();
    }
    expect(parseUsagePrice({ ...valid, output: "  " })).toBeNull();
    expect(parseUsagePrice({ ...valid, input: "" })).toBeNull();
  });
  it("uses the exact wire patch and rereads only the selected host after each keyed upsert and removal", () => {
    let host = DEFAULT_SERVER_SETTINGS;
    const update = (patch: Parameters<typeof applyServerSettingsPatch>[1]) => {
      const wire = encodeSettingsPatch(patch);
      host = applyServerSettingsPatch(host, decodeSettingsPatch(wire));
    };
    expect(mapUsagePreferences(null, update)).toBeNull();
    expect(mapUsagePreferences(host, undefined)?.update).toBeUndefined();
    const fresh = () => mapUsagePreferences(host, update)!;
    const start = fresh();
    const price = {
      inputCostPerMillionTokens: 1,
      outputCostPerMillionTokens: 2,
      cacheReadCostPerMillionTokens: 0,
    };
    start.update?.({
      usageHistoryRetentionDays: "unlimited",
      usageModelAliases: { "demo/old": "demo/main", "demo/preview": "demo/main" },
      usagePriceOverrides: { "demo/main": price, "demo/other": price },
    });
    expect(start.usagePriceOverrides).toEqual({});
    expect(fresh().usageHistoryRetentionDays).toBe("unlimited");
    expect(fresh().usagePriceOverrides["demo/main"]).toEqual(price);
    fresh().update?.({
      usageHistoryRetentionDays: DEFAULT_SERVER_SETTINGS.usageHistoryRetentionDays,
      usageModelAliases: { "demo/old": null },
      usagePriceOverrides: { "demo/other": null },
    });
    expect(fresh().usageModelAliases).toEqual({ "demo/preview": "demo/main" });
    expect(fresh().usagePriceOverrides).toEqual({ "demo/main": price });
    expect(fresh().usageHistoryRetentionDays).toBe(
      DEFAULT_SERVER_SETTINGS.usageHistoryRetentionDays,
    );
  });
});
