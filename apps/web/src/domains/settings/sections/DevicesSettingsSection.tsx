import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useId, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Plus } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Kbd, KbdGroup } from "~/ui/primitives/kbd";
import { Switch } from "~/ui/primitives/switch";
import type {
  BackgroundActivityProfilePreference,
  DevicesSettingsData,
  HostConnectionStatus,
  SpeechSettingsPatch,
} from "../settingsTypes";
import { VoiceSettingsSection } from "./VoiceSettingsSection";
import "../settings.css";

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const source = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  return /Mac|iPhone|iPad|iPod/iu.test(source);
}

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
}: Pick<DevicesSettingsSectionProps, "devices" | "onPairNewClient" | "onRevokeDevice">) {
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
      </InsetGroup>
    </FormSection>
  );
}

function KeyboardShortcutsReference() {
  const gt = useGT();
  const isApple = isApplePlatform();
  const mod = isApple ? "⌘" : "Ctrl";
  const shift = isApple ? "⇧" : "Shift";

  const shortcuts: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly keys: ReadonlyArray<string>;
  }> = [
    { id: "command-palette", label: gt("Command palette"), keys: [mod, "K"] },
    { id: "open-settings", label: gt("Open settings"), keys: [mod, ","] },
    { id: "toggle-sidebar", label: gt("Toggle navigation rail"), keys: [mod, "B"] },
    { id: "search-conversation", label: gt("Search in conversation"), keys: [mod, "F"] },
    { id: "new-line", label: gt("Insert new line in composer"), keys: [shift, "Enter"] },
    { id: "close-overlay", label: gt("Close dialog or overlay"), keys: ["Esc"] },
  ];

  return (
    <FormSection
      title={<T>Keyboard shortcuts</T>}
      description={<T>Workspace navigation and composer shortcuts for this platform.</T>}
    >
      <InsetGroup>
        {shortcuts.map((shortcut) => (
          <FormRow
            key={shortcut.id}
            label={shortcut.label}
            control={
              <KbdGroup>
                {shortcut.keys.map((key) => (
                  <Kbd key={key} variant="outline">
                    {key}
                  </Kbd>
                ))}
              </KbdGroup>
            }
          />
        ))}
      </InsetGroup>
    </FormSection>
  );
}

export function DevicesSettingsSection({
  deviceHostsSlot,
  devices,
  environmentId,
  environmentLabel,
  onPairNewClient,
  onRevokeDevice,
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

      <PairedClients
        devices={devices}
        onPairNewClient={onPairNewClient}
        onRevokeDevice={onRevokeDevice}
      />

      {deviceHostsSlot}

      <VoiceSettingsSection
        devices={devices}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        onToggleSpeech={onToggleSpeech}
        onChangeSpeechSettings={onChangeSpeechSettings}
      />

      <KeyboardShortcutsReference />
    </>
  );
}
