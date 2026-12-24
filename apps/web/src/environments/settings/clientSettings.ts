import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import { useRef, useSyncExternalStore, use } from "react";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/with-selector";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  requiredScopesForServerSettingsPatch,
  type ServerSettings,
  ServerSettingsPatch,
} from "@exodus/contracts/host";
import { AuthSettingsWriteScope, sessionGrantsScope } from "@exodus/contracts/access";
import type {
  EnvironmentId,
  ProviderInstanceMutation,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettingsPatch,
  type ClientSettings,
  type UnifiedSettings,
} from "@exodus/contracts/host/settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import {
  createClientSettingsStore,
  type ClientSettingsHydrationStatus,
  filterSharedServerPatch,
  splitSharedServerPatch,
  supportsSharedSettingsSync,
} from "@exodus/client-runtime/host";
import { ensureLocalApi } from "~/host/localApi";
import { subscribeBrowserClientSettingsWrites } from "~/host/clientPersistenceStorage";
import { resolveModelPreferences } from "@exodus/shared/serverSettings";
import * as Equal from "effect/Equal";
import * as Struct from "effect/Struct";
import { AsyncResult, Atom } from "effect/reactivity";
import { toastManager } from "~/ui/layout/toast";
import { isHostedStaticApp } from "~/host/hostedPairing";
import { primaryServerSettingsAtom, serverEnvironment } from "../server";
import { useEnvironments, usePrimaryEnvironment } from "../environments";
import { useAtomCommand } from "~/rpc/atomHooks";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import {
  environmentIdsKey,
  environmentSession,
  environmentSessionStatesAtom,
  readEnvironmentScope,
  useEnvironmentScope,
} from "../access";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { registerConfirmTerminalCloseReader } from "./confirmTerminalClosePreference";

type UnifiedSettingsPatch = ServerSettingsPatch & ClientSettingsPatch;
const {
  getClientSettingsHydrationStatusSnapshot,
  subscribeClientSettings,
  getClientSettingsHydratedSnapshot,
  subscribeClientSettingsHydration,
  persistClientSettingsPatch,
  persistClientSettingsUpdate,
  getClientSettings,
  ensureClientSettingsHydrated,
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} = createClientSettingsStore({
  getClientSettings: () => ensureLocalApi().persistence.getClientSettings(),
  setClientSettings: (settings) => ensureLocalApi().persistence.setClientSettings(settings),
  subscribe: (listener) => subscribeBrowserClientSettingsWrites(listener),
});

registerConfirmTerminalCloseReader(() => getClientSettings().confirmTerminalClose);

// Command-only updates (for example a single project preference) have no read-model key.
const SERVER_PATCH_KEYS = new Set<string>(Struct.keys(ServerSettingsPatch.fields));

function splitPatch(patch: UnifiedSettingsPatch): {
  serverPatch: ServerSettingsPatch;
  clientPatch: ClientSettingsPatch;
} {
  const serverPatch: Record<string, unknown> = {};
  const clientPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (SERVER_PATCH_KEYS.has(key)) {
      serverPatch[key] = value;
    } else {
      clientPatch[key] = value;
    }
  }
  return {
    serverPatch: serverPatch as ServerSettingsPatch,
    clientPatch: clientPatch as ClientSettingsPatch,
  };
}

export function useClientSettingsHydrated(): boolean {
  return useSyncExternalStore(
    subscribeClientSettingsHydration,
    getClientSettingsHydratedSnapshot,
    () => false,
  );
}

export function useClientSettingsHydrationStatus(): ClientSettingsHydrationStatus {
  return useSyncExternalStore(
    subscribeClientSettingsHydration,
    getClientSettingsHydrationStatusSnapshot,
    () => "pending",
  );
}

const getDefaultClientSettings = () => DEFAULT_CLIENT_SETTINGS;
const selectWholeClientSettings = (settings: ClientSettings) => settings;

/** Structurally equal selections retain their reference and skip rendering. */
export function useClientSettings<T = ClientSettings>(
  selector?: (settings: ClientSettings) => T,
): T {
  return useSyncExternalStoreWithSelector(
    subscribeClientSettings,
    getClientSettings,
    getDefaultClientSettings,
    selector ?? (selectWholeClientSettings as (settings: ClientSettings) => T),
    Equal.equals,
  );
}

export function mergeEnvironmentSettings(
  serverSettings: ServerSettings,
  clientSettings: ClientSettings,
): UnifiedSettings {
  // Older untyped adapters can return retired client keys; server values must win.
  return {
    ...clientSettings,
    ...serverSettings,
    ...resolveModelPreferences(serverSettings),
  };
}

export function useMergedSettings<T = UnifiedSettings>(
  serverSettings: ServerSettings,
  selector?: (settings: UnifiedSettings) => T,
): T {
  return useClientSettings((clientSettings) => {
    const merged = mergeEnvironmentSettings(serverSettings, clientSettings);
    return selector ? selector(merged) : (merged as T);
  });
}

export function useUpdateEnvironmentModelPreferences(environmentId: EnvironmentId | null) {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noEnvironmentSettingsAtom,
  );
  const save = useAtomCommand(serverEnvironment.updateSettings, "model preferences update");
  return async (patch: ServerSettingsPatch) => {
    if (!environmentId || !settings) return;
    return save({ environmentId, input: { patch } });
  };
}

/** Send the desired state so two clients adding a favorite do not cancel each other. */
export function useToggleEnvironmentModelFavorite(environmentId: EnvironmentId | null) {
  const registry = use(RegistryContext);
  const pendingFavorites = useRef(
    new Map<string, { favorite: boolean; settings: ServerSettings; pending: boolean }>(),
  );
  const save = useUpdateEnvironmentModelPreferences(environmentId);
  return async (provider: ProviderInstanceId, model: string) => {
    if (!environmentId) return;
    const settingsAtom = serverEnvironment.settingsValueAtom(environmentId);
    const settings = registry.get(settingsAtom);
    if (!settings) return;
    const currentSettings = settings;
    const favorites = resolveModelPreferences(currentSettings).favorites;
    const key = JSON.stringify([environmentId, provider, model]);
    const previous = pendingFavorites.current.get(key);
    // Keep the acknowledged choice until the config stream catches up with the RPC reply.
    const previousFavorite =
      previous && (previous.pending || previous.settings.favorites === currentSettings.favorites)
        ? previous.favorite
        : favorites.some((favorite) => favorite.provider === provider && favorite.model === model);
    const pending = {
      favorite: !previousFavorite,
      settings: currentSettings,
      pending: true,
    };
    pendingFavorites.current.set(key, pending);
    const result = await save({
      setModelFavorites: [{ provider, model, favorite: pending.favorite }],
    });
    if (
      result &&
      AsyncResult.isSuccess(result) &&
      registry.get(settingsAtom)?.favorites === currentSettings.favorites
    ) {
      pending.pending = false;
    }
    if (pending.pending && pendingFavorites.current.get(key) === pending) {
      if (
        previous &&
        !previous.pending &&
        registry.get(settingsAtom)?.favorites === previous.settings.favorites
      ) {
        pendingFavorites.current.set(key, previous);
      } else {
        pendingFavorites.current.delete(key);
      }
    }
  };
}

const noEnvironmentSettingsAtom = Atom.make<ServerSettings | null>(null);

export function useEnvironmentModelPreferences(environmentId: EnvironmentId | null) {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noEnvironmentSettingsAtom,
  );
  return resolveModelPreferences(settings ?? DEFAULT_SERVER_SETTINGS);
}

export function useEnvironmentSettings<T = UnifiedSettings>(
  environmentId: EnvironmentId,
  selector?: (settings: UnifiedSettings) => T,
): T {
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  return useMergedSettings(serverSettings ?? DEFAULT_SERVER_SETTINGS, selector);
}

export function usePersistEnvironmentProviderInstanceMutation(environmentId: EnvironmentId) {
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  return (providerInstanceMutation: ProviderInstanceMutation, patch: ServerSettingsPatch = {}) =>
    mutateProviderInstance({
      environmentId,
      input: { patch, providerInstanceMutation },
    });
}

export function usePrimarySettings<T = UnifiedSettings>(
  selector?: (settings: UnifiedSettings) => T,
): T {
  const settings = useAtomValue(primaryServerSettingsAtom);
  return useMergedSettings(settings, selector);
}

export const PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE = msg(
  "This setting is saved on a server, and the hosted app is not anchored to one. Change it from the desktop app or from the server's own address.",
);

/** Hosted clients have no primary: usePrimarySettings reads defaults and cannot write. */
export function usePrimarySettingsAvailable(): boolean {
  const primaryEnvironment = usePrimaryEnvironment();
  return primaryEnvironment !== null || !isHostedStaticApp();
}

function useSharedSettingsSyncTargetIds(includePending = false): ReadonlyArray<EnvironmentId> {
  const { environments } = useEnvironments();
  const targetIds = environments
    .filter(supportsSharedSettingsSync)
    .map(({ environmentId }) => environmentId);
  const results = useAtomValue(environmentSessionStatesAtom(environmentIdsKey(targetIds)));
  return targetIds.flatMap((environmentId, index) => {
    const result = results[index]!;
    // Let the server authorize shared edits with cold grants; suggestions still need confirmed grants.
    if (includePending && result._tag === "Initial") {
      return [environmentId];
    }
    const session = result._tag === "Failure" ? null : AsyncResult.getOrElse(result, () => null);
    return session !== null && sessionGrantsScope(session, AuthSettingsWriteScope)
      ? [environmentId]
      : [];
  });
}

function deniedSettingsDescription(environmentLabel: string | null | undefined): string {
  return environmentLabel == null
    ? m(msg("This connection lacks permission to change settings on the selected environment."))
    : m(
        msg("This connection lacks permission to change settings on {environments}.", {
          environments: environmentLabel,
        }),
      );
}

function useUpdateSettingsTarget(environmentId: EnvironmentId | null) {
  useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const persist = useAtomCommand(serverEnvironment.updateSettings, {
    label: "server settings update",
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const persistServerSettings = async (
    request: Parameters<typeof persist>[0],
    onFailed?: () => void,
  ) => {
    const result = await persist(request);
    if (result._tag === "Failure") onFailed?.();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const label =
        environments.find((environment) => environment.environmentId === request.environmentId)
          ?.label ?? request.environmentId;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Setting not saved")),
        description: m(
          msg("Could not save on {label}: {error}", {
            label,
            error:
              (error instanceof Error ? thrownErrorMessage(error, m) : null) ??
              m(msg("The save failed. Try reconnecting and saving again.")),
          }),
        ),
      });
    }
    return result;
  };
  const sharedSettingsSyncTargetIds = useSharedSettingsSyncTargetIds(true);
  const updateSettings = (
    patch: UnifiedSettingsPatch,
    options?: { readonly onFailed?: () => void; readonly onSaved?: () => void },
  ) => {
    const { serverPatch, clientPatch } = splitPatch(patch);

    const canWriteServerPatch =
      environmentId === null ||
      requiredScopesForServerSettingsPatch(serverPatch).every((scope) =>
        readEnvironmentScope(environmentId, scope),
      );
    if (Object.keys(serverPatch).length > 0 && !canWriteServerPatch) {
      options?.onFailed?.();
      toastManager.add({
        type: "warning",
        title: m(msg("Setting not saved")),
        description: deniedSettingsDescription(
          environments.find((target) => target.environmentId === environmentId)?.label,
        ),
      });
    }
    if (Object.keys(serverPatch).length > 0 && canWriteServerPatch) {
      const { sharedPatch, localPatch } = splitSharedServerPatch(serverPatch);
      // Dropping the write silently leaves the control looking saved.
      const warnUnsaved = (description = m(PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE)) => {
        options?.onFailed?.();
        return toastManager.add({
          type: "warning",
          title: m(msg("Setting not saved")),
          description,
        });
      };
      if (Object.keys(localPatch).length > 0) {
        if (environmentId) {
          void persistServerSettings(
            { environmentId, input: { patch: localPatch } },
            options?.onFailed,
          ).then((result) => {
            if (result._tag === "Success") options?.onSaved?.();
          });
        } else {
          warnUnsaved();
        }
      }
      if (Object.keys(sharedPatch).length > 0) {
        const sourceSettings = environments.find((target) => target.environmentId === environmentId)
          ?.serverConfig?.settings;
        const targets = new Set(sharedSettingsSyncTargetIds);
        if (environmentId) {
          targets.add(environmentId);
        }
        const writes: Array<Parameters<typeof persist>[0]> = [];
        const deniedLabels: string[] = [];
        for (const targetId of targets) {
          const target = environments.find((candidate) => candidate.environmentId === targetId);
          const targetPatch = filterSharedServerPatch(
            sharedPatch,
            target?.serverConfig?.settings,
            sourceSettings,
            targetId === environmentId,
          );
          if (Object.keys(targetPatch).length === 0) continue;
          const session = appAtomRegistry.get(environmentSession.sessionStateAtom(targetId));
          if (
            session._tag !== "Initial" &&
            !requiredScopesForServerSettingsPatch(sharedPatch).every((scope) =>
              readEnvironmentScope(targetId, scope),
            )
          ) {
            deniedLabels.push(target?.label ?? targetId);
            continue;
          }
          writes.push({
            environmentId: targetId,
            input: { patch: targetPatch },
          });
        }
        if (writes.length === 0) {
          warnUnsaved(
            deniedLabels.length > 0
              ? m(
                  msg("This connection lacks permission to change settings on {environments}.", {
                    environments: deniedLabels.join(", "),
                  }),
                )
              : targets.size > 0
                ? m(msg("Update older servers to save this setting."))
                : undefined,
          );
        } else {
          void Promise.all(
            writes.map(async (request) => ({
              label:
                environments.find((target) => target.environmentId === request.environmentId)
                  ?.label ?? request.environmentId,
              result: await persist(request),
            })),
          ).then((outcomes) => {
            if (
              deniedLabels.length > 0 ||
              outcomes.some(({ result }) => result._tag === "Failure")
            ) {
              options?.onFailed?.();
            }
            const failures = outcomes.flatMap(({ label, result }) => {
              if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return [];
              const error = squashAtomCommandFailure(result);
              return [
                m(
                  msg("Could not save on {label}: {error}", {
                    label,
                    error:
                      (error instanceof Error ? thrownErrorMessage(error, m) : null) ??
                      m(msg("The save failed. Try reconnecting and saving again.")),
                  }),
                ),
              ];
            });
            if (
              deniedLabels.length === 0 &&
              outcomes.every(({ result }) => result._tag === "Success")
            ) {
              options?.onSaved?.();
            }
            if (failures.length === 0) return;
            const saved = outcomes
              .filter(({ result }) => result._tag === "Success")
              .map(({ label }) => label);
            toastManager.add({
              type: "error",
              title:
                saved.length > 0
                  ? m(msg("Setting saved on some environments"))
                  : m(msg("Setting not saved")),
              description: [
                ...failures,
                ...(saved.length > 0
                  ? [m(msg("Saved on {environments}.", { environments: saved.join(", ") }))]
                  : []),
              ].join("\n"),
            });
          });
        }
      }
    }
    if (Object.keys(clientPatch).length > 0) {
      void persistClientSettingsPatch(clientPatch);
    }
  };

  return updateSettings;
}

export function useUpdateEnvironmentSettings(environmentId: EnvironmentId | null) {
  return useUpdateSettingsTarget(environmentId);
}

export function useUpdatePrimarySettings() {
  return useUpdateSettingsTarget(usePrimaryEnvironment()?.environmentId ?? null);
}

export function updateClientSettings(patch: ClientSettingsPatch): Promise<void> {
  return persistClientSettingsPatch(patch);
}

export {
  subscribeClientSettings,
  getClientSettingsHydratedSnapshot,
  subscribeClientSettingsHydration,
  persistClientSettingsPatch,
  persistClientSettingsUpdate,
  getClientSettings,
  ensureClientSettingsHydrated,
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
};
