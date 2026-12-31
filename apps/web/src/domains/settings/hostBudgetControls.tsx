import { makePutAutomationGrantEnvelope } from "@exodus/client-runtime/automation";
import { AuthSettingsWriteScope, type AuthAccessStreamEvent } from "@exodus/contracts/access";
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
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { msg, useGT } from "gt-react";

import {
  readDiskCapacity,
  readGpuCapacity,
  watermarkMiBDraft,
  type CapacityReading,
} from "~/domains/environment/resources/hostCapacity";
import { useEnvironmentScope } from "~/environments/access";
import { newExodusRequestId, useExodusObservationProjection } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import { m } from "~/i18n/messages";
import { useAtomCommand } from "~/rpc/atomHooks";
import { FormRow } from "~/ui/form/FormRow";
import { budgetStopReminders } from "./connected/usageProjection";
import { periodSetDraft } from "./settingsTypes";
import type {
  AutomationCeilingDraft,
  AutomationCeilingSave,
  PairedDeviceItem,
  UsageBotBudgetDraft,
  UsageBudgetEditor,
  UsagePeriodDraft,
  UsagePeriodSetDraft,
} from "./settingsTypes";

const ceilingChanged = () =>
  m(msg("This Automation ceiling changed on the host, so the edit was not saved."));

export function BudgetInput({
  ariaLabel,
  invalid,
  inputMode,
  disabled,
  placeholder,
  value,
  onValueChange,
}: {
  readonly ariaLabel: string;
  readonly invalid: boolean;
  readonly inputMode: "decimal" | "numeric";
  readonly disabled: boolean;
  readonly placeholder: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
}) {
  return (
    <input
      aria-label={ariaLabel}
      data-slot="budget-field"
      data-invalid={invalid ? "" : undefined}
      inputMode={inputMode}
      disabled={disabled}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onValueChange(e.currentTarget.value)}
    />
  );
}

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
  return (
    <>
      {(
        [
          ["day", gt("Day")],
          ["week", gt("Week")],
          ["month", gt("Month")],
        ] as const
      ).map(([period, label]) => {
        const draft = value[period];
        const update = (patch: Partial<UsagePeriodDraft>) =>
          onChange({ ...value, [period]: { ...draft, ...patch } });
        return (
          <FormRow
            key={period}
            label={label}
            control={
              <span
                className="inline-flex flex-wrap items-center justify-end gap-2"
                data-slot="budget-fields"
                data-budget-scope={prefix}
              >
                <BudgetInput
                  ariaLabel={gt("{period} cost ceiling", { period: label })}
                  invalid={invalid.includes(`${prefix}.${period}.cost`)}
                  inputMode="decimal"
                  disabled={disabled}
                  placeholder={gt("No cost ceiling")}
                  value={draft.maxCostUnits}
                  onValueChange={(maxCostUnits) => update({ maxCostUnits })}
                />
                <BudgetInput
                  ariaLabel={gt("{period} token ceiling", { period: label })}
                  invalid={invalid.includes(`${prefix}.${period}.tokens`)}
                  inputMode="numeric"
                  disabled={disabled}
                  placeholder={gt("No token ceiling")}
                  value={draft.maxTokens}
                  onValueChange={(maxTokens) => update({ maxTokens })}
                />
                <select
                  aria-label={gt("{period} enforcement", { period: label })}
                  data-slot="budget-field"
                  disabled={disabled}
                  value={draft.enforcement}
                  onChange={(e) =>
                    update({ enforcement: e.currentTarget.value === "hard" ? "hard" : "soft" })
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
): ReadonlyArray<PairedDeviceItem> | null {
  if (!event || event.type !== "snapshot") return null;
  return event.payload.clientSessions.map(
    ({
      client: d,
      sessionId,
      subject,
      method,
      connected,
      lastConnectedAt,
      current,
      permissions,
      expiresAt,
    }) => {
      const platform = [d.deviceType, d.os, d.browser].filter(Boolean).join(" · ");
      const lastSeen = connected
        ? gt("Active")
        : lastConnectedAt
          ? new Date(DateTime.toEpochMillis(lastConnectedAt)).toLocaleString()
          : undefined;
      return {
        id: sessionId,
        connected,
        permissions,
        expiresAt: new Date(DateTime.toEpochMillis(expiresAt)).toLocaleString(),
        name: d.label ?? d.browser ?? subject,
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
  return !event || event.type !== "snapshot"
    ? []
    : (event.payload.connectDevices ?? []).map((d) => ({
        id: d.proofKeyThumbprint,
        label: d.verificationCode,
      }));
}

interface HostBudgetControls {
  readonly budgets: UsageBudgetEditor;
  readonly admission: {
    readonly savedKey: string;
    readonly settingsRead: boolean;
    readonly disk: CapacityReading;
    readonly gpu: CapacityReading;
    readonly safetyWatermarkMiB: string;
    readonly heavyMemoryEstimateMiB: string;
    readonly linuxOperationLimitMiB: string;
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

  const botRows: UsageBotBudgetDraft[] = [
    ...new Set([...Object.keys(input.bots), ...Object.keys(budgets.byBot)]),
  ].map((botId) => ({
    botId,
    label: input.bots[botId]?.name.trim() || botId,
    periods: periodSetDraft(budgets.byBot[botId as keyof typeof budgets.byBot] ?? null),
  }));

  const automations: AutomationCeilingDraft[] =
    observation.status === "ready"
      ? Object.values(observation.state.automationGrants).flatMap((grant) => {
          if (grant.revokedAt !== null) return [];
          const cap =
            grant.ceiling.maxCostUnitsPerWindow === null
              ? ""
              : String(grant.ceiling.maxCostUnitsPerWindow);
          return [
            {
              grantId: grant.grantId,
              label: input.bots[grant.botId]?.name?.trim() || grant.botId,
              windowMs: grant.ceiling.quotaWindowMs,
              maxCostUnits: cap,
              baseline: cap,
              revision: grant.revision,
            },
          ];
        })
      : [];

  const reminders = budgetStopReminders(
    Object.values(observation.state.deliveries).map((d) => ({
      id: d.deliveryId,
      status: d.status,
      reason: d.reason,
      updatedAt: d.updatedAt,
      grantId: d.grantId,
    })),
  );

  const catalogKey = Object.values(input.bots)
    .map((b) => `${b.botId}\n${b.name}`)
    .sort()
    .join("\n");
  const grantsKey = automations
    .map((g) => `${g.grantId}\n${g.label}\n${g.windowMs}\n${g.maxCostUnits}\n${g.revision}`)
    .sort()
    .join("\n");

  const savePatch = (
    patch:
      | { readonly usagePeriodBudgets: UsagePeriodBudgetSettings }
      | { readonly resourceAdmission: ResourceAdmissionSettings },
    failure: string,
  ) => {
    if (!input.environmentId || !canSave || input.settings === null) return;
    if ("usagePeriodBudgets" in patch && periodBudgetsMatch(budgets, patch.usagePeriodBudgets))
      return;
    if (
      "resourceAdmission" in patch &&
      JSON.stringify(admission) === JSON.stringify(patch.resourceAdmission)
    )
      return;
    input.setSaving();
    void updateSettings({ environmentId: input.environmentId, input: { patch } }).then((res) => {
      if (res._tag === "Success") input.markSaved();
      else input.markError(failure);
    });
  };

  return {
    budgets: {
      savedKey: JSON.stringify({
        environmentId: input.environmentId,
        settingsRead,
        budgets: settingsRead ? budgets : null,
      }),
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
          .then((res): AutomationCeilingSave => {
            if (res._tag === "Success") {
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
      heavyMemoryEstimateMiB: watermarkMiBDraft(admission.heavyMemoryEstimateBytes),
      linuxOperationLimitMiB: watermarkMiBDraft(admission.linuxOperationLimitBytes),
      maxConcurrentHeavy: String(admission.maxConcurrentHeavy),
      maxQueue: String(admission.maxQueue),
      savedWatermarkBytes: admission.safetyWatermarkBytes,
      canSave,
      onSave: (value) =>
        savePatch({ resourceAdmission: value }, m(msg("Could not save admission settings."))),
    },
  };
}

function periodBudgetsMatch(a: UsagePeriodBudgetSettings, b: UsagePeriodBudgetSettings): boolean {
  const keyWindow = (w: UsageWindowBudget | null) =>
    w === null ? null : [w.maxCostUnits, w.maxTokens, w.enforcement];
  const keySet = (s: UsagePeriodSet | null) => {
    if (!s) return null;
    const w = [keyWindow(s.day), keyWindow(s.week), keyWindow(s.month)];
    return w.every((x) => x === null) ? null : w;
  };
  const keyAll = (v: UsagePeriodBudgetSettings) =>
    JSON.stringify({
      global: keySet(v.global),
      byBot: Object.entries(v.byBot)
        .flatMap(([id, s]) => {
          const k = keySet(s);
          return k === null ? [] : ([[id, k]] as const);
        })
        .sort(([l], [r]) => l.localeCompare(r)),
    });
  return keyAll(a) === keyAll(b);
}
