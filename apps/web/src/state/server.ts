import {
  DEFAULT_SERVER_SETTINGS,
  type ServerConfig,
  type ServerProvider,
  type ServerSettings,
} from "@exodus/contracts/host";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import {
  AVAILABLE_CONNECTION_STATE,
  presentConnectionState,
  type EnvironmentPresentation,
} from "@exodus/client-runtime/host/connection";
import { createServerEnvironmentAtoms } from "@exodus/client-runtime/host";
import {
  createEnvironmentServerConfigsAtom,
  createProviderWorkspaceSnapshotRefreshAtomFamily,
} from "@exodus/client-runtime/execution";
import { mergeWithDefaultKeybindings } from "@exodus/shared/keybindings";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { environmentSession } from "./session";

// Subscribe to every environment's themes; primary can change without reconnecting or updating the subscription.
export const serverEnvironment = createServerEnvironmentAtoms(connectionAtomRuntime, {
  initialConfigValueAtom: environmentSession.initialConfigValueAtom,
  environmentThemes: true,
  usageLimitsCommand: true,
});

export const environmentServerConfigsAtom = createEnvironmentServerConfigsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

export const EMPTY_SERVER_PROVIDERS: ReadonlyArray<ServerProvider> = [];

export const primaryServerConfigAtom = Atom.make((get): ServerConfig | null => {
  const environmentId = get(primaryEnvironmentIdAtom);
  return environmentId === null ? null : get(serverEnvironment.configValueAtom(environmentId));
}).pipe(Atom.withLabel("web-primary-server-config"));

export const primaryServerSettingsAtom = Atom.make(
  (get): ServerSettings => get(primaryServerConfigAtom)?.settings ?? DEFAULT_SERVER_SETTINGS,
).pipe(Atom.withLabel("web-primary-server-settings"));

function isConnectedWithConfig<
  T extends Pick<EnvironmentPresentation, "connection" | "serverConfig">,
>(environment: T): environment is T & { readonly serverConfig: ServerConfig } {
  return environment.connection.phase === "connected" && environment.serverConfig !== null;
}

/** Without a primary, global shortcuts follow unscoped Settings. */
export function createShortcutKeybindingsAtom(input: {
  readonly primaryEnvironmentIdAtom: Atom.Atom<EnvironmentId | null>;
  readonly primaryConfigAtom: Atom.Atom<ServerConfig | null>;
  readonly environmentsAtom: Atom.Atom<
    ReadonlyMap<EnvironmentId, Pick<EnvironmentPresentation, "connection" | "serverConfig">>
  >;
}) {
  // Selected before merging, so unrelated config updates keep the merged array.
  const customAtom = Atom.make((get) => {
    if (get(input.primaryEnvironmentIdAtom) !== null) {
      // A primary stays authoritative while its config loads.
      return get(input.primaryConfigAtom)?.keybindings ?? null;
    }
    const environments = [...get(input.environmentsAtom).values()];
    return environments.find(isConnectedWithConfig)?.serverConfig?.keybindings ?? null;
  });
  return Atom.make((get): ServerConfig["keybindings"] =>
    mergeWithDefaultKeybindings(get(customAtom) ?? []),
  );
}

// Settings' presentations import this module; mirror their catalog order and
// connection presentation here to avoid a cycle.
const environmentConnectionsAtom = Atom.make((get) => {
  const environments = new Map<
    EnvironmentId,
    Pick<EnvironmentPresentation, "connection" | "serverConfig">
  >();
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    const state = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => AVAILABLE_CONNECTION_STATE,
    );
    environments.set(environmentId, {
      connection:
        entry.unsupportedReason === undefined
          ? presentConnectionState(state)
          : { phase: "unsupported", error: entry.unsupportedReason, traceId: null },
      serverConfig: get(serverEnvironment.configValueAtom(environmentId)),
    });
  }
  return environments;
});

export const primaryServerKeybindingsAtom = createShortcutKeybindingsAtom({
  primaryEnvironmentIdAtom,
  primaryConfigAtom: primaryServerConfigAtom,
  environmentsAtom: environmentConnectionsAtom,
}).pipe(Atom.withLabel("web-primary-server-keybindings"));

const providerSkillConfigs = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(serverEnvironment.configValueAtom(environmentId))?.providers ?? null),
);
const refreshSnapshot = createProviderWorkspaceSnapshotRefreshAtomFamily({
  providers: providerSkillConfigs,
  refreshProviders: serverEnvironment.refreshProviders,
});
const refreshProviderSkillCatalogs = Atom.family((key: string) => {
  const [environmentId, cwd, instances] = JSON.parse(key) as [
    EnvironmentId | null,
    string | null,
    readonly ProviderInstanceId[],
  ];
  return Atom.make((get) => {
    if (environmentId === null || cwd === null) return;
    for (const instanceId of instances) get(refreshSnapshot({ environmentId, instanceId, cwd }));
  }).pipe(Atom.setIdleTTL(0));
});

export function useProviderSkillCatalogs(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  instances: readonly ProviderInstanceId[],
): void {
  useAtomValue(
    refreshProviderSkillCatalogs(JSON.stringify([environmentId, cwd, [...new Set(instances)]])),
  );
}
