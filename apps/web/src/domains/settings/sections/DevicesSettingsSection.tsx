import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Plus } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import { DEFAULT_KEYBINDINGS } from "@exodus/shared/keybindings";

import { SettingsJumpTarget } from "../navigation/SettingsJumpTarget";
import type {
  BackgroundActivityProfilePreference,
  DevicesSettingsData,
  HostConnectionStatus,
  SettingsConnectDevice,
  SettingsKeybindingRow,
  SettingsKeybindingTarget,
  SpeechSettingsPatch,
} from "../settingsTypes";
import { VoiceSettingsSection } from "./VoiceSettingsSection";
import {
  localWindowsBackendPort,
  WindowsBackendSettingsConnection,
} from "./WindowsBackendSettings";
import "../settings.css";
import "./shortcutSettings.css";
import { SHORTCUT_GROUPS, shortcutGroup, shortcutLabel } from "./shortcutPresentation";

function renderHostStatus(status: HostConnectionStatus) {
  switch (status) {
    case "online":
      return (
        <span data-slot="settings-status-indicator" data-tone="healthy">
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          <T>Online</T>
        </span>
      );
    case "starting":
      return (
        <span data-slot="settings-status-indicator" data-tone="warning">
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          <T>Starting</T>
        </span>
      );
    case "offline":
      return (
        <span data-slot="settings-status-indicator" data-tone="error">
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          <T>Offline</T>
        </span>
      );
  }
}

export interface DevicesSettingsSectionProps {
  readonly devices: DevicesSettingsData;
  readonly deviceHostsSlot?: ReactNode;
  readonly onPairNewClient?: (() => void) | undefined;
  readonly onRevokeDevice?: ((deviceId: string) => void) | undefined;
  readonly onRevokeOtherClients?: (() => void) | undefined;
  readonly connectDevices?: ReadonlyArray<SettingsConnectDevice> | undefined;
  readonly onRevokeConnectDevice?: ((proofKeyThumbprint: string) => void) | undefined;
  readonly keybindings?: ReadonlyArray<SettingsKeybindingRow> | undefined;
  readonly onUpsertKeybinding?:
    | ((input: SettingsKeybindingTarget & { readonly replace?: SettingsKeybindingTarget }) => void)
    | undefined;
  readonly onRestoreKeybinding?: ((input: SettingsKeybindingTarget) => void) | undefined;
  readonly onToggleConnectDeviceApproval?: ((enabled: boolean) => void) | undefined;
  readonly onChangeBackgroundActivityProfile?:
    | ((profile: BackgroundActivityProfilePreference) => void)
    | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly environmentLabel?: string | undefined;
  readonly onToggleSpeech?: (enabled: boolean) => void;
  readonly onChangeSpeechSettings?: ((patch: SpeechSettingsPatch) => void) | undefined;
}

function PairedClients({
  devices,
  onPairNewClient,
  onRevokeDevice,
  onRevokeOtherClients,
  connectDevices,
  onRevokeConnectDevice,
}: Pick<
  DevicesSettingsSectionProps,
  | "devices"
  | "onPairNewClient"
  | "onRevokeDevice"
  | "onRevokeOtherClients"
  | "connectDevices"
  | "onRevokeConnectDevice"
>) {
  return (
    <FormSection
      title={<T>Paired clients</T>}
      action={
        onPairNewClient ? (
          <Button
            size="xs"
            variant="secondary"
            disabled={devices.canPairClient === false}
            onClick={onPairNewClient}
          >
            <Plus size={13} weight="regular" aria-hidden="true" />
            <T>Pair new client</T>
          </Button>
        ) : undefined
      }
    >
      <InsetGroup>
        {devices.pairedDevices.length === 0 ? (
          <FormRow
            label={<T>No paired clients</T>}
            description={<T>Connect another browser or mobile device to see it here.</T>}
          />
        ) : (
          devices.pairedDevices.map((device) => {
            const details = [device.platform, device.lastSeen].filter(Boolean).join(" · ");
            return (
              <FormRow
                key={device.id}
                label={device.name}
                description={details || undefined}
                control={
                  device.current ? (
                    <Badge size="sm" variant="secondary">
                      <T>This device</T>
                    </Badge>
                  ) : onRevokeDevice ? (
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      onClick={() => onRevokeDevice(device.id)}
                    >
                      <T>Remove</T>
                    </Button>
                  ) : undefined
                }
              />
            );
          })
        )}
        {onRevokeOtherClients ? (
          <FormRow
            label={<T>Other devices</T>}
            description={<T>Revoke every paired client except this one.</T>}
            control={
              <Button size="xs" variant="ghost-destructive" onClick={onRevokeOtherClients}>
                <T>Revoke other devices</T>
              </Button>
            }
          />
        ) : null}
        {connectDevices?.map((device) => (
          <FormRow
            key={device.id}
            label={device.label}
            description={<T>Connect device</T>}
            control={
              onRevokeConnectDevice ? (
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  onClick={() => onRevokeConnectDevice(device.id)}
                >
                  <T>Revoke</T>
                </Button>
              ) : undefined
            }
          />
        ))}
      </InsetGroup>
    </FormSection>
  );
}

function KeybindingEditor({
  rows,
  onUpsertKeybinding,
  onRestoreKeybinding,
}: {
  readonly rows: ReadonlyArray<SettingsKeybindingRow>;
  readonly onUpsertKeybinding?: DevicesSettingsSectionProps["onUpsertKeybinding"];
  readonly onRestoreKeybinding?: DevicesSettingsSectionProps["onRestoreKeybinding"];
}) {
  const resolve = useMessages();
  return (
    <FormSection
      title={
        <SettingsJumpTarget id="keyboard-shortcuts">
          <T>Keyboard shortcuts</T>
        </SettingsJumpTarget>
      }
    >
      <div data-slot="settings-shortcut-groups">
        {SHORTCUT_GROUPS.map((group) => {
          const groupRows = rows.filter((row) => shortcutGroup(row.command) === group.id);
          if (groupRows.length === 0) return null;
          return (
            <section
              key={group.id}
              aria-label={resolve(group.label)}
              data-slot="settings-shortcut-group"
            >
              <h3>{resolve(group.label)}</h3>
              <InsetGroup>
                {groupRows.map((row) => (
                  <KeybindingEditorRow
                    key={row.id}
                    row={row}
                    onUpsertKeybinding={onUpsertKeybinding}
                    onRestoreKeybinding={onRestoreKeybinding}
                  />
                ))}
              </InsetGroup>
            </section>
          );
        })}
      </div>
    </FormSection>
  );
}

function KeybindingEditorRow({
  row,
  onUpsertKeybinding,
  onRestoreKeybinding,
}: {
  readonly row: SettingsKeybindingRow;
  readonly onUpsertKeybinding?: DevicesSettingsSectionProps["onUpsertKeybinding"];
  readonly onRestoreKeybinding?: DevicesSettingsSectionProps["onRestoreKeybinding"];
}) {
  const gt = useGT();
  const resolve = useMessages();
  const label = shortcutLabel(row.command, resolve);
  const inputId = useId();
  // A committed override replaces the displayed row. Keep drafts tied to that row's lifetime,
  // so restoring its earlier default identity never resurrects a prior draft.
  const [draft, setDraft] = useState(row.key);
  return (
    <div data-slot="settings-shortcut-item">
      <FormRow
        label={label}
        htmlFor={inputId}
        description={row.when ? <T>Applies in a specific context</T> : undefined}
        control={
          <span className="flex items-center gap-2">
            <Input
              size="compact"
              id={inputId}
              aria-label={gt("Shortcut for {command}", { command: label })}
              value={draft}
              readOnly={onUpsertKeybinding === undefined}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
            {onUpsertKeybinding ? (
              <Button
                size="xs"
                variant="secondary"
                disabled={draft.trim().length === 0 || draft === row.key}
                onClick={() =>
                  onUpsertKeybinding({
                    key: draft.trim(),
                    command: row.command,
                    ...(row.when ? { when: row.when } : {}),
                    replace: {
                      key: row.key,
                      command: row.command,
                      ...(row.when ? { when: row.when } : {}),
                    },
                  })
                }
              >
                <T>Save</T>
              </Button>
            ) : null}
            {row.source === "custom" && onRestoreKeybinding ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  onRestoreKeybinding({
                    key: row.key,
                    command: row.command,
                    ...(row.when ? { when: row.when } : {}),
                  })
                }
              >
                <T>Restore default</T>
              </Button>
            ) : null}
          </span>
        }
      />
      <details data-slot="settings-shortcut-details">
        <summary>
          <T>Command details</T>
        </summary>
        <code>{row.command}</code>
        {row.when ? (
          <p>
            <T>Context condition</T>: <code>{row.when}</code>
          </p>
        ) : null}
      </details>
    </div>
  );
}

export function DevicesSettingsSection({
  deviceHostsSlot,
  devices,
  environmentId,
  environmentLabel,
  onPairNewClient,
  onRevokeDevice,
  onRevokeOtherClients,
  connectDevices,
  onRevokeConnectDevice,
  keybindings,
  onUpsertKeybinding,
  onRestoreKeybinding,
  onToggleConnectDeviceApproval,
  onChangeBackgroundActivityProfile,
  onToggleSpeech,
  onChangeSpeechSettings,
}: DevicesSettingsSectionProps) {
  const gt = useGT();
  const approvalSwitchId = useId();

  const showHostPolicies =
    devices.requireConnectDeviceApproval !== undefined ||
    devices.backgroundActivityProfile !== undefined ||
    onToggleConnectDeviceApproval !== undefined ||
    onChangeBackgroundActivityProfile !== undefined;

  const activityProfileItems: ReadonlyArray<
    SegmentedControlItem<BackgroundActivityProfilePreference>
  > = [
    { id: "balanced", label: <T>Balanced</T>, disabled: !onChangeBackgroundActivityProfile },
    { id: "performance", label: <T>Performance</T>, disabled: !onChangeBackgroundActivityProfile },
    {
      id: "battery-saver",
      label: <T>Battery saver</T>,
      disabled: !onChangeBackgroundActivityProfile,
    },
  ];

  return (
    <>
      <FormSection title={<T>Local host</T>}>
        <InsetGroup>
          <FormRow
            label={devices.hostName}
            description={
              <span data-slot="settings-mono-value">
                {devices.serverVersion
                  ? `${devices.hostAddress} · v${devices.serverVersion}`
                  : devices.hostAddress}
              </span>
            }
            control={renderHostStatus(devices.hostStatus)}
          />
          {showHostPolicies ? (
            <>
              <FormRow
                label={<T>Require approval for new devices</T>}
                description={
                  <T>New remote device keys wait for approval from an already trusted session.</T>
                }
                htmlFor={approvalSwitchId}
                control={
                  <Switch
                    id={approvalSwitchId}
                    disabled={!onToggleConnectDeviceApproval}
                    checked={Boolean(devices.requireConnectDeviceApproval)}
                    onCheckedChange={onToggleConnectDeviceApproval}
                  />
                }
              />
              <FormRow
                label={<T>Background activity</T>}
                description={
                  <T>
                    Balances periodic Git fetches and provider health checks against battery use.
                  </T>
                }
                control={
                  <SegmentedControl
                    ariaLabel={gt("Background activity")}
                    items={activityProfileItems}
                    value={devices.backgroundActivityProfile ?? "balanced"}
                    onValueChange={(profile) => onChangeBackgroundActivityProfile?.(profile)}
                  />
                }
              />
            </>
          ) : null}
        </InsetGroup>
      </FormSection>

      <WindowsBackendSettingsConnection port={localWindowsBackendPort()} />

      <PairedClients
        devices={devices}
        onPairNewClient={onPairNewClient}
        onRevokeDevice={onRevokeDevice}
        onRevokeOtherClients={onRevokeOtherClients}
        connectDevices={connectDevices}
        onRevokeConnectDevice={onRevokeConnectDevice}
      />

      {deviceHostsSlot}

      <VoiceSettingsSection
        devices={devices}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        onToggleSpeech={onToggleSpeech}
        onChangeSpeechSettings={onChangeSpeechSettings}
      />

      <KeybindingEditor
        key={environmentId ?? "unbound"}
        rows={
          keybindings ??
          DEFAULT_KEYBINDINGS.map((binding) => ({
            id: `${binding.command}:${binding.key}`,
            command: binding.command,
            key: binding.key,
            ...(binding.when ? { when: binding.when } : {}),
            source: "default" as const,
          }))
        }
        onUpsertKeybinding={onUpsertKeybinding}
        onRestoreKeybinding={onRestoreKeybinding}
      />
    </>
  );
}
