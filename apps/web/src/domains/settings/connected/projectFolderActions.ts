import {
  makeGrantBotProjectEnvelope,
  makeRevokeBotProjectEnvelope,
} from "@exodus/client-runtime/access";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import {
  findExistingAddProject,
  inferProjectTitleFromPath,
  type EnvironmentProject,
} from "@exodus/client-runtime/workspace";
import type { ServerSettings } from "@exodus/contracts/host";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import { BotId, ProjectId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { msg, useGT } from "gt-react";
import { useState } from "react";

import { newProjectId } from "~/host/identity/clientIds";
import { ensureLocalApi } from "~/host/localApi";
import { m } from "~/i18n/messages";
import { newExodusRequestId } from "~/environments/exodus";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useUpdateEnvironmentSettings } from "~/environments/settings/clientSettings";
import { useAtomCommand } from "~/rpc/atomHooks";
import type { WorktreeDefaultsData } from "../settingsTypes";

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

export interface UseProjectSettingsActionsOptions {
  readonly resolvedEnvId: EnvironmentId | null;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly grants: DomainProjectionState["grants"];
  readonly dispatchCommand: SettingsDispatchCommand;
  readonly environmentSettings: ServerSettings;
  readonly markSaved: () => void;
  readonly markError: (message: string) => void;
  readonly setSaving: () => void;
  readonly onAddProjectFolderOverride?: (() => void) | undefined;
}

export function useProjectSettingsActions(options: UseProjectSettingsActionsOptions) {
  const gt = useGT();
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [projectSubmitting, setProjectSubmitting] = useState(false);
  const [projectDialogError, setProjectDialogError] = useState<string | null>(null);

  const createProjectCmd = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const deleteProjectCmd = useAtomCommand(projectEnvironment.delete, { reportFailure: false });
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(options.resolvedEnvId);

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

  const handleToggleProjectBotGrant = (projectId: string, botId: string, granted: boolean) => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    const existingGrant = Object.values(options.grants).find(
      (grant) => grant.projectId === projectId && grant.botId === botId,
    );
    options.setSaving();
    const envelope = granted
      ? makeGrantBotProjectEnvelope({
          requestId: newExodusRequestId(),
          expectedVersion: existingGrant?.revision ?? null,
          botId: BotId.make(botId),
          projectId: ProjectId.make(projectId),
          reason: "User granted folder access in Settings",
        })
      : existingGrant
        ? makeRevokeBotProjectEnvelope({
            requestId: newExodusRequestId(),
            expectedVersion: existingGrant.revision,
            botId: existingGrant.botId,
            projectId: existingGrant.projectId,
            reason: "User revoked folder access in Settings",
          })
        : null;
    if (!envelope) {
      options.markError(gt("Could not update folder access for this Bot."));
      return;
    }
    void options.dispatchCommand(envId, envelope).then((result) => {
      if (result._tag === "Failure") {
        const err = Cause.squash(result.cause);
        options.markError(
          err instanceof Error ? err.message : gt("Could not update folder access for this Bot."),
        );
        return;
      }
      if (result.value.outcome.kind !== "success") {
        options.markError(formatRevokeOutcomeError(result.value.outcome.error._tag));
        return;
      }
      options.markSaved();
    });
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
            { name: target.title, path: target.workspaceRoot },
          )
        : gt(
            "Revoke Bot access ({count} Bots) to {name} ({path})? All conversation history will be preserved.",
            { count: botCount, name: target.title, path: target.workspaceRoot },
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

  const handleDeleteProjectFolder = (projectId: string) => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    const target = options.projects.find((item) => item.id === projectId);
    const message = target
      ? gt("Remove {name} ({path}) from Exodus? Files on disk will not be deleted.", {
          name: target.title,
          path: target.workspaceRoot,
        })
      : gt("Remove this project folder from Exodus? Files on disk will not be deleted.");
    void ensureLocalApi()
      .dialogs.confirm(message, { variant: "destructive" })
      .then(async (confirmed) => {
        if (!confirmed) return;
        options.setSaving();
        const result = await deleteProjectCmd({
          environmentId: envId,
          input: { projectId: ProjectId.make(projectId) },
        });
        if (result._tag === "Failure") {
          const err = Cause.squash(result.cause);
          options.markError(
            err instanceof Error ? err.message : gt("Could not remove project folder."),
          );
          return;
        }
        options.markSaved();
      });
  };

  const handleUpdateWorktreeDefaults = (patch: Partial<WorktreeDefaultsData>) => {
    if (!options.resolvedEnvId) return;
    const serverPatch: Record<string, unknown> = {};
    if (patch.worktreesDirectory !== undefined) {
      serverPatch.worktreesDirectory = patch.worktreesDirectory;
    }
    if (patch.defaultAutoPull !== undefined) {
      serverPatch.defaultAutoPull = patch.defaultAutoPull;
    }
    if (patch.defaultThreadEnvMode !== undefined) {
      serverPatch.defaultThreadEnvMode =
        patch.defaultThreadEnvMode === "inherit" ? null : patch.defaultThreadEnvMode;
    }
    if (
      patch.worktreeCleanupEnabled !== undefined ||
      patch.worktreeCleanupAfterDays !== undefined
    ) {
      const current = options.environmentSettings.worktreeCleanup;
      const enabled = patch.worktreeCleanupEnabled ?? current?.mode === "custom";
      if (!enabled) {
        serverPatch.worktreeCleanup = { mode: "off" };
      } else {
        const existingRules = current?.mode === "custom" ? current.rules : null;
        serverPatch.worktreeCleanup = {
          mode: "custom",
          rules: {
            worktreeKeepWhen: existingRules?.worktreeKeepWhen ?? "uncommitted-changes",
            worktreeAfterDays:
              patch.worktreeCleanupAfterDays ?? existingRules?.worktreeAfterDays ?? 14,
            worktreeSettledAfterDays: existingRules?.worktreeSettledAfterDays ?? null,
            worktreeOnMerge: existingRules?.worktreeOnMerge ?? true,
            worktreeOnDelete: existingRules?.worktreeOnDelete ?? true,
            worktreeUnchanged: existingRules?.worktreeUnchanged ?? true,
          },
        };
      }
    }
    if (Object.keys(serverPatch).length === 0) return;
    options.setSaving();
    updateEnvironmentSettings(serverPatch, {
      onSaved: options.markSaved,
      onFailed: () => options.markError(gt("Could not update worktree defaults.")),
    });
  };

  return {
    addProjectOpen,
    setAddProjectOpen,
    projectSubmitting,
    projectDialogError,
    registerProjectFolder,
    handleAddProjectFolder,
    handleToggleProjectBotGrant,
    handleRevokeProjectFolder,
    handleDeleteProjectFolder,
    handleUpdateWorktreeDefaults,
  };
}
