import { makeRevokeBotProjectEnvelope } from "@exodus/client-runtime/access";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import {
  findExistingAddProject,
  inferProjectTitleFromPath,
  type EnvironmentProject,
} from "@exodus/client-runtime/workspace";
import type { PersonaDocumentView } from "@exodus/contracts/bot";
import { Persona } from "@exodus/client-runtime/bot";
import type { ServerConfig, ServerProvider, ServerSettings } from "@exodus/contracts/host";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  AuthSessionId,
  ProviderDriverKind,
  ProviderInstanceId,
  type EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { msg, useGT } from "gt-react";
import { useState, type ChangeEvent } from "react";

import { newProjectId } from "~/host/identity/clientIds";
import { ensureLocalApi } from "~/host/localApi";
import { m } from "~/i18n/messages";
import { useUpdateEnvironmentSettings } from "~/state/settings/clientSettings";
import { authEnvironment } from "~/state/auth";
import { newExodusRequestId } from "~/state/exodus";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import type { ReasoningEffortLevel, UserProfilePatch } from "../settingsTypes";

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

function readCustomModelList(config: unknown): ReadonlyArray<{ slug: string; name: string }> {
  if (!config || typeof config !== "object" || Array.isArray(config)) return [];
  const raw = (config as { readonly customModels?: unknown }).customModels;
  if (!Array.isArray(raw)) return [];
  const entries: Array<{ slug: string; name: string }> = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim().length > 0) {
      entries.push({ slug: item.trim(), name: item.trim() });
    } else if (
      item &&
      typeof item === "object" &&
      "slug" in item &&
      typeof item.slug === "string" &&
      item.slug.trim().length > 0
    ) {
      const slug = item.slug.trim();
      const rawName = "name" in item && typeof item.name === "string" ? item.name.trim() : "";
      entries.push({ slug, name: rawName || slug });
    }
  }
  return entries;
}

export type SettingsDispatchCommand = (
  environmentId: EnvironmentId,
  envelope: CommandEnvelope,
) => Promise<AtomCommandResult<CommandReceipt, unknown>>;

function formatRevokeOutcomeError(tag: string): string {
  switch (tag) {
    case "version_conflict":
      return m(msg("Folder access changed concurrently. Refresh and try again."));
    case "permission_denied":
      return m(msg("This session lacks permission to revoke folder access."));
    case "target_invalidated":
      return m(msg("Folder access state changed. Refresh and try again."));
    default:
      return m(msg("Could not revoke folder access."));
  }
}

export async function revokeProjectFolderAccess(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly grants: DomainProjectionState["grants"];
  readonly dispatchCommand: SettingsDispatchCommand;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  const activeGrants = Object.values(input.grants).filter(
    (grant) => grant.projectId === input.projectId && grant.status === "active",
  );
  if (activeGrants.length === 0) {
    return {
      ok: false,
      message: m(msg("No Bots currently have access to this folder.")),
    };
  }

  for (const grant of activeGrants) {
    let result: AtomCommandResult<CommandReceipt, unknown>;
    try {
      result = await input.dispatchCommand(
        input.environmentId,
        makeRevokeBotProjectEnvelope({
          requestId: newExodusRequestId(),
          expectedVersion: grant.revision,
          botId: grant.botId,
          projectId: grant.projectId,
          reason: "User revoked folder access in Settings",
        }),
      );
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : m(msg("Could not revoke folder access.")),
      };
    }

    if (result._tag === "Failure") {
      const err = Cause.squash(result.cause);
      return {
        ok: false,
        message: err instanceof Error ? err.message : m(msg("Could not revoke folder access.")),
      };
    }

    if (result.value.outcome.kind !== "success") {
      return {
        ok: false,
        message: formatRevokeOutcomeError(result.value.outcome.error._tag),
      };
    }
  }

  return { ok: true };
}

export interface UseSettingsActionsOptions {
  readonly resolvedEnvId: EnvironmentId | null;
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

export function useSettingsActions(options: UseSettingsActionsOptions) {
  const gt = useGT();
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [projectSubmitting, setProjectSubmitting] = useState(false);
  const [projectDialogError, setProjectDialogError] = useState<string | null>(null);
  const [configuringProviderId, setConfiguringProviderId] = useState<string | null>(null);

  const createProjectCmd = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(options.resolvedEnvId);
  const mutateProviderInstanceCmd = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  const refreshProvidersCmd = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const revokeClientCmd = useAtomCommand(authEnvironment.revokeClient, { reportFailure: false });
  const openInEditorCmd = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const runStorageCleanupCmd = useAtomCommand(serverEnvironment.runStorageCleanup, {
    reportFailure: false,
  });

  const registerProjectFolder = async (workspaceRoot: string) => {
    const envId = options.resolvedEnvId;
    if (!envId) {
      const msgText = gt("Connect to a workspace host before adding a project folder.");
      setProjectDialogError(msgText);
      options.markError(msgText);
      return;
    }
    const existing = findExistingAddProject({
      projects: options.projects,
      environmentId: envId,
      path: workspaceRoot,
    });
    if (existing) {
      const msgText = gt("Folder is already added as {name}.", { name: existing.title });
      setProjectDialogError(msgText);
      options.markError(msgText);
      return;
    }
    setProjectSubmitting(true);
    setProjectDialogError(null);
    options.setSaving();
    const addProject = async () => {
      try {
        const result = await createProjectCmd({
          environmentId: envId,
          input: {
            projectId: newProjectId(),
            title: inferProjectTitleFromPath(workspaceRoot),
            workspaceRoot,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        });
        if (result._tag === "Failure") {
          const err = Cause.squash(result.cause);
          const msgText = err instanceof Error ? err.message : gt("Could not add project folder.");
          setProjectDialogError(msgText);
          options.markError(msgText);
          return;
        }
        setAddProjectOpen(false);
        options.markSaved();
      } catch (error) {
        const msgText =
          error instanceof Error ? error.message : gt("Could not add project folder.");
        setProjectDialogError(msgText);
        options.markError(msgText);
      }
    };
    await addProject().finally(() => setProjectSubmitting(false));
  };

  const handleAddProjectFolder = () => {
    if (options.onAddProjectFolderOverride) {
      options.onAddProjectFolderOverride();
      return;
    }
    if (typeof window !== "undefined" && window.desktopBridge) {
      void ensureLocalApi()
        .dialogs.pickFolder(
          options.resolvedEnvId ? { targetEnvironmentId: options.resolvedEnvId } : undefined,
        )
        .then((picked) => {
          if (picked) void registerProjectFolder(picked);
        });
      return;
    }
    setProjectDialogError(null);
    setAddProjectOpen(true);
  };

  const handleRevokeProjectFolder = (projectId: string) => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    const activeGrants = Object.values(options.grants).filter(
      (grant) => grant.projectId === projectId && grant.status === "active",
    );
    if (activeGrants.length === 0) {
      options.markError(gt("No Bots currently have access to this folder."));
      return;
    }
    const target = options.projects.find((item) => item.id === projectId);
    const botCount = activeGrants.length;
    const message = target
      ? botCount === 1
        ? gt(
            "Revoke Bot access (1 Bot) to {name} ({path})? All conversation history will be preserved.",
            {
              name: target.title,
              path: target.workspaceRoot,
            },
          )
        : gt(
            "Revoke Bot access ({count} Bots) to {name} ({path})? All conversation history will be preserved.",
            {
              count: botCount,
              name: target.title,
              path: target.workspaceRoot,
            },
          )
      : botCount === 1
        ? gt(
            "Revoke Bot access (1 Bot) to this folder? All conversation history will be preserved.",
          )
        : gt(
            "Revoke Bot access ({count} Bots) to this folder? All conversation history will be preserved.",
            { count: botCount },
          );
    void ensureLocalApi()
      .dialogs.confirm(message, { variant: "destructive" })
      .then(async (confirmed) => {
        if (!confirmed) return;
        options.setSaving();
        const outcome = await revokeProjectFolderAccess({
          environmentId: envId,
          projectId,
          grants: options.grants,
          dispatchCommand: options.dispatchCommand,
        });
        if (!outcome.ok) {
          options.markError(outcome.message);
          return;
        }
        options.markSaved();
      });
  };

  const handleChangeDefaultModel = (modelId: string) => {
    if (!options.resolvedEnvId) return;
    const matchingProvider = options.serverProviders.find(
      (provider) =>
        provider.models.some((model) => model.slug === modelId) ||
        readCustomModelList(
          options.environmentSettings.providerInstances[provider.instanceId]?.config,
        ).some((custom) => custom.slug === modelId),
    );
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

  const handleAddCustomModel = (providerId: string, slug: string) => {
    const envId = options.resolvedEnvId;
    const trimmedSlug = slug.trim();
    if (!trimmedSlug || !envId) return;
    const instanceId = ProviderInstanceId.make(providerId);
    const existingInstance = options.environmentSettings.providerInstances[instanceId];
    const matchedServerProvider = options.serverProviders.find((p) => p.instanceId === instanceId);
    const existingConfig =
      existingInstance?.config &&
      typeof existingInstance.config === "object" &&
      !Array.isArray(existingInstance.config)
        ? (existingInstance.config as Record<string, unknown>)
        : {};
    const currentCustomModels = readCustomModelList(existingConfig);
    if (currentCustomModels.some((entry) => entry.slug === trimmedSlug)) return;
    const nextCustomModels = [...currentCustomModels, { slug: trimmedSlug, name: trimmedSlug }];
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
            driver:
              existingInstance?.driver ??
              matchedServerProvider?.driver ??
              ProviderDriverKind.make(providerId),
            enabled: existingInstance?.enabled ?? matchedServerProvider?.enabled ?? true,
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
        options.markError(err instanceof Error ? err.message : gt("Could not add custom model."));
        return;
      }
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

  const handleConfigureProvider = (providerId: string) => {
    if (options.onConfigureProviderOverride) {
      options.onConfigureProviderOverride(providerId);
      return;
    }
    setConfiguringProviderId(providerId);
  };

  const handleRevokeDevice = (deviceId: string) => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    if (!options.canWriteAccess) {
      options.markError(gt("This session lacks permission to revoke paired clients."));
      return;
    }
    void ensureLocalApi()
      .dialogs.confirm(gt("Revoke this paired client session?"), { variant: "destructive" })
      .then(async (confirmed) => {
        if (!confirmed) return;
        options.setSaving();
        const result = await revokeClientCmd({
          environmentId: envId,
          input: { sessionId: AuthSessionId.make(deviceId) },
        });
        if (result._tag === "Failure") {
          const err = Cause.squash(result.cause);
          options.markError(
            err instanceof Error ? err.message : gt("Could not revoke paired client."),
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

  const handleAvatarFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    void compressImageFileToDataUrl(file)
      .then((avatarUrl) => {
        options.onUpdateProfile({ avatarUrl });
      })
      .catch((error) => {
        options.markError(
          error instanceof Error ? error.message : gt("Could not process selected avatar image."),
        );
      });
  };

  const configuringProvider =
    configuringProviderId !== null
      ? (options.serverProviders.find((item) => item.instanceId === configuringProviderId) ?? null)
      : null;

  return {
    addProjectOpen,
    setAddProjectOpen,
    projectSubmitting,
    projectDialogError,
    configuringProvider,
    setConfiguringProviderId,
    registerProjectFolder,
    handleAddProjectFolder,
    handleRevokeProjectFolder,
    handleConfigureProvider,
    handleToggleProviderEnabled,
    handleChangeDefaultModel,
    handleChangeReasoningEffort,
    handleAddCustomModel,
    handleRevokeDevice,
    handleOpenLogs,
    handleClearCache,
    handleAvatarFileChange,
  };
}
