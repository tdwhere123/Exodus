import { T, Var } from "gt-react";
import { useId } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import {
  ArrowCounterClockwise,
  ArrowSquareOut,
  CheckCircle,
  Copy,
  House,
  Microphone,
  Plus,
  Trash,
  WarningCircle,
  XCircle,
} from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";
import {
  formatCountValue,
  type DevicesSettingsData,
  type DiagnosticsSettingsData,
  type HostConnectionStatus,
  type ProjectsSettingsData,
  type SpacesSettingsData,
} from "./settingsTypes";
import "./settings.css";

export interface SpacesSettingsSectionProps {
  readonly spaces: SpacesSettingsData;
  readonly onRestoreDefaultSpaces?: () => void;
  readonly onDeleteSpace?: ((spaceId: string) => void) | undefined;
  readonly onToggleViewCapability?: (capabilityId: string, enabled: boolean) => void;
}

function SpaceRow({
  space,
  onDeleteSpace,
}: { space: SpacesSettingsData["spaces"][number] } & Pick<
  SpacesSettingsSectionProps,
  "onDeleteSpace"
>) {
  return (
    <FormRow
      label={
        <span data-slot="settings-inline-row-lead">
          {space.isDefault ? <House size={15} weight="regular" aria-hidden="true" /> : null}
          <span>{space.name}</span>
          {space.isDefault ? (
            <Badge size="sm" variant="secondary">
              <T>Protected</T>
            </Badge>
          ) : null}
        </span>
      }
      description={
        <T>
          <Var>{formatCountValue(space.viewCount)}</Var> views
        </T>
      }
      control={
        !space.isDefault && onDeleteSpace ? (
          <Button size="xs" variant="ghost-destructive" onClick={() => onDeleteSpace(space.id)}>
            <Trash size={13} weight="regular" aria-hidden="true" />
            <T>Remove</T>
          </Button>
        ) : undefined
      }
    />
  );
}

export function SpacesSettingsSection({
  spaces,
  onRestoreDefaultSpaces,
  onDeleteSpace,
  onToggleViewCapability,
}: SpacesSettingsSectionProps) {
  return (
    <>
      <FormSection
        title={<T>Spaces</T>}
        action={
          onRestoreDefaultSpaces ? (
            <Button size="xs" variant="ghost-muted" onClick={onRestoreDefaultSpaces}>
              <ArrowCounterClockwise size={13} weight="regular" aria-hidden="true" />
              <T>Restore system default</T>
            </Button>
          ) : undefined
        }
      >
        <InsetGroup>
          {spaces.spaces.length === 0 ? (
            <FormRow
              label={<T>No spaces yet</T>}
              description={<T>Restore the default space to reset your layout.</T>}
            />
          ) : (
            spaces.spaces.map((space) => (
              <SpaceRow key={space.id} space={space} onDeleteSpace={onDeleteSpace} />
            ))
          )}
        </InsetGroup>
      </FormSection>

      <FormSection
        title={<T>View capabilities</T>}
        description={<T>Disabling a UI component does not change Bot permissions.</T>}
      >
        <InsetGroup>
          {spaces.viewCapabilities.length === 0 ? (
            <FormRow
              label={<T>No configurable views</T>}
              description={<T>Enabled workspace panels appear here.</T>}
            />
          ) : (
            spaces.viewCapabilities.map((capability) => (
              <FormRow
                key={capability.id}
                label={capability.name}
                description={capability.description}
                control={
                  <Switch
                    disabled={!onToggleViewCapability}
                    checked={capability.enabled}
                    aria-label={capability.name}
                    onCheckedChange={(checked) => onToggleViewCapability?.(capability.id, checked)}
                  />
                }
              />
            ))
          )}
        </InsetGroup>
      </FormSection>
    </>
  );
}

export interface ProjectsSettingsSectionProps {
  readonly projects: ProjectsSettingsData;
  readonly onAddProjectFolder?: () => void;
  readonly onRevokeProjectFolder?: (projectId: string) => void;
}

export function ProjectsSettingsSection({
  projects,
  onAddProjectFolder,
  onRevokeProjectFolder,
}: ProjectsSettingsSectionProps) {
  return (
    <FormSection
      title={<T>Authorized folders</T>}
      description={<T>Folders bots can access when attached to a conversation.</T>}
      action={
        onAddProjectFolder ? (
          <Button size="xs" variant="ghost-muted" onClick={onAddProjectFolder}>
            <Plus size={13} weight="regular" aria-hidden="true" />
            <T>Add folder</T>
          </Button>
        ) : undefined
      }
    >
      <InsetGroup>
        {projects.folders.length === 0 ? (
          <FormRow
            label={<T>No folders authorized</T>}
            description={<T>Add a project folder to enable file and Git tools.</T>}
          />
        ) : (
          projects.folders.map((folder) => (
            <FormRow
              key={folder.id}
              label={folder.name}
              description={<span data-slot="settings-mono-value">{folder.path}</span>}
              control={
                <>
                  {folder.scopeLabel ? (
                    <Badge size="sm" variant="secondary">
                      {folder.scopeLabel}
                    </Badge>
                  ) : null}
                  {onRevokeProjectFolder ? (
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      onClick={() => onRevokeProjectFolder(folder.id)}
                    >
                      <T>Revoke</T>
                    </Button>
                  ) : null}
                </>
              }
            />
          ))
        )}
      </InsetGroup>
    </FormSection>
  );
}

function renderHostStatus(status: HostConnectionStatus) {
  switch (status) {
    case "online":
      return (
        <span data-slot="settings-status-indicator" data-tone="healthy">
          <CheckCircle size={14} weight="regular" aria-hidden="true" />
          <T>Online</T>
        </span>
      );
    case "starting":
      return (
        <span data-slot="settings-status-indicator" data-tone="warning">
          <WarningCircle size={14} weight="regular" aria-hidden="true" />
          <T>Starting</T>
        </span>
      );
    case "offline":
      return (
        <span data-slot="settings-status-indicator" data-tone="error">
          <XCircle size={14} weight="regular" aria-hidden="true" />
          <T>Offline</T>
        </span>
      );
  }
}

export interface DevicesSettingsSectionProps {
  readonly devices: DevicesSettingsData;
  readonly onRevokeDevice?: ((deviceId: string) => void) | undefined;
  readonly onToggleSpeech?: (enabled: boolean) => void;
}

function PairedClients({
  devices,
  onRevokeDevice,
}: Pick<DevicesSettingsSectionProps, "devices" | "onRevokeDevice">) {
  return (
    <FormSection title={<T>Paired clients</T>}>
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

export function DevicesSettingsSection({
  devices,
  onRevokeDevice,
  onToggleSpeech,
}: DevicesSettingsSectionProps) {
  const speechSwitchId = useId();

  return (
    <>
      <FormSection title={<T>Local host</T>}>
        <InsetGroup>
          <FormRow
            label={devices.hostName}
            description={<span data-slot="settings-mono-value">{devices.hostAddress}</span>}
            control={renderHostStatus(devices.hostStatus)}
          />
        </InsetGroup>
      </FormSection>

      <PairedClients devices={devices} onRevokeDevice={onRevokeDevice} />

      <FormSection title={<T>Speech & dictation</T>}>
        <InsetGroup>
          <FormRow
            label={
              <span data-slot="settings-inline-row-lead">
                <Microphone size={14} weight="regular" aria-hidden="true" />
                <T>Dictation</T>
              </span>
            }
            description={<T>Transcribe voice input directly into the message composer.</T>}
            htmlFor={speechSwitchId}
            control={
              <>
                {devices.speechLanguage ? (
                  <span data-slot="settings-mono-value">{devices.speechLanguage}</span>
                ) : null}
                <Switch
                  id={speechSwitchId}
                  disabled={!onToggleSpeech}
                  checked={devices.speechEnabled}
                  onCheckedChange={onToggleSpeech}
                />
              </>
            }
          />
        </InsetGroup>
      </FormSection>
    </>
  );
}

export interface DiagnosticsSettingsSectionProps {
  readonly diagnostics: DiagnosticsSettingsData;
  readonly onCopyDiagnostics?: () => void;
  readonly onOpenLogs?: () => void;
  readonly onClearCache?: () => void;
}

export function DiagnosticsSettingsSection({
  diagnostics,
  onCopyDiagnostics,
  onOpenLogs,
  onClearCache,
}: DiagnosticsSettingsSectionProps) {
  return (
    <>
      <FormSection
        title={<T>Local storage</T>}
        action={
          onClearCache ? (
            <Button size="xs" variant="ghost-muted" onClick={onClearCache}>
              <T>Clear cache</T>
            </Button>
          ) : undefined
        }
      >
        <InsetGroup>
          <FormRow
            label={<T>SQLite database</T>}
            description={<span data-slot="settings-mono-value">{diagnostics.sqlitePath}</span>}
            control={<span data-slot="settings-mono-value">{diagnostics.sqliteSizeLabel}</span>}
          />
          <FormRow
            label={<T>Media cache</T>}
            control={<span data-slot="settings-mono-value">{diagnostics.cacheSizeLabel}</span>}
          />
          <FormRow
            label={<T>Logs</T>}
            control={<span data-slot="settings-mono-value">{diagnostics.logsSizeLabel}</span>}
          />
          {diagnostics.extraMetrics?.map((metric) => (
            <FormRow
              key={metric.id}
              label={metric.label}
              description={metric.detail}
              control={<span data-slot="settings-mono-value">{metric.sizeLabel}</span>}
            />
          ))}
        </InsetGroup>
      </FormSection>

      <FormSection title={<T>Diagnostics</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Diagnostic summary</T>}
            description={<T>Copies runtime versions, storage sizes, and health status.</T>}
            control={
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={!onCopyDiagnostics}
                onClick={onCopyDiagnostics}
              >
                <Copy size={13} weight="regular" aria-hidden="true" />
                <T>Copy diagnostics</T>
              </Button>
            }
          />
          <FormRow
            label={<T>Application logs</T>}
            description={<T>Opens the local log directory on this host.</T>}
            control={
              <Button size="xs" variant="ghost-muted" disabled={!onOpenLogs} onClick={onOpenLogs}>
                <ArrowSquareOut size={13} weight="regular" aria-hidden="true" />
                <T>Open logs</T>
              </Button>
            }
          />
        </InsetGroup>
      </FormSection>
    </>
  );
}
