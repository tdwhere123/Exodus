import { Persona } from "@exodus/client-runtime/bot";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import type { PersonaDocumentView } from "@exodus/contracts/bot";
import type { KeybindingCommand } from "@exodus/contracts/content";
import type { ServerConfig, ServerProvider, ServerSettings } from "@exodus/contracts/host";
import { AuthSessionId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import { useState, type ChangeEvent } from "react";

import { ensureLocalApi } from "~/host/localApi";
import { authEnvironment } from "~/environments/access";
import { serverEnvironment } from "~/environments/server";
import { useUpdateEnvironmentSettings } from "~/environments/settings/clientSettings";
import { shellEnvironment } from "~/environments/shell";
import { useAtomCommand } from "~/rpc/atomHooks";
import type {
  IdleCompactionPreference,
  ReasoningEffortLevel,
  SettingsKeybindingTarget,
  UserProfilePatch,
} from "../../settingsTypes";
import type {
  IssuedPairingCredential,
  ProviderInstanceCompactionOverride,
} from "../SettingsActionDialogs";
import {
  revokeProjectFolderAccess,
  useProjectSettingsActions,
  type SettingsDispatchCommand,
} from "../projectFolderActions";
import {
  canonicalShortcut,
  canonicalWhen,
  findModelProviderInstance,
  readCustomModelsFromInstance,
} from "../settingsProjection";
import { resolvePrimaryPiProvider } from "./useProviderAuthController";

export { revokeProjectFolderAccess, type SettingsDispatchCommand };

const AVATAR_MAX_EDGE_PX = 256;

async function compressImageFileToDataUrl(file: File): Promise<string> {
  const fileDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Could not read image file."));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read image file."));
    reader.readAsDataURL(file);
  });

  if (typeof Image === "undefined" || typeof document === "undefined") {
    return fileDataUrl;
  }

  return await new Promise<string>((resolve) => {
    const image = new Image();
    image.onload = () => {
      try {
        const largest = Math.max(
          image.naturalWidth || image.width,
          image.naturalHeight || image.height,
        );
        const scale = largest > AVATAR_MAX_EDGE_PX ? AVATAR_MAX_EDGE_PX / largest : 1;
        const width = Math.max(1, Math.round((image.naturalWidth || AVATAR_MAX_EDGE_PX) * scale));
        const height = Math.max(1, Math.round((image.naturalHeight || AVATAR_MAX_EDGE_PX) * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(fileDataUrl);
          return;
        }
        ctx.drawImage(image, 0, 0, width, height);
        const encoded = canvas.toDataURL("image/webp", 0.86);
        resolve(encoded.startsWith("data:image/") ? encoded : canvas.toDataURL("image/png"));
      } catch {
        resolve(fileDataUrl);
      }
    };
    image.onerror = () => resolve(fileDataUrl);
    image.src = fileDataUrl;
  });
}

export interface UseSettingsActionsOptions {
  readonly resolvedEnvId: EnvironmentId | null;
  readonly hostAddress?: string | null | undefined;
  readonly serverConfig: Pick<ServerConfig, "observability"> | null | undefined;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly grants: DomainProjectionState["grants"];
  readonly dispatchCommand: SettingsDispatchCommand;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly environmentSettings: ServerSettings;
  readonly canWriteAccess: boolean;
  readonly onUpdateProfile: (patch: UserProfilePatch) => void;
  readonly markSaved: () => void;
  readonly markError: (message: string) => void;
  readonly setSaving: () => void;
  readonly onAddProjectFolderOverride?: (() => void) | undefined;
  readonly onOpenLogsOverride?: (() => void) | undefined;
  readonly onConfigureProviderOverride?: ((providerId: string) => void) | undefined;
  readonly onRefreshStorage?: (() => void) | undefined;
}

export function buildLocalAboutMeDoc(
  current: PersonaDocumentView | null | undefined,
  serialized: string,
): PersonaDocumentView {
  return {
    ...(current ?? Persona.emptyPersonaDocument({ kind: "about_me" })),
    content: serialized,
    updatedAt: new Date().toISOString(),
  };
}

function readCustomModelEntrySlug(item: unknown): string | null {
  if (typeof item === "string") return item.trim() || null;
  if (item && typeof item === "object" && "slug" in item) {
    const slug = (item as { slug?: unknown }).slug;
    return typeof slug === "string" ? slug.trim() || null : null;
  }
  return null;
}

export function useSettingsActions(options: UseSettingsActionsOptions) {
  const gt = useGT();
  const [configuringProviderId, setConfiguringProviderId] = useState<string | null>(null);
  const [pairClientOpen, setPairClientOpen] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);

  const projectActions = useProjectSettingsActions({
    resolvedEnvId: options.resolvedEnvId,
    projects: options.projects,
    grants: options.grants,
    dispatchCommand: options.dispatchCommand,
    environmentSettings: options.environmentSettings,
    markSaved: options.markSaved,
    markError: options.markError,
    setSaving: options.setSaving,
    onAddProjectFolderOverride: options.onAddProjectFolderOverride,
  });

  const updateEnvironmentSettings = useUpdateEnvironmentSettings(options.resolvedEnvId);
  const mutateProviderInstanceCmd = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  const refreshProvidersCmd = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const revokeClientCmd = useAtomCommand(authEnvironment.revokeClient, { reportFailure: false });
  const revokeOtherClientsCmd = useAtomCommand(authEnvironment.revokeOtherClients, {
    reportFailure: false,
  });
  const revokeConnectDeviceCmd = useAtomCommand(authEnvironment.revokeConnectDevice, {
    reportFailure: false,
  });
  const upsertKeybindingCmd = useAtomCommand(serverEnvironment.upsertKeybinding, {
    reportFailure: false,
  });
  const removeKeybindingCmd = useAtomCommand(serverEnvironment.removeKeybinding, {
    reportFailure: false,
  });
  const createPairingCredentialCmd = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const openInEditorCmd = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const runStorageCleanupCmd = useAtomCommand(serverEnvironment.runStorageCleanup, {
    reportFailure: false,
  });
  const reclaimDatabaseCmd = useAtomCommand(serverEnvironment.reclaimDatabaseSpace, {
    reportFailure: false,
  });

  const handleChangeDefaultModel = (modelId: string) => {
    if (!options.resolvedEnvId) return;
    const matchingProvider = findModelProviderInstance({
      modelId,
      providers: options.serverProviders,
      serverSettings: options.environmentSettings,
    });
    const instanceId =
      matchingProvider?.instanceId ??
      options.environmentSettings.textGenerationModelSelection.instanceId;
    const existingOptions = options.environmentSettings.textGenerationModelSelection.options;
    options.setSaving();
    updateEnvironmentSettings(
      {
        textGenerationModelSelection: {
          instanceId,
          model: modelId,
          ...(existingOptions !== undefined ? { options: existingOptions } : {}),
        },
      },
      {
        onSaved: options.markSaved,
        onFailed: () => options.markError(gt("Could not update default model.")),
      },
    );
  };

  const handleChangeFallbackModel = (modelId: string | null) => {
    if (!options.resolvedEnvId) return;
    options.setSaving();
    if (modelId === null) {
      updateEnvironmentSettings(
        { fallbackModelSelection: null },
        {
          onSaved: options.markSaved,
          onFailed: () => options.markError(gt("Could not update fallback model.")),
        },
      );
      return;
    }
    const matchingProvider = findModelProviderInstance({
      modelId,
      providers: options.serverProviders,
      serverSettings: options.environmentSettings,
    });
    const instanceId =
      matchingProvider?.instanceId ??
      options.environmentSettings.textGenerationModelSelection.instanceId;
    updateEnvironmentSettings(
      {
        fallbackModelSelection: {
          instanceId,
          model: modelId,
        },
      },
      {
        onSaved: options.markSaved,
        onFailed: () => options.markError(gt("Could not update fallback model.")),
      },
    );
  };

  const handleChangeReasoningEffort = (effort: ReasoningEffortLevel) => {
    if (!options.resolvedEnvId) return;
    const current = options.environmentSettings.textGenerationModelSelection;
    const nextOptions = [
      ...(current.options ?? []).filter((entry) => entry.id !== "reasoningEffort"),
      { id: "reasoningEffort", value: effort },
    ];
    options.setSaving();
    updateEnvironmentSettings(
      {
        textGenerationModelSelection: {
          instanceId: current.instanceId,
          model: current.model,
          options: nextOptions,
        },
      },
      {
        onSaved: options.markSaved,
        onFailed: () => options.markError(gt("Could not update reasoning effort.")),
      },
    );
  };

  const handleChangeIdleCompaction = (mode: IdleCompactionPreference) => {
    if (!options.resolvedEnvId) return;
    options.setSaving();
    updateEnvironmentSettings(
      { idleCompaction: mode },
      {
        onSaved: options.markSaved,
        onFailed: () => options.markError(gt("Could not update idle compaction policy.")),
      },
    );
  };

  const handleToggleProviderUpdateChecks = (enabled: boolean) => {
    if (!options.resolvedEnvId) return;
    options.setSaving();
    updateEnvironmentSettings(
      { enableProviderUpdateChecks: enabled },
      {
        onSaved: options.markSaved,
        onFailed: () => options.markError(gt("Could not update runtime check setting.")),
      },
    );
  };

  const handleAddCustomModel = (providerId: string, slug: string) => {
    const envId = options.resolvedEnvId;
    const trimmedSlug = slug.trim();
    if (!trimmedSlug || !envId) return;
    const runtime = options.serverProviders.find((provider) => provider.instanceId === providerId);
    const provider = runtime ?? resolvePrimaryPiProvider(options.serverProviders);
    if (!provider) {
      options.markError(gt("The model provider is unavailable."));
      return;
    }
    const instanceId = provider.instanceId;
    const prefix = trimmedSlug.split("/", 1)[0];
    const qualified =
      trimmedSlug.includes("/") &&
      (prefix === providerId ||
        provider.subProviders?.some((upstream) => upstream.name === prefix) ||
        provider.models.some((model) => model.subProvider === prefix));
    const modelSlug = runtime || qualified ? trimmedSlug : `${providerId}/${trimmedSlug}`;
    const existingInstance = options.environmentSettings.providerInstances[instanceId];
    const existingConfig =
      existingInstance?.config &&
      typeof existingInstance.config === "object" &&
      !Array.isArray(existingInstance.config)
        ? (existingInstance.config as Record<string, unknown>)
        : {};
    const configuredModels = readCustomModelsFromInstance(options.environmentSettings, instanceId);
    if (configuredModels.some((entry) => entry.slug === modelSlug)) return;
    const currentCustomModels: ReadonlyArray<unknown> = Array.isArray(existingConfig.customModels)
      ? existingConfig.customModels
      : [];
    options.setSaving();
    void mutateProviderInstanceCmd({
      environmentId: envId,
      input: {
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId,
          instance: {
            ...existingInstance,
            driver: existingInstance?.driver ?? provider.driver,
            enabled: existingInstance?.enabled ?? provider.enabled,
            config: {
              ...existingConfig,
              customModels: [...currentCustomModels, { slug: modelSlug, name: modelSlug }],
            },
          },
        },
      },
    }).then((result) => {
      if (result._tag === "Failure") {
        const err = Cause.squash(result.cause);
        options.markError(err instanceof Error ? err.message : gt("Could not add custom model."));
        return;
      }
      options.markSaved();
    });
  };

  const handleDeleteCustomModel = (providerId: string, modelId: string) => {
    const envId = options.resolvedEnvId;
    if (!envId || !modelId.trim()) return;
    const runtime = options.serverProviders.find((provider) => provider.instanceId === providerId);
    const provider = runtime ?? resolvePrimaryPiProvider(options.serverProviders);
    if (!provider) {
      options.markError(gt("The model provider is unavailable."));
      return;
    }
    const instanceId = provider.instanceId;
    const existingInstance = options.environmentSettings.providerInstances[instanceId];
    const existingConfig =
      existingInstance?.config &&
      typeof existingInstance.config === "object" &&
      !Array.isArray(existingInstance.config)
        ? (existingInstance.config as Record<string, unknown>)
        : {};
    const currentCustomModels: ReadonlyArray<unknown> = Array.isArray(existingConfig.customModels)
      ? existingConfig.customModels
      : [];
    const nextCustomModels = currentCustomModels.filter(
      (entry) => readCustomModelEntrySlug(entry) !== modelId,
    );
    options.setSaving();
    void mutateProviderInstanceCmd({
      environmentId: envId,
      input: {
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId,
          instance: {
            ...existingInstance,
            driver: existingInstance?.driver ?? provider.driver,
            enabled: existingInstance?.enabled ?? provider.enabled,
            config: {
              ...existingConfig,
              customModels: nextCustomModels,
            },
          },
        },
      },
    }).then((result) => {
      if (result._tag === "Failure") {
        const err = Cause.squash(result.cause);
        options.markError(
          err instanceof Error ? err.message : gt("Could not remove custom model."),
        );
        return;
      }
      void refreshProvidersCmd({ environmentId: envId, input: {} });
      options.markSaved();
    });
  };

  const handleToggleProviderEnabled = async (provider: ServerProvider, enabled: boolean) => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    const existing = options.environmentSettings.providerInstances[provider.instanceId];
    options.setSaving();
    const result = await mutateProviderInstanceCmd({
      environmentId: envId,
      input: {
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: provider.instanceId,
          instance: {
            ...existing,
            driver: existing?.driver ?? provider.driver,
            enabled,
          },
        },
      },
    });
    if (result._tag === "Failure") {
      const err = Cause.squash(result.cause);
      options.markError(
        err instanceof Error ? err.message : gt("Could not update provider availability."),
      );
      return;
    }
    void refreshProvidersCmd({ environmentId: envId, input: {} });
    options.markSaved();
  };

  const handleChangeProviderIdleCompaction = async (
    provider: ServerProvider,
    mode: ProviderInstanceCompactionOverride,
  ) => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    const existing = options.environmentSettings.providerInstances[provider.instanceId];
    const existingConfig =
      existing?.config && typeof existing.config === "object" && !Array.isArray(existing.config)
        ? (existing.config as Record<string, unknown>)
        : {};
    options.setSaving();
    const result = await mutateProviderInstanceCmd({
      environmentId: envId,
      input: {
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: provider.instanceId,
          instance: {
            ...existing,
            driver: existing?.driver ?? provider.driver,
            enabled: existing?.enabled ?? provider.enabled,
            config: {
              ...existingConfig,
              idleCompaction: mode,
            },
          },
        },
      },
    });
    if (result._tag === "Failure") {
      const err = Cause.squash(result.cause);
      options.markError(
        err instanceof Error ? err.message : gt("Could not update provider compaction setting."),
      );
      return;
    }
    options.markSaved();
  };

  const handleConfigureProvider = (providerId: string) => {
    if (options.onConfigureProviderOverride) {
      options.onConfigureProviderOverride(providerId);
      return;
    }
    setConfiguringProviderId(providerId);
  };

  const handleCreatePairingCredential = async (
    label: string,
  ): Promise<
    | ({ readonly ok: true } & IssuedPairingCredential)
    | { readonly ok: false; readonly message: string }
  > => {
    const envId = options.resolvedEnvId;
    if (!envId) {
      return {
        ok: false,
        message: gt("Connect to a workspace host before pairing a new client."),
      };
    }
    if (!options.canWriteAccess) {
      return {
        ok: false,
        message: gt("This session lacks permission to issue pairing credentials."),
      };
    }
    const result = await createPairingCredentialCmd({
      environmentId: envId,
      input: label ? { label } : {},
    });
    if (result._tag === "Failure") {
      const err = Cause.squash(result.cause);
      return {
        ok: false,
        message: err instanceof Error ? err.message : gt("Could not create pairing credential."),
      };
    }
    const { credential, expiresAt } = result.value;
    const trimmedHost = options.hostAddress?.trim();
    const pairingUrl =
      trimmedHost && /^https?:\/\//i.test(trimmedHost)
        ? `${trimmedHost.replace(/\/+$/u, "")}/pair#token=${encodeURIComponent(credential)}`
        : null;
    return {
      ok: true,
      credential,
      expiresAt: new Date(DateTime.toEpochMillis(expiresAt)).toLocaleString(),
      pairingUrl,
    };
  };

  const confirmAccess = (
    deniedMessage: string,
    confirmMessage: string,
    failedMessage: string,
    run: (
      environmentId: EnvironmentId,
    ) => Promise<
      | { readonly _tag: "Success" }
      | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> }
    >,
  ) => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    if (!options.canWriteAccess) {
      options.markError(deniedMessage);
      return;
    }
    void ensureLocalApi()
      .dialogs.confirm(confirmMessage, { variant: "destructive" })
      .then(async (confirmed) => {
        if (!confirmed) return;
        options.setSaving();
        const result = await run(envId);
        if (result._tag === "Failure") {
          const err = Cause.squash(result.cause);
          options.markError(err instanceof Error ? err.message : failedMessage);
          return;
        }
        options.markSaved();
      });
  };

  const handleRevokeDevice = (deviceId: string) =>
    confirmAccess(
      gt("This session lacks permission to revoke paired clients."),
      gt("Revoke this paired client session?"),
      gt("Could not revoke paired client."),
      (environmentId) =>
        revokeClientCmd({
          environmentId,
          input: { sessionId: AuthSessionId.make(deviceId) },
        }),
    );

  const handleRevokeOtherClients = () =>
    confirmAccess(
      gt("This session lacks permission to revoke paired clients."),
      gt("Revoke every paired client except this one?"),
      gt("Could not revoke the other paired clients."),
      (environmentId) => revokeOtherClientsCmd({ environmentId, input: null }),
    );

  const handleRevokeConnectDevice = (proofKeyThumbprint: string) =>
    confirmAccess(
      gt("This session lacks permission to revoke a connect device."),
      gt("Revoke this connect device?"),
      gt("Could not revoke the connect device."),
      (environmentId) => revokeConnectDeviceCmd({ environmentId, input: { proofKeyThumbprint } }),
    );

  const handleUpsertKeybinding = (
    input: SettingsKeybindingTarget & { readonly replace?: SettingsKeybindingTarget },
  ) => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    const key = canonicalShortcut(input.key);
    if (key === null) {
      options.markError(gt("That shortcut is not valid."));
      return;
    }
    const when = input.when ? (canonicalWhen(input.when) ?? input.when) : undefined;
    const replaceKey = input.replace ? canonicalShortcut(input.replace.key) : null;
    if (input.replace && replaceKey === null) {
      options.markError(gt("That shortcut is not valid."));
      return;
    }
    options.setSaving();
    void upsertKeybindingCmd({
      environmentId: envId,
      input: {
        key,
        command: input.command as KeybindingCommand,
        ...(when ? { when } : {}),
        ...(input.replace && replaceKey
          ? {
              replace: {
                key: input.replace.when ? input.replace.key : replaceKey,
                command: input.replace.command as KeybindingCommand,
                ...(input.replace.when ? { when: input.replace.when } : {}),
              },
            }
          : {}),
      },
    }).then((result) => {
      if (result._tag === "Failure") {
        const err = Cause.squash(result.cause);
        options.markError(err instanceof Error ? err.message : gt("Could not save the shortcut."));
        return;
      }
      options.markSaved();
    });
  };

  const handleRestoreKeybinding = (input: SettingsKeybindingTarget) => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    const key = canonicalShortcut(input.key) ?? input.key;
    options.setSaving();
    void removeKeybindingCmd({
      environmentId: envId,
      input: {
        key,
        command: input.command as KeybindingCommand,
        ...(input.when ? { when: input.when } : {}),
      },
    }).then((result) => {
      if (result._tag === "Failure") {
        const err = Cause.squash(result.cause);
        options.markError(
          err instanceof Error ? err.message : gt("Could not restore the default shortcut."),
        );
        return;
      }
      options.markSaved();
    });
  };

  const handleOpenLogs = () => {
    if (options.onOpenLogsOverride) {
      options.onOpenLogsOverride();
      return;
    }
    const envId = options.resolvedEnvId;
    const logsPath = options.serverConfig?.observability.logsDirectoryPath?.trim();
    if (!envId || !logsPath) {
      options.markError(gt("Log directory is unavailable for the active host."));
      return;
    }
    void openInEditorCmd({
      environmentId: envId,
      input: { cwd: logsPath, editor: "file-manager" },
    }).then((result) => {
      if (result._tag === "Failure") {
        const err = Cause.squash(result.cause);
        options.markError(
          err instanceof Error ? err.message : gt("Could not open application logs directory."),
        );
      }
    });
  };

  const handleClearCache = () => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    void ensureLocalApi()
      .dialogs.confirm(gt("Clear old caches and expired storage artifacts on this host?"), {
        variant: "destructive",
      })
      .then(async (confirmed) => {
        if (!confirmed) return;
        options.setSaving();
        const result = await runStorageCleanupCmd({ environmentId: envId, input: {} });
        if (result._tag === "Failure") {
          const err = Cause.squash(result.cause);
          options.markError(
            err instanceof Error ? err.message : gt("Could not clear local cache."),
          );
          return;
        }
        options.onRefreshStorage?.();
        options.markSaved();
      });
  };

  const handleReclaimDatabase = () => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    void ensureLocalApi()
      .dialogs.confirm(
        gt("Compact the SQLite database to reclaim unused space? The host may briefly restart."),
        { variant: "destructive" },
      )
      .then(async (confirmed) => {
        if (!confirmed) return;
        options.setSaving();
        const result = await reclaimDatabaseCmd({ environmentId: envId, input: {} });
        if (result._tag === "Failure") {
          const err = Cause.squash(result.cause);
          options.markError(
            err instanceof Error ? err.message : gt("Could not reclaim database space."),
          );
          return;
        }
        options.onRefreshStorage?.();
        options.markSaved();
      });
  };

  const handleAvatarFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setAvatarUploading(true);
    setAvatarError(null);
    void compressImageFileToDataUrl(file)
      .then((avatarUrl) => {
        options.onUpdateProfile({ avatarUrl });
      })
      .catch((error) => {
        const message =
          error instanceof Error ? error.message : gt("Could not process selected avatar image.");
        setAvatarError(message);
        options.markError(message);
      })
      .finally(() => {
        setAvatarUploading(false);
      });
  };

  const configuringProvider =
    configuringProviderId !== null
      ? (options.serverProviders.find((item) => item.instanceId === configuringProviderId) ?? null)
      : null;

  const configuringIdleCompaction: ProviderInstanceCompactionOverride = (() => {
    if (!configuringProvider) return "default";
    const config =
      options.environmentSettings.providerInstances[configuringProvider.instanceId]?.config;
    if (!config || typeof config !== "object" || Array.isArray(config)) return "default";
    const mode = (config as { idleCompaction?: unknown }).idleCompaction;
    if (mode === "onReturn" || mode === "beforeCacheExpires" || mode === "off") return mode;
    return "default";
  })();

  return {
    ...projectActions,
    configuringProvider,
    configuringIdleCompaction,
    setConfiguringProviderId,
    pairClientOpen,
    setPairClientOpen,
    avatarUploading,
    avatarError,
    handleConfigureProvider,
    handleToggleProviderEnabled,
    handleChangeProviderIdleCompaction,
    handleChangeDefaultModel,
    handleChangeFallbackModel,
    handleChangeReasoningEffort,
    handleChangeIdleCompaction,
    handleToggleProviderUpdateChecks,
    handleAddCustomModel,
    handleDeleteCustomModel,
    handleCreatePairingCredential,
    handleRevokeDevice,
    handleRevokeOtherClients,
    handleRevokeConnectDevice,
    handleUpsertKeybinding,
    handleRestoreKeybinding,
    handleOpenLogs,
    handleClearCache,
    handleReclaimDatabase,
    handleAvatarFileChange,
  };
}
