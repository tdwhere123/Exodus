import { useAtomValue } from "@effect/atom-react";
import { AuthDiagnosticsReadScope } from "@exodus/contracts/access";
import type { UsageSummary, UsageSummaryInput } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  refreshUsage,
  resolveUsageAccess,
  usageSummaryInput,
} from "@exodus/client-runtime/execution";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { environmentSession, readEnvironmentScope } from "~/environments/access";
import { environmentPresentations } from "~/environments/environments";
import { exodusStreams } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import { m } from "~/i18n/messages";
import { useAtomCommand } from "~/rpc/atomHooks";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  EMPTY_USAGE_ATTRIBUTION,
  loadingUsageAttribution,
  usageAttributionFromCommand,
} from "../usageProjection";

interface EnvironmentUsageStatus {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPending: boolean;
  readonly canReadDiagnostics: boolean;
  readonly isConnected: boolean;
  readonly error: string | null;
  readonly summary: UsageSummary | null;
}

const usageByWindowAtom = Atom.family((windowKey: string) =>
  Atom.make((get): readonly EnvironmentUsageStatus[] => {
    const input = JSON.parse(windowKey) as UsageSummaryInput;
    const statuses: EnvironmentUsageStatus[] = [];
    for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
      const isConnected = presentation.connection.phase === "connected";
      const sessionResult = get(environmentSession.sessionStateAtom(environmentId));
      const access = resolveUsageAccess({
        connectionPhase: presentation.connection.phase,
        session: AsyncResult.getOrElse(sessionResult, () => null),
        hasSessionError: sessionResult._tag === "Failure",
      });
      if (!access.canReadDiagnostics) {
        statuses.push({
          environmentId,
          label: presentation.entry.target.label,
          isConnected,
          ...access,
          summary: null,
        });
        continue;
      }
      const result = get(
        serverEnvironment.usageSummary({
          environmentId,
          input: usageSummaryInput(
            input,
            get(serverEnvironment.usageModelFilterAtom(environmentId)),
          ),
        }),
      );
      statuses.push({
        environmentId,
        label: presentation.entry.target.label,
        isPending: result.waiting,
        canReadDiagnostics: true,
        isConnected,
        error:
          result._tag === "Failure" ? m(msg("This environment could not report usage.")) : null,
        summary: AsyncResult.getOrElse(result, () => null),
      });
    }
    return statuses;
  }).pipe(Atom.withLabel(`web-usage:window:${windowKey}`)),
);

export function useUsage(
  input: UsageSummaryInput,
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null = null,
) {
  const windowKey = JSON.stringify({
    sinceDay: input.sinceDay,
    untilDay: input.untilDay,
    timeZone: input.timeZone,
    resolution: input.resolution,
    sinceTime: input.sinceTime,
    untilTime: input.untilTime,
  });
  const environments = useAtomValue(usageByWindowAtom(windowKey));
  const selectedEnvironments =
    selectedEnvironmentIds === null
      ? environments
      : environments.filter((e) => selectedEnvironmentIds.has(e.environmentId));
  const answered = selectedEnvironments.filter((e) => e.summary !== null).length;
  const stillReporting = selectedEnvironments.filter(
    (e) => e.summary === null && e.error === null,
  ).length;

  return {
    selectedEnvironments,
    isPending: answered === 0 && stillReporting > 0,
    isPartial: answered > 0 && stillReporting > 0,
    refresh: (nextInput?: UsageSummaryInput) =>
      refreshUsage({
        registry: appAtomRegistry,
        server: serverEnvironment,
        presentations: environmentPresentations,
        environmentIds: selectedEnvironments
          .filter(
            (e) =>
              e.canReadDiagnostics &&
              readEnvironmentScope(e.environmentId, AuthDiagnosticsReadScope),
          )
          .map(({ environmentId }) => environmentId),
        input: nextInput ?? (JSON.parse(windowKey) as UsageSummaryInput),
      }),
  };
}

/** Reads only the active Host's attribution for the currently displayed calendar window. */
export function useSettingsUsageAttribution(
  environmentId: EnvironmentId | null,
  usageWindow: Pick<UsageSummaryInput, "sinceDay" | "untilDay" | "timeZone">,
) {
  const [refreshTick, setRefreshTick] = useState(0);
  const attributionKey = JSON.stringify([
    environmentId,
    usageWindow.sinceDay,
    usageWindow.untilDay,
    usageWindow.timeZone,
    refreshTick,
  ]);
  const [state, setState] = useState<{
    readonly key: string;
    readonly value: typeof EMPTY_USAGE_ATTRIBUTION;
  } | null>(null);
  const readUsageAttribution = useAtomCommand(exodusStreams.usageQuery, { reportFailure: false });

  const loadUsageAttribution = useEffectEvent(
    (envId: EnvironmentId, key: string, signal: AbortSignal) => {
      const { sinceDay, untilDay, timeZone } = usageWindow;
      void readUsageAttribution(
        { environmentId: envId, input: { window: { sinceDay, untilDay, timeZone } } },
        { signal },
      ).then((result) => {
        if (signal.aborted) return;
        // An older Host may ignore the new filter; do not label an unscoped reply as dated.
        const win = result._tag === "Success" ? result.value.window : undefined;
        const scoped =
          win?.sinceDay === sinceDay && win.untilDay === untilDay && win.timeZone === timeZone;
        setState({
          key,
          value: usageAttributionFromCommand(envId, scoped ? result : { _tag: "Failure" }),
        });
      });
    },
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Requery the external ledger on amount-window, environment, or refresh changes.
  useEffect(() => {
    if (!environmentId) return;
    const controller = new AbortController();
    loadUsageAttribution(environmentId, attributionKey, controller.signal);
    return () => controller.abort();
  }, [environmentId, attributionKey]);

  const activeAttribution =
    state?.key === attributionKey
      ? state.value
      : environmentId
        ? loadingUsageAttribution(environmentId)
        : EMPTY_USAGE_ATTRIBUTION;

  return { activeAttribution, refreshAttribution: () => setRefreshTick((v) => v + 1) };
}
