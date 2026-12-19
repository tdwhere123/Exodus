import { selectPhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import { mapUsagePreferences } from "../../fields/usagePreferences";
import { useSettingsUsageAttribution, useProviderQuotas, useUsage } from "./useSettingsUsage";
import { type ExodusPhysicalResourceState } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { useHostBudgetControls } from "../../hostBudgetControls";
import {
  botNamesFromProjection,
  mapDiagnosticsFromResources,
  mapUsageFromSummary,
  resolveEnvironmentUsageSelection,
} from "../settingsProjection";
import type { SettingsHost } from "./useSettingsHost";

export function useHostSample({ activeEnv, envId, canReadOrch, translate }: SettingsHost) {
  // This RPC returns the last retained sample. Do not mount live admission or telemetry
  // streams on every settings page: their subscriptions can wake the Host sampler.
  const hostRead = useEnvironmentQuery(
    activeEnv && envId && canReadOrch
      ? serverEnvironment.hostResources({ environmentId: envId, input: {} })
      : null,
    translate,
  );
  const hostSnapshot = hostRead.isSuccess ? hostRead.data : null;
  return hostSnapshot;
}

export function useStorageDiagnostics(
  { envId, serverCfg, serverProviders, translate }: SettingsHost,
  physicalResource?: ExodusPhysicalResourceState | null,
  usageResolution?: Parameters<typeof mapDiagnosticsFromResources>[0]["usage"],
) {
  const dbStorageQuery = useEnvironmentQuery(
    envId ? serverEnvironment.databaseStorage({ environmentId: envId, input: {} }) : null,
  );

  const diagnostics = mapDiagnosticsFromResources({
    physicalResource,
    serverConfig: serverCfg,
    serverProviders,
    databaseStorage: dbStorageQuery.data,
    usage: usageResolution,
    translate,
  });
  return diagnostics;
}

export function useSettingsActivity(
  host: SettingsHost,
  section: "profile" | "usage" | "diagnostics",
) {
  const {
    envId,
    usageWindow,
    usageWindowDays,
    serverProviders,
    domainProjection,
    loadedServerSettings,
    dispatchCommand,
    statusCallbacks,
    canWriteSettings,
    prefs,
  } = host;
  const resources = section !== "profile";
  const hostSnapshot = useHostSample({ ...host, envId: resources ? envId : null });
  const usageState = useUsage(usageWindow, envId);
  const quotas = useProviderQuotas(
    section === "usage" &&
      usageState.selectedEnvironments.some(
        (env) => env.environmentId === envId && env.isConnected && env.canReadDiagnostics,
      )
      ? envId
      : null,
    serverProviders,
  );
  const { activeAttribution, refreshAttribution } = useSettingsUsageAttribution(envId, usageWindow);
  const refreshUsageRates = useAtomCommand(serverEnvironment.refreshUsageRates, {
    reportFailure: false,
  });
  const { usageSummary, usageResolution } = resolveEnvironmentUsageSelection({
    environmentId: envId,
    selectedEnvironments: usageState.selectedEnvironments,
    isPending: usageState.isPending,
    isPartial: usageState.isPartial,
  });

  const hostBudgets = useHostBudgetControls({
    environmentId: resources ? envId : null,
    settings: loadedServerSettings,
    bots: domainProjection.state.bots,
    host: hostSnapshot,
    dispatchCommand,
    ...statusCallbacks,
  });

  const physicalResource: ExodusPhysicalResourceState | null = hostSnapshot
    ? {
        admission: { status: "idle", state: null, error: null },
        telemetry: { status: "idle", state: null, error: null },
        hostResources: { status: "ready", state: hostSnapshot, error: null },
        waitSummary: selectPhysicalResourceWaitSummary(hostSnapshot, null),
      }
    : null;
  const botNames = botNamesFromProjection(domainProjection.state.bots);
  const usage = {
    ...mapUsageFromSummary({
      windowDays: usageWindowDays,
      usageSummary,
      usageResolution,
      isLoading: usageState.isPending,
      attribution: activeAttribution,
      botNames,
      bots: domainProjection.state.bots,
      providers: serverProviders,
      quotaProbe: quotas.probe,
    }),
    preferences: mapUsagePreferences(
      loadedServerSettings,
      canWriteSettings ? prefs.updateUsagePreferences : undefined,
    ),
    budgets: hostBudgets.budgets,
  };

  return {
    usage,
    usageState,
    quotas,
    activeAttribution,
    refreshAttribution,
    refreshUsageRates,
    botNames,
    hostBudgets,
    physicalResource,
    usageResolution,
    usageSummary,
  };
}
