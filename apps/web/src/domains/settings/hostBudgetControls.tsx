import { AuthSettingsWriteScope, type AuthAccessStreamEvent } from "@exodus/contracts/access";
import * as DateTime from "effect/DateTime";
import {
  EMPTY_USAGE_PERIOD_BUDGETS,
  type UsagePeriodBudgetSettings,
  type UsagePeriodSet,
  type UsageWindowBudget,
} from "@exodus/contracts/execution";
import {
  DEFAULT_RESOURCE_ADMISSION_SETTINGS,
  type ResourceAdmissionSettings,
  type ServerSettings,
} from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { makePutAutomationGrantEnvelope } from "@exodus/client-runtime/automation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { msg, useGT } from "gt-react";

import {
  readDiskCapacity,
  readGpuCapacity,
  watermarkMiBDraft,
  type CapacityReading,
} from "~/domains/environment/resources/hostCapacity";
import { FormRow } from "~/ui/form/FormRow";
import { m } from "~/i18n/messages";
import { newExodusRequestId, useExodusObservationProjection } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import { useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";
import { budgetStopReminders, periodSetDraft } from "./connected/usageProjection";
import type {
  AutomationCeilingDraft,
  PairedDeviceItem,
  UsageBotBudgetDraft,
  AutomationCeilingSave,
  UsageBudgetEditor,
  UsagePeriodDraft,
  UsagePeriodSetDraft,
} from "./settingsTypes";

const ceilingChanged = () =>
  m(msg("This Automation ceiling changed on the host, so the edit was not saved."));

export function PeriodDraftFields({
  prefix,
  value,
  invalid,
  disabled,
  onChange,
}: {
  readonly prefix: string;
  readonly value: UsagePeriodSetDraft;
  readonly invalid: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChange: (next: UsagePeriodSetDraft) => void;
}) {
  const gt = useGT();
  const periods = [
    ["day", gt("Day")],
    ["week", gt("Week")],
    ["month", gt("Month")],
  ] as const;
  return (
    <>
      {periods.map(([period, label]) => {
        const draft = value[period];
        const update = (patch: Partial<UsagePeriodDraft>) =>
          onChange({ ...value, [period]: { ...draft, ...patch } });
        return (
          <FormRow
            key={period}
            label={label}
            control={
              <span data-slot="budget-fields" data-budget-scope={prefix}>
                <input
                  aria-label={gt("{period} cost ceiling", { period: label })}
                  data-slot="budget-field"
                  data-invalid={invalid.includes(`${prefix}.${period}.cost`) ? "" : undefined}
                  inputMode="decimal"
                  disabled={disabled}
                  placeholder={gt("No cost ceiling")}
                  value={draft.maxCostUnits}
                  onChange={(event) => update({ maxCostUnits: event.currentTarget.value })}
                />
                <input
                  aria-label={gt("{period} token ceiling", { period: label })}
                  data-slot="budget-field"
                  data-invalid={invalid.includes(`${prefix}.${period}.tokens`) ? "" : undefined}
                  inputMode="numeric"
                  disabled={disabled}
                  placeholder={gt("No token ceiling")}
                  value={draft.maxTokens}
                  onChange={(event) => update({ maxTokens: event.currentTarget.value })}
                />
                <select
                  aria-label={gt("{period} enforcement", { period: label })}
                  data-slot="budget-field"
                  disabled={disabled}
                  value={draft.enforcement}
                  onChange={(event) =>
                    update({ enforcement: event.currentTarget.value === "hard" ? "hard" : "soft" })
                  }
                >
                  <option value="soft">{gt("Soft")}</option>
                  <option value="hard">{gt("Hard")}</option>
                </select>
              </span>
            }
          />
        );
      })}
    </>
  );
}

export function mapPairedDevicesFromAccess(
  event: AuthAccessStreamEvent | null | undefined,
  gt: (text: string) => string,
): ReadonlyArray<PairedDeviceItem> {
  if (!event || event.type !== "snapshot") return [];
  return event.payload.clientSessions.map(
    ({ client: device, sessionId, subject, method, connected, lastConnectedAt, current }) => {
      const platform = [device.deviceType, device.os, device.browser].filter(Boolean).join(" · ");
      const lastSeen = connected
        ? gt("Active")
        : lastConnectedAt
          ? new Date(DateTime.toEpochMillis(lastConnectedAt)).toLocaleString()
          : undefined;
      return {
        id: sessionId,
        name: device.label ?? device.browser ?? subject,
        platform: platform || method,
        ...(lastSeen ? { lastSeen } : {}),
        current,
      };
    },
  );
}

export function mapConnectDevicesFromAccess(
  event: AuthAccessStreamEvent | null | undefined,
): ReadonlyArray<{ readonly id: string; readonly label: string }> {
  if (!event || event.type !== "snapshot") return [];
  return (event.payload.connectDevices ?? []).map((device) => ({
    id: device.proofKeyThumbprint,
    label: device.verificationCode,
  }));
}

export interface HostBudgetControls {
  readonly budgets: UsageBudgetEditor;
  readonly admission: {
    readonly savedKey: string;
    readonly settingsRead: boolean;
    readonly disk: CapacityReading;
    readonly gpu: CapacityReading;
    readonly safetyWatermarkMiB: string;
    readonly maxConcurrentHeavy: string;
    readonly maxQueue: string;
    readonly savedWatermarkBytes: number;
    readonly canSave: boolean;
    readonly onSave: (value: ResourceAdmissionSettings) => void;
  };
}

export function useHostBudgetControls(input: {
  readonly environmentId: EnvironmentId | null;
  /** Null until this host's settings atom has a snapshot. Defaults are not a snapshot. */
  readonly settings: ServerSettings | null;
  readonly bots: Readonly<Record<string, { readonly botId: string; readonly name: string }>>;
  readonly host: {
    readonly diskAvailableBytes?: number | null;
    readonly diskProvenance?: string | null;
    readonly gpuAvailableBytes?: number | null;
    readonly gpuProvenance?: string | null;
  } | null;
  readonly dispatchCommand: (
    environmentId: EnvironmentId,
    envelope: CommandEnvelope,
  ) => Promise<{ readonly _tag: string }>;
  readonly markSaved: () => void;
  readonly markError: (message: string) => void;
  readonly setSaving: () => void;
}): HostBudgetControls {
  const observation = useExodusObservationProjection(input.environmentId);
  const canWrite = useEnvironmentScope(input.environmentId, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const settingsRead = input.settings !== null;
  const budgets = input.settings?.usagePeriodBudgets ?? EMPTY_USAGE_PERIOD_BUDGETS;
  const admission = input.settings?.resourceAdmission ?? DEFAULT_RESOURCE_ADMISSION_SETTINGS;
  const canSave = input.environmentId !== null && canWrite && settingsRead;

  const savedFor = (botId: string) =>
    Object.entries(budgets.byBot).find(([id]) => id === botId)?.[1] ?? null;
  const botRows: UsageBotBudgetDraft[] = Object.values(input.bots).map((bot) => ({
    botId: bot.botId,
    label: bot.name.trim() || bot.botId,
    periods: periodSetDraft(savedFor(bot.botId)),
  }));
  for (const botId of Object.keys(budgets.byBot)) {
    if (botRows.some((bot) => bot.botId === botId)) continue;
    botRows.push({ botId, label: botId, periods: periodSetDraft(savedFor(botId)) });
  }

  const automations: AutomationCeilingDraft[] =
    observation.status === "ready"
      ? Object.values(observation.state.automationGrants).flatMap((grant) =>
          grant.revokedAt !== null
            ? []
            : [
                {
                  grantId: grant.grantId,
                  label: input.bots[grant.botId]?.name?.trim() || grant.botId,
                  windowMs: grant.ceiling.quotaWindowMs,
                  maxCostUnits:
                    grant.ceiling.maxCostUnitsPerWindow === null
                      ? ""
                      : String(grant.ceiling.maxCostUnitsPerWindow),
                  baseline:
                    grant.ceiling.maxCostUnitsPerWindow === null
                      ? ""
                      : String(grant.ceiling.maxCostUnitsPerWindow),
                  revision: grant.revision,
                },
              ],
        )
      : [];

  const reminders = budgetStopReminders(
    Object.values(observation.state.deliveries).map((delivery) => ({
      id: delivery.deliveryId,
      status: delivery.status,
      reason: delivery.reason,
      updatedAt: delivery.updatedAt,
      grantId: delivery.grantId,
    })),
  );

  const catalogKey = Object.values(input.bots)
    .map((bot) => `${bot.botId}\n${bot.name}`)
    .sort()
    .join("\n");
  const grantsKey = automations
    .map(
      (grant) =>
        `${grant.grantId}\n${grant.label}\n${grant.windowMs}\n${grant.maxCostUnits}\n${grant.revision}`,
    )
    .sort()
    .join("\n");
  const savedKey = JSON.stringify({
    environmentId: input.environmentId,
    settingsRead,
    budgets: settingsRead ? budgets : null,
  });

  const savePatch = (
    patch:
      | { readonly usagePeriodBudgets: UsagePeriodBudgetSettings }
      | { readonly resourceAdmission: ResourceAdmissionSettings },
    failure: string,
  ) => {
    if (!input.environmentId || !canSave || input.settings === null) return;
    if ("usagePeriodBudgets" in patch && periodBudgetsMatch(budgets, patch.usagePeriodBudgets)) {
      return;
    }
    if (
      "resourceAdmission" in patch &&
      JSON.stringify(admission) === JSON.stringify(patch.resourceAdmission)
    ) {
      return;
    }
    input.setSaving();
    void updateSettings({ environmentId: input.environmentId, input: { patch } }).then((result) => {
      if (result._tag === "Success") input.markSaved();
      else input.markError(failure);
    });
  };

  return {
    budgets: {
      savedKey,
      catalogKey,
      grantsKey,
      settingsRead,
      global: periodSetDraft(settingsRead ? budgets.global : null),
      bots: settingsRead ? botRows : [],
      automations,
      reminders,
      canSave,
      onSavePeriods: (value) =>
        savePatch({ usagePeriodBudgets: value }, m(msg("Could not save the usage budget."))),
      onSaveAutomationCeiling: (grantId, maxCostUnits, revision) => {
        const grant = observation.state.automationGrants[grantId];
        if (!input.environmentId || !canSave || !grant || grant.revokedAt !== null) {
          input.markError(m(msg("Could not save the Automation cost ceiling.")));
          return Promise.resolve<AutomationCeilingSave>("failed");
        }
        if (grant.revision !== revision) {
          input.markError(ceilingChanged());
          return Promise.resolve<AutomationCeilingSave>("stale");
        }
        input.setSaving();
        return input
          .dispatchCommand(
            input.environmentId,
            makePutAutomationGrantEnvelope({
              requestId: newExodusRequestId(),
              expectedVersion: revision,
              grantId: grant.grantId,
              botId: grant.botId,
              projectId: grant.projectId,
              ceiling: { ...grant.ceiling, maxCostUnitsPerWindow: maxCostUnits },
            }),
          )
          .then((result): AutomationCeilingSave => {
            if (result._tag === "Success") {
              input.markSaved();
              return "saved";
            }
            input.markError(ceilingChanged());
            return "conflict";
          });
      },
    },
    admission: {
      savedKey: JSON.stringify({
        environmentId: input.environmentId,
        settingsRead,
        admission: settingsRead ? admission : null,
      }),
      settingsRead,
      disk: readDiskCapacity(input.host),
      gpu: readGpuCapacity(input.host),
      safetyWatermarkMiB: watermarkMiBDraft(admission.safetyWatermarkBytes),
      maxConcurrentHeavy: String(admission.maxConcurrentHeavy),
      maxQueue: String(admission.maxQueue),
      savedWatermarkBytes: admission.safetyWatermarkBytes,
      canSave,
      onSave: (value) =>
        savePatch({ resourceAdmission: value }, m(msg("Could not save admission settings."))),
    },
  };
}

function periodBudgetsMatch(
  saved: UsagePeriodBudgetSettings,
  next: UsagePeriodBudgetSettings,
): boolean {
  const windowKey = (window: UsageWindowBudget | null) =>
    window === null ? null : [window.maxCostUnits, window.maxTokens, window.enforcement];
  const setKey = (set: UsagePeriodSet | null) => {
    if (set === null) return null;
    const windows = [windowKey(set.day), windowKey(set.week), windowKey(set.month)] as const;
    return windows.every((window) => window === null) ? null : windows;
  };
  const ceilingKey = (value: UsagePeriodBudgetSettings) => {
    const bots: Array<readonly [string, NonNullable<ReturnType<typeof setKey>>]> = [];
    for (const [id, set] of Object.entries(value.byBot)) {
      const key = setKey(set);
      if (key !== null) bots.push([id, key]);
    }
    bots.sort(([left], [right]) => left.localeCompare(right));
    return JSON.stringify({ global: setKey(value.global), byBot: bots });
  };
  return ceilingKey(saved) === ceilingKey(next);
}
