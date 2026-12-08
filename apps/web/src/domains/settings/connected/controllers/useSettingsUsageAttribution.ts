import type { UsageSummaryInput } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useEffect, useEffectEvent, useState } from "react";

import { exodusStreams } from "~/state/exodus";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  EMPTY_USAGE_ATTRIBUTION,
  loadingUsageAttribution,
  usageAttributionFromCommand,
} from "../usageProjection";

/** Reads only the active Host's attribution for the currently displayed calendar window. */
export function useSettingsUsageAttribution(
  environmentId: EnvironmentId | null,
  usageWindow: Pick<UsageSummaryInput, "sinceDay" | "untilDay" | "timeZone">,
) {
  const [attributionRefresh, setAttributionRefresh] = useState(0);
  const attributionKey = JSON.stringify([
    environmentId,
    usageWindow.sinceDay,
    usageWindow.untilDay,
    usageWindow.timeZone,
    attributionRefresh,
  ]);
  const [usageAttribution, setUsageAttribution] = useState<{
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
        const window = result._tag === "Success" ? result.value.window : undefined;
        const scoped =
          window?.sinceDay === sinceDay &&
          window.untilDay === untilDay &&
          window.timeZone === timeZone;
        setUsageAttribution({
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
    usageAttribution?.key === attributionKey
      ? usageAttribution.value
      : environmentId
        ? loadingUsageAttribution(environmentId)
        : EMPTY_USAGE_ATTRIBUTION;

  return {
    activeAttribution,
    refreshAttribution: () => setAttributionRefresh((value) => value + 1),
  };
}
