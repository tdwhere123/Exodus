import {
  makeGrantBotProjectEnvelope,
  makeApproveProjectGrantRequestEnvelope,
  makeRevokeBotProjectEnvelope,
} from "@exodus/client-runtime/access";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import { type EnvironmentProject } from "@exodus/client-runtime/workspace";
import type { KeybindingCommand } from "@exodus/contracts/content";
import type { ServerConfig, ServerProvider, ServerSettings } from "@exodus/contracts/host";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  AuthSessionId,
  BotId,
  ProjectId,
  type EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import { pickModelSelection, withModelThinkingLevel } from "@exodus/shared/model";
import { pairingPermissions } from "@exodus/contracts/access";
import { pairingInput, verifiedPairingCredential } from "./pairing";
import { msg, useGT } from "gt-react";
import { useState, type ChangeEvent } from "react";

import { authEnvironment } from "~/environments/access";
import { newExodusRequestId } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import {
  useUpdateEnvironmentSettings,
  useUpdateEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "~/environments/settings/clientSettings";
import { shellEnvironment } from "~/environments/shell";
import { projectEnvironment } from "~/environments/workspace/projects";
import { ensureLocalApi } from "~/host/localApi";
import { m } from "~/i18n/messages";
import { useAtomCommand } from "~/rpc/atomHooks";
import type { SettingsSurfaceProps } from "../../settingsSurfaceProps";
import type { ModelPreferenceSlot, UserProfilePatch } from "../../settingsTypes";
import type {
  IssuedPairingCredential,
  ProviderInstanceCompactionOverride,
} from "../SettingsActionDialogs";
import {
  canonicalShortcut,
  canonicalWhen,
  readCustomModelsFromInstance,
} from "../settingsProjection";
import type { ProviderModelTarget } from "../../providers/providerAuthModel";
import { resolvePrimaryPiProvider } from "../useProviderAuthController";
import { errorFromCause, saveEnvPatch, type StatusCallbacks } from "./useSettingsPreferences";

export type SettingsDispatchCommand = (
  environmentId: EnvironmentId,
  envelope: CommandEnvelope,
) => Promise<AtomCommandResult<CommandReceipt, unknown>>;

const REVOKE_ERROR_TAGS: Record<string, string> = {
  version_conflict: msg("Folder access changed concurrently. Refresh and try again."),
  permission_denied: msg("This session lacks permission to revoke folder access."),
  target_invalidated: msg("Folder access state changed. Refresh and try again."),
};

async function dispatchOutcome(
  dispatch: SettingsDispatchCommand,
  envId: EnvironmentId,
  envelope: CommandEnvelope,
  fallback: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  try {
    const res = await dispatch(envId, envelope);
    if (res._tag === "Failure") return { ok: false, message: errorFromCause(res.cause, fallback) };
    if (res.value.outcome.kind === "success") return { ok: true };
    return {
      ok: false,
      message: m(
        REVOKE_ERROR_TAGS[res.value.outcome.error._tag] ?? msg("Could not revoke folder access."),
      ),
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : fallback };
  }
}

function folderRecipients(
  projectId: string,
  grants: DomainProjectionState["grants"],
  bots?: DomainProjectionState["bots"],
) {
  const entries = Object.values(grants).filter((g) => g.projectId === projectId);
  if (!bots) return entries.filter((g) => g.status === "active");
  return Object.values(bots).flatMap((bot) => {
    const grant = entries.find((g) => g.botId === bot.botId);
    if (bot.lifecycle !== "active" || grant?.status === "revoked") return [];
    return [
      { botId: bot.botId, projectId: ProjectId.make(projectId), revision: grant?.revision ?? null },
    ];
  });
}

export async function revokeProjectFolderAccess(input: {
  readonly bots?: DomainProjectionState["bots"];
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly grants: DomainProjectionState["grants"];
  readonly dispatchCommand: SettingsDispatchCommand;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  const active = folderRecipients(input.projectId, input.grants, input.bots);
  if (active.length === 0)
    return { ok: false, message: m(msg("No Bots currently have access to this folder.")) };
  const fallback = m(msg("Could not revoke folder access."));
  for (const g of active) {
    const out = await dispatchOutcome(
      input.dispatchCommand,
      input.environmentId,
      makeRevokeBotProjectEnvelope({
        requestId: newExodusRequestId(),
        expectedVersion: g.revision,
        botId: g.botId,
        projectId: g.projectId,
        reason: "User revoked folder access in Settings",
      }),
      fallback,
    );
    if (!out.ok) return out;
  }
  return { ok: true };
}

const QUIET_CMD = { reportFailure: false };

const readDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () =>
      typeof r.result === "string"
        ? resolve(r.result)
        : reject(new Error("Could not read image file."));
    r.onerror = () => reject(r.error ?? new Error("Could not read image file."));
    r.readAsDataURL(file);
  });

async function compressImageFileToDataUrl(file: File): Promise<string> {
  const raw = await readDataUrl(file);
  if (typeof Image === "undefined" || typeof document === "undefined") return raw;
  return new Promise<string>((resolve) => {
    Object.assign(new Image(), {
      onerror: () => resolve(raw),
      onload: function (this: HTMLImageElement) {
        try {
          const [w, h] = [
            this.naturalWidth || this.width || 256,
            this.naturalHeight || this.height || 256,
          ];
          const k = Math.min(1, 256 / Math.max(w, h));
          const c = Object.assign(document.createElement("canvas"), {
            width: Math.max(1, Math.round(w * k)),
            height: Math.max(1, Math.round(h * k)),
          });
          const ctx = c.getContext("2d");
          if (!ctx) return resolve(raw);
          ctx.drawImage(this, 0, 0, c.width, c.height);
          const out = c.toDataURL("image/webp", 0.86);
          resolve(out.startsWith("data:image/") ? out : c.toDataURL("image/png"));
        } catch {
          resolve(raw);
        }
      },
      src: raw,
    });
  });
}

const rawSlug = (x: unknown) =>
  typeof x === "string"
    ? x
    : x && typeof x === "object" && "slug" in x && typeof x.slug === "string"
      ? x.slug
      : "";
const cfgObj = (cfg: unknown) =>
  cfg && typeof cfg === "object" && !Array.isArray(cfg) ? (cfg as Record<string, unknown>) : {};

interface UseSettingsActionsOptions extends StatusCallbacks {
  readonly bots: DomainProjectionState["bots"];
  readonly projectGrantRequests: DomainProjectionState["projectGrantRequests"];
  readonly resolvedEnvId: EnvironmentId | null;
  readonly hostAddress?: string | null | undefined;
  readonly serverConfig:
    | Pick<ServerConfig, "environment" | "observability" | "directEndpoints">
    | null
    | undefined;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly grants: DomainProjectionState["grants"];
  readonly dispatchCommand: SettingsDispatchCommand;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly environmentSettings: ServerSettings;
  readonly canWriteAccess: boolean;
  readonly canWriteHostSettings: boolean;
  readonly canManageProviders: boolean;
  readonly canManageProjects: boolean;
  readonly onUpdateProfile: (patch: UserProfilePatch) => void;
  readonly onAddProjectFolderOverride?: (() => void) | undefined;
  readonly onOpenLogsOverride?: (() => void) | undefined;
  readonly onConfigureProviderOverride?: ((providerId: string) => void) | undefined;
  readonly onRefreshStorage?: (() => void) | undefined;
}

export function useSettingsActions(o: UseSettingsActionsOptions) {
  const gt = useGT();
  const [s, setS] = useState({
    addProjectOpen: false,
    configuringProviderId: null as string | null,
    pairClientOpen: false,
    avatarUploading: false,
    avatarError: null as string | null,
  });
  const patchS = (p: Partial<typeof s>) => setS((c) => ({ ...c, ...p }));
  const envId = o.resolvedEnvId;
  const updateEnv = useUpdateEnvironmentSettings(envId);
  const toggleFavorite = useToggleEnvironmentModelFavorite(envId);
  const savePreferences = useUpdateEnvironmentModelPreferences(envId);

  const folderCommand = useAtomCommand(projectEnvironment.workbenchFolder, QUIET_CMD);
  const deleteProj = useAtomCommand(projectEnvironment.delete, QUIET_CMD);
  const mutateProv = useAtomCommand(serverEnvironment.mutateProviderInstance, QUIET_CMD);
  const refreshProv = useAtomCommand(serverEnvironment.refreshProviders, QUIET_CMD);
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, QUIET_CMD);
  const revokeOthers = useAtomCommand(authEnvironment.revokeOtherClients, QUIET_CMD);
  const revokeConnect = useAtomCommand(authEnvironment.revokeConnectDevice, QUIET_CMD);
  const upsertKb = useAtomCommand(serverEnvironment.upsertKeybinding, QUIET_CMD);
  const removeKb = useAtomCommand(serverEnvironment.removeKeybinding, QUIET_CMD);
  const createPair = useAtomCommand(authEnvironment.createPairingCredential, QUIET_CMD);
  const revokePair = useAtomCommand(authEnvironment.revokePairingLink, QUIET_CMD);
  const openEditor = useAtomCommand(shellEnvironment.openInEditor, QUIET_CMD);
  const reclaimDb = useAtomCommand(serverEnvironment.reclaimDatabaseSpace, QUIET_CMD);

  const saveEnv = (patch: Record<string, unknown>, failMsg: string) =>
    saveEnvPatch(envId, patch, failMsg, o, updateEnv);

  const envCmd = async <T>(
    failMsg: string,
    run: (id: EnvironmentId) => Promise<AtomCommandResult<T, unknown>>,
    onOk?: (value: T) => void,
  ) => {
    if (!envId) return false;
    o.setSaving();
    const res = await run(envId);
    if (res._tag === "Failure") {
      o.markError(errorFromCause(res.cause, failMsg));
      return false;
    }
    onOk?.(res.value);
    o.markSaved();
    return true;
  };

  const confirmEnv = (
    prompt: string,
    run: (
      id: EnvironmentId,
    ) => Promise<
      { readonly ok: boolean; readonly message?: string } | AtomCommandResult<unknown, unknown>
    >,
    failMsg: string,
    opts?: { readonly denied?: string | undefined; readonly onOk?: (() => void) | undefined },
  ) => {
    if (!envId) return;
    if (opts?.denied) return o.markError(opts.denied);
    void ensureLocalApi()
      .dialogs.confirm(prompt, { variant: "destructive" })
      .then(async (ok) => {
        if (!ok) return;
        o.setSaving();
        const res = await run(envId);
        const err =
          "ok" in res
            ? res.ok
              ? null
              : (res.message ?? failMsg)
            : res._tag === "Failure"
              ? errorFromCause(res.cause, failMsg)
              : null;
        if (err) return o.markError(err);
        opts?.onOk?.();
        o.markSaved();
      });
  };

  const mutateProvider = (
    p: ServerProvider,
    mut: { enabled?: boolean; configPatch?: Readonly<Record<string, unknown>> },
    failMsg: string,
    refresh = false,
  ) => {
    const ex = o.environmentSettings.providerInstances[p.instanceId];
    void envCmd(
      failMsg,
      (environmentId) =>
        mutateProv({
          environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: p.instanceId,
              instance: {
                ...ex,
                driver: ex?.driver ?? p.driver,
                enabled: mut.enabled ?? ex?.enabled ?? p.enabled,
                ...(mut.configPatch
                  ? { config: { ...cfgObj(ex?.config), ...mut.configPatch } }
                  : {}),
              },
            },
          },
        }),
      () => refresh && envId && void refreshProv({ environmentId: envId, input: {} }),
    );
  };

  const mutateCustomModels = (
    providerId: string,
    failMsg: string,
    refresh: boolean,
    update: (
      cur: ReadonlyArray<unknown>,
      target: { runtime: ServerProvider | undefined; provider: ServerProvider },
    ) => ReadonlyArray<unknown> | null,
  ) => {
    if (!envId) return;
    const runtime = o.serverProviders.find((p) => p.instanceId === providerId);
    const provider = runtime ?? resolvePrimaryPiProvider(o.serverProviders);
    if (!provider) return o.markError(gt("The model provider is unavailable."));
    const raw = cfgObj(
      o.environmentSettings.providerInstances[provider.instanceId]?.config,
    ).customModels;
    const next = update(Array.isArray(raw) ? raw : [], { runtime, provider });
    if (next) mutateProvider(provider, { configPatch: { customModels: next } }, failMsg, refresh);
  };

  const registerProjectFolder = async (
    input: import("@exodus/contracts/workspace").WorkbenchFolderCommand,
  ) => {
    if (!envId) return { kind: "denied" } as const;
    const result = await folderCommand({ environmentId: envId, input });
    if (result._tag === "Failure")
      throw new Error(
        gt("Could not check folder registration. Inspect the folder again before retrying."),
      );
    return result.value;
  };

  const handleCreatePairingCredential = async (
    label: string,
    operate: boolean,
    mode: "client" | "peer" = "client",
  ): Promise<({ ok: true } & IssuedPairingCredential) | { ok: false; message: string }> => {
    const fail = (message: string) => ({ ok: false as const, message });
    if (!envId) return fail(gt("Connect to a workspace host before pairing a new client."));
    if (!o.canWriteAccess)
      return fail(gt("This session lacks permission to issue pairing credentials."));
    const input = pairingInput(label, operate);
    const res = await createPair({ environmentId: envId, input });
    if (res._tag === "Failure")
      return fail(gt("Could not confirm issuance. Check pairing codes before retrying."));
    const directEndpoints = o.serverConfig?.directEndpoints ?? [];
    const verifiedTunnelUrl =
      directEndpoints.find((ep) => ep.kind === "tunnel")?.httpBaseUrl ?? null;
    const primaryAddress = verifiedTunnelUrl ?? o.hostAddress;
    const fallbackUrls = [
      ...(verifiedTunnelUrl && o.hostAddress ? [o.hostAddress] : []),
      ...directEndpoints
        .filter((ep) => ep.httpBaseUrl !== primaryAddress)
        .map((ep) => ep.httpBaseUrl),
    ];
    const verified = verifiedPairingCredential(
      pairingPermissions(input),
      res.value,
      primaryAddress,
      {
        environmentId: o.serverConfig?.environment.environmentId ?? envId,
        hostKeyFingerprint: o.serverConfig?.environment.hostKeyFingerprint,
        hostLabel: o.serverConfig?.environment.label,
        fallbackUrls,
        mode,
      },
    );
    return verified
      ? { ok: true, ...verified }
      : fail(gt("Permissions could not be verified. Revoke the new code before retrying."));
  };

  const cfgProv =
    s.configuringProviderId !== null
      ? (o.serverProviders.find((p) => p.instanceId === s.configuringProviderId) ?? null)
      : null;
  const rawMode = cfgProv
    ? cfgObj(o.environmentSettings.providerInstances[cfgProv.instanceId]?.config).idleCompaction
    : undefined;
  const configuringIdleCompaction: ProviderInstanceCompactionOverride =
    rawMode === "onReturn" || rawMode === "beforeCacheExpires" || rawMode === "off"
      ? rawMode
      : "default";
  const confirmedRevocation = (
    result: AtomCommandResult<{ readonly revoked: boolean }, unknown>,
  ) => ({
    ok: result._tag === "Success" && result.value.revoked,
  });
  const deniedClientMsg = o.canWriteAccess
    ? undefined
    : gt("This session lacks permission to revoke paired clients.");

  const saveModelSlot = (
    field: ModelPreferenceSlot,
    target: ProviderModelTarget | null,
    errMsg: string,
  ) => {
    if (target === null) {
      if (field === "fallbackModelSelection") saveEnv({ fallbackModelSelection: null }, errMsg);
      return;
    }
    if (!target.instanceId) return o.markError(errMsg);
    const current = o.environmentSettings[field];
    const next = pickModelSelection(current, target.instanceId, target.id);
    if (next !== current) saveEnv({ [field]: next }, errMsg);
  };

  const modelHandlers = o.canWriteHostSettings
    ? {
        onChangeDefaultModel: (target: ProviderModelTarget) =>
          saveModelSlot(
            "textGenerationModelSelection",
            target,
            gt("Could not update default model."),
          ),
        onChangeFallbackModel: (target: ProviderModelTarget | null) =>
          saveModelSlot("fallbackModelSelection", target, gt("Could not update fallback model.")),
        onToggleModelFavorite: ({ id, instanceId }: ProviderModelTarget) => {
          if (instanceId) void toggleFavorite(instanceId, id);
        },
        onToggleModelVisibility: ({ id, instanceId }: ProviderModelTarget, visible: boolean) => {
          if (instanceId)
            void savePreferences({
              setModelsHidden: [{ provider: instanceId, model: id, hidden: !visible }],
            });
        },
      }
    : {};

  const kbEntry = (command: string, key: string, when?: string) => ({
    key,
    command: command as KeybindingCommand,
    ...(when ? { when } : {}),
  });

  const kbCmd = (
    failMsg: string,
    command: string,
    key: string,
    when?: string,
    replace?: { key: string; command: string; when?: string },
  ) =>
    void envCmd(failMsg, (environmentId) =>
      replace !== undefined
        ? upsertKb({
            environmentId,
            input: {
              ...kbEntry(command, key, when),
              ...(replace.key
                ? { replace: kbEntry(replace.command, replace.key, replace.when) }
                : {}),
            },
          })
        : removeKb({ environmentId, input: kbEntry(command, key, when) }),
    );

  const storageConfirm = (
    prompt: string,
    run: (id: EnvironmentId) => Promise<AtomCommandResult<unknown, unknown>>,
    failMsg: string,
  ) => confirmEnv(prompt, run, failMsg, { onOk: o.onRefreshStorage });

  const projectHandlers = {
    onAddProjectFolder: () => {
      if (o.onAddProjectFolderOverride) return o.onAddProjectFolderOverride();
      patchS({ addProjectOpen: true });
    },
    onToggleProjectBotGrant: (projectId, botId, access, pendingId) => {
      if (!envId) return;
      const ex = Object.values(o.grants).find(
        (g) => g.projectId === projectId && g.botId === botId,
      );
      const fallback = gt("Could not update folder access for this Bot.");
      const base = {
        requestId: newExodusRequestId(),
        botId: ex?.botId ?? BotId.make(botId),
        projectId: ex?.projectId ?? ProjectId.make(projectId),
      };
      const pending = pendingId ? o.projectGrantRequests[pendingId] : undefined;
      if (
        pendingId &&
        (!pending ||
          !access ||
          pending.status !== "pending" ||
          pending.botId !== botId ||
          pending.projectId !== projectId)
      ) {
        return o.markError(fallback);
      }
      const env =
        pending && access
          ? makeApproveProjectGrantRequestEnvelope({
              requestId: base.requestId,
              grantRequestId: pending.requestId,
              expectedVersion: pending.version,
              access,
            })
          : access
            ? makeGrantBotProjectEnvelope({
                access,
                ...base,
                expectedVersion: ex?.revision ?? null,
                reason: "User granted folder access in Settings",
              })
            : makeRevokeBotProjectEnvelope({
                ...base,
                expectedVersion: ex?.revision ?? null,
                reason: "User revoked folder access in Settings",
              });
      o.setSaving();
      void dispatchOutcome(o.dispatchCommand, envId, env, fallback).then((out) =>
        out.ok ? o.markSaved() : o.markError(out.message),
      );
    },
    onRevokeProjectFolder: (projectId) => {
      if (!envId) return;
      const n = folderRecipients(projectId, o.grants, o.bots).length;
      if (n === 0) return o.markError(gt("No Bots currently have access to this folder."));
      const t = o.projects.find((p) => p.id === projectId);
      confirmEnv(
        t
          ? n === 1
            ? gt(
                "Revoke Bot access (1 Bot) to {name} ({path})? All conversation history will be preserved.",
                { name: t.title, path: t.workspaceRoot },
              )
            : gt(
                "Revoke Bot access ({count} Bots) to {name} ({path})? All conversation history will be preserved.",
                { count: n, name: t.title, path: t.workspaceRoot },
              )
          : n === 1
            ? gt(
                "Revoke Bot access (1 Bot) to this folder? All conversation history will be preserved.",
              )
            : gt(
                "Revoke Bot access ({count} Bots) to this folder? All conversation history will be preserved.",
                { count: n },
              ),
        (environmentId) =>
          revokeProjectFolderAccess({
            environmentId,
            projectId,
            grants: o.grants,
            bots: o.bots,
            dispatchCommand: o.dispatchCommand,
          }),
        gt("Could not revoke folder access."),
      );
    },
    onDeleteProjectFolder: (projectId) => {
      const t = o.projects.find((p) => p.id === projectId);
      confirmEnv(
        t
          ? gt("Remove {name} ({path}) from Exodus? Files on disk will not be deleted.", {
              name: t.title,
              path: t.workspaceRoot,
            })
          : gt("Remove this project folder from Exodus? Files on disk will not be deleted."),
        (environmentId) =>
          deleteProj({ environmentId, input: { projectId: ProjectId.make(projectId) } }),
        gt("Could not remove project folder."),
      );
    },
  } satisfies Partial<SettingsSurfaceProps>;
  const providerHandlers = {
    onConfigureProvider: (id) =>
      o.onConfigureProviderOverride
        ? o.onConfigureProviderOverride(id)
        : patchS({ configuringProviderId: id }),
    onAddCustomModel: (providerId, slug) => {
      const trimmed = slug.trim();
      if (!trimmed) return;
      mutateCustomModels(
        providerId,
        gt("Could not add custom model."),
        false,
        (cur, { runtime, provider }) => {
          const prefix = trimmed.split("/", 1)[0];
          const qualified =
            trimmed.includes("/") &&
            (prefix === providerId ||
              provider.subProviders?.some((u) => u.name === prefix) ||
              provider.models.some((e) => e.subProvider === prefix));
          const modelSlug = runtime || qualified ? trimmed : `${providerId}/${trimmed}`;
          return readCustomModelsFromInstance(o.environmentSettings, provider.instanceId).some(
            (e) => e.slug === modelSlug,
          )
            ? null
            : [...cur, { slug: modelSlug, name: modelSlug }];
        },
      );
    },
    onDeleteCustomModel: (providerId, modelId) =>
      modelId.trim() &&
      mutateCustomModels(providerId, gt("Could not remove custom model."), true, (cur) =>
        cur.filter((e) => rawSlug(e).trim() !== modelId),
      ),
  } satisfies Partial<SettingsSurfaceProps>;
  const generationHandlers = {
    onChangeReasoningEffort: (field, target, effort) => {
      const current = o.environmentSettings[field];
      const error = gt("Could not update reasoning effort.");
      if (!current || target.instanceId !== current.instanceId || target.id !== current.model)
        return o.markError(error);
      const model = o.serverProviders
        .find((p) => p.instanceId === current.instanceId)
        ?.models.find((entry) => entry.slug === current.model);
      const next = withModelThinkingLevel(current, model?.capabilities, effort);
      if (!next) return o.markError(error);
      saveEnv({ [field]: next }, error);
    },
    onChangeIdleCompaction: (idleCompaction) =>
      saveEnv({ idleCompaction }, gt("Could not update idle compaction policy.")),
    onToggleProviderUpdateChecks: (enableProviderUpdateChecks) =>
      saveEnv({ enableProviderUpdateChecks }, gt("Could not update the model catalog preference.")),
  } satisfies Partial<SettingsSurfaceProps>;

  const surfaceHandlers = {
    avatarUploading: s.avatarUploading,
    avatarError: s.avatarError,
    ...(o.canManageProjects ? projectHandlers : {}),
    ...(o.canManageProviders ? providerHandlers : {}),
    ...(o.canWriteHostSettings ? generationHandlers : {}),
    ...modelHandlers,
    onUpdateWorktreeDefaults: o.canWriteHostSettings
      ? (patch) => saveEnv(patch, gt("Could not update worktree defaults."))
      : undefined,
    onUpdateProjectPreference: o.canWriteHostSettings
      ? (setProjectPreference) => {
          if (
            !o.projects.some(
              (p) =>
                p.environmentId === envId &&
                !p.isScratch &&
                p.id === setProjectPreference.projectId,
            )
          ) {
            return o.markError(gt("Could not update project settings."));
          }
          saveEnv({ setProjectPreference }, gt("Could not update project settings."));
        }
      : undefined,
    onPairNewClient: () => patchS({ pairClientOpen: true }),
    onRevokePairingLink: (id) =>
      confirmEnv(
        gt("Revoke this pairing code or pending Connect request?"),
        (environmentId) => revokePair({ environmentId, input: { id } }).then(confirmedRevocation),
        gt("Could not confirm revocation. Check the client list."),
        { denied: deniedClientMsg },
      ),
    onRevokeDevice: (id) =>
      confirmEnv(
        gt("Revoke this paired client session?"),
        (environmentId) =>
          revokeClient({ environmentId, input: { sessionId: AuthSessionId.make(id) } }).then(
            confirmedRevocation,
          ),
        gt("Could not revoke paired client."),
        { denied: deniedClientMsg },
      ),
    onRevokeOtherClients: () =>
      confirmEnv(
        gt("Revoke every paired client except this one?"),
        (environmentId) =>
          revokeOthers({ environmentId, input: null }).then((result) => ({
            ok: result._tag === "Success",
          })),
        gt("Could not revoke the other paired clients."),
        { denied: deniedClientMsg },
      ),
    onRevokeConnectDevice: (proofKeyThumbprint) =>
      confirmEnv(
        gt("Revoke this connect device?"),
        (environmentId) =>
          revokeConnect({ environmentId, input: { proofKeyThumbprint } }).then(confirmedRevocation),
        gt("Could not revoke the connect device."),
        {
          denied: o.canWriteAccess
            ? undefined
            : gt("This session lacks permission to revoke a connect device."),
        },
      ),
    onUpsertKeybinding: (input) => {
      const key = canonicalShortcut(input.key);
      const rep = input.replace ? canonicalShortcut(input.replace.key) : null;
      if (key === null || (input.replace && rep === null))
        return o.markError(gt("That shortcut is not valid."));
      const r = input.replace;
      kbCmd(
        gt("Could not save the shortcut."),
        input.command,
        key,
        input.when ? (canonicalWhen(input.when) ?? input.when) : undefined,
        r && rep
          ? { key: r.when ? r.key : rep, command: r.command, ...(r.when ? { when: r.when } : {}) }
          : undefined,
      );
    },
    onRestoreKeybinding: (input) =>
      kbCmd(
        gt("Could not restore the default shortcut."),
        input.command,
        canonicalShortcut(input.key) ?? input.key,
        input.when,
      ),
    onOpenLogs: () => {
      if (o.onOpenLogsOverride) return o.onOpenLogsOverride();
      const cwd = o.serverConfig?.observability.logsDirectoryPath?.trim();
      if (!envId || !cwd)
        return o.markError(gt("Log directory is unavailable for the active host."));
      void openEditor({ environmentId: envId, input: { cwd, editor: "file-manager" } }).then(
        (res) =>
          res._tag === "Failure" &&
          o.markError(errorFromCause(res.cause, gt("Could not open application logs directory."))),
      );
    },
    onReclaimDatabase: () =>
      storageConfirm(
        gt("Compact the SQLite database to reclaim unused space? The host may briefly restart."),
        (environmentId) => reclaimDb({ environmentId, input: {} }),
        gt("Could not reclaim database space."),
      ),
  } satisfies Partial<SettingsSurfaceProps>;

  return {
    addProjectOpen: s.addProjectOpen,
    setAddProjectOpen: (addProjectOpen: boolean) => patchS({ addProjectOpen }),
    registerProjectFolder,
    configuringProvider: cfgProv,
    configuringIdleCompaction,
    setConfiguringProviderId: (configuringProviderId: string | null) =>
      patchS({ configuringProviderId }),
    pairClientOpen: s.pairClientOpen,
    setPairClientOpen: (pairClientOpen: boolean) => patchS({ pairClientOpen }),
    handleCreatePairingCredential,
    handleToggleProviderEnabled: (p: ServerProvider, enabled: boolean) =>
      mutateProvider(p, { enabled }, gt("Could not update provider availability."), true),
    handleChangeProviderIdleCompaction: (
      p: ServerProvider,
      idleCompaction: ProviderInstanceCompactionOverride,
    ) =>
      mutateProvider(
        p,
        { configPatch: { idleCompaction } },
        gt("Could not update provider compaction setting."),
      ),
    handleAvatarFileChange: (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      patchS({ avatarUploading: true, avatarError: null });
      void compressImageFileToDataUrl(file)
        .then((avatarUrl) => o.onUpdateProfile({ avatarUrl }))
        .catch((err) => {
          const msgText =
            err instanceof Error ? err.message : gt("Could not process selected avatar image.");
          patchS({ avatarError: msgText });
          o.markError(msgText);
        })
        .finally(() => patchS({ avatarUploading: false }));
    },
    surfaceHandlers,
  };
}
