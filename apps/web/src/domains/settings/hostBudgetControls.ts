import { AuthSettingsWriteScope, type AuthAccessStreamEvent } from "@exodus/contracts/access";
import * as DateTime from "effect/DateTime";
import {
  EMPTY_USAGE_PERIOD_BUDGETS,
  type UsagePeriodBudgetSettings,
} from "@exodus/contracts/execution";
import {
  DEFAULT_RESOURCE_ADMISSION_SETTINGS,
  type ResourceAdmissionSettings,
  type ServerSettings,
} from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { makePutAutomationGrantEnvelope } from "@exodus/client-runtime/automation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { msg } from "gt-react";

import {
  readDiskCapacity,
  readGpuCapacity,
  watermarkMiBDraft,
  type CapacityReading,
} from "~/domains/environment/resources/hostCapacity";
import { m } from "~/i18n/messages";
import { newExodusRequestId, useExodusObservationProjection } from "~/state/exodus";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { budgetStopReminders, periodSetDraft } from "./connected/usageProjection";
import type {
  AutomationCeilingDraft,
  PairedDeviceItem,
  UsageBotBudgetDraft,
  UsageBudgetEditor,
} from "./settingsTypes";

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
  readonly settings: ServerSettings;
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
  const budgets = input.settings.usagePeriodBudgets ?? EMPTY_USAGE_PERIOD_BUDGETS;
  const admission = input.settings.resourceAdmission ?? DEFAULT_RESOURCE_ADMISSION_SETTINGS;
  const canSave = input.environmentId !== null && canWrite;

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

  const savedKey = JSON.stringify({
    budgets,
    grants: automations.map((grant) => [grant.grantId, grant.maxCostUnits, grant.windowMs]),
    observation: observation.status,
  });

  const savePatch = (
    patch:
      | { readonly usagePeriodBudgets: UsagePeriodBudgetSettings }
      | { readonly resourceAdmission: ResourceAdmissionSettings },
    failure: string,
  ) => {
    if (!input.environmentId || !canSave) return;
    input.setSaving();
    void updateSettings({ environmentId: input.environmentId, input: { patch } }).then((result) => {
      if (result._tag === "Success") input.markSaved();
      else input.markError(failure);
    });
  };

  return {
    budgets: {
      savedKey,
      global: periodSetDraft(budgets.global),
      bots: botRows,
      automations,
      reminders,
      canSave,
      onSavePeriods: (value) =>
        savePatch({ usagePeriodBudgets: value }, m(msg("Could not save the usage budget."))),
      onSaveAutomationCeiling: (grantId, maxCostUnits) => {
        const grant = observation.state.automationGrants[grantId];
        if (!input.environmentId || !canSave || !grant || grant.revokedAt !== null) return;
        input.setSaving();
        void input
          .dispatchCommand(
            input.environmentId,
            makePutAutomationGrantEnvelope({
              requestId: newExodusRequestId(),
              expectedVersion: grant.revision,
              grantId: grant.grantId,
              botId: grant.botId,
              projectId: grant.projectId,
              ceiling: { ...grant.ceiling, maxCostUnitsPerWindow: maxCostUnits },
            }),
          )
          .then((result) => {
            if (result._tag === "Success") input.markSaved();
            else input.markError(m(msg("Could not save the Automation cost ceiling.")));
          });
      },
    },
    admission: {
      savedKey: JSON.stringify(admission),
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
