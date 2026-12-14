import { DEFAULT_KEYBINDINGS } from "@exodus/shared/keybindings";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Plus } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  SettingsGroup,
  SettingsSegmentedRow,
  SettingsSelectRow,
  SettingsSwitchRow,
} from "../fields/SettingsFields";
import { SettingsJumpTarget } from "../navigation/SettingsJumpTarget";
import { StatusIndicator } from "../providers/ProviderModelsAccordion";
import type {
  BackgroundActivityProfilePreference,
  HostConnectionStatus,
  SettingsKeybindingRow,
  SettingsSurfaceProps,
} from "../settingsTypes";
import { SHORTCUT_GROUPS, shortcutGroup, shortcutLabel } from "./shortcutPresentation";
import { VoiceSettingsSection } from "~/domains/interaction/voice/voiceSettings";
import {
  localWindowsBackendPort,
  WindowsBackendSettingsConnection,
} from "./WindowsBackendSettings";
import "../settings.css";

const HOST_STATUS: Record<
  HostConnectionStatus,
  { readonly tone: "healthy" | "warning" | "error"; readonly label: ReactNode }
> = {
  online: { tone: "healthy", label: <T>Online</T> },
  starting: { tone: "warning", label: <T>Starting</T> },
  offline: { tone: "error", label: <T>Offline</T> },
};

function KeybindingRow({
  row,
  onUpsert,
  onRestore,
}: {
  readonly row: SettingsKeybindingRow;
  readonly onUpsert?: SettingsSurfaceProps["onUpsertKeybinding"];
  readonly onRestore?: SettingsSurfaceProps["onRestoreKeybinding"];
}) {
  const gt = useGT();
  const tr = useMessages();
  const label = shortcutLabel(row.command, tr);
  const inputId = useId();
  const [draft, setDraft] = useState(row.key);
  const target = { key: row.key, command: row.command, ...(row.when ? { when: row.when } : {}) };

  return (
    <div className="min-w-0" data-slot="settings-shortcut-item">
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
              readOnly={onUpsert === undefined}
              onChange={(e) => setDraft(e.currentTarget.value)}
            />
            {onUpsert ? (
              <Button
                size="xs"
                variant="secondary"
                disabled={draft.trim().length === 0 || draft === row.key}
                onClick={() => onUpsert({ ...target, key: draft.trim(), replace: target })}
              >
                <T>Save</T>
              </Button>
            ) : null}
            {row.source === "custom" && onRestore ? (
              <Button size="xs" variant="ghost" onClick={() => onRestore(target)}>
                <T>Restore default</T>
              </Button>
            ) : null}
          </span>
        }
      />
      <details
        className="pb-2 text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)"
        data-slot="settings-shortcut-details"
      >
        <summary className="w-fit cursor-pointer">
          <T>Command details</T>
        </summary>
        <code className="wrap-anywhere">{row.command}</code>
        {row.when ? (
          <p className="mt-1 mb-0">
            <T>Context condition</T>: <code className="wrap-anywhere">{row.when}</code>
          </p>
        ) : null}
      </details>
    </div>
  );
}

function GitFetchPreference({
  cadence,
  onChange,
}: {
  readonly cadence: { readonly intervalMs: number; readonly presetMs: number };
  readonly onChange: SettingsSurfaceProps["onChangeAutomaticGitFetch"];
}) {
  const gt = useGT();
  const locale = useLocale();
  const { intervalMs, presetMs } = cadence;
  const format = (ms: number) => {
    if (ms === 0) return gt("Off");
    const minutes = ms % 60000 === 0;
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit: minutes ? "minute" : "second",
      unitDisplay: "short",
    }).format(ms / (minutes ? 60000 : 1000));
  };
  const intervals = new Set([0, 15000, 30000, 60000, 300000, 900000, 3600000, intervalMs]);
  intervals.delete(presetMs);
  return (
    <SettingsSelectRow
      label={<T>Automatic Git fetch</T>}
      ariaLabel={gt("Automatic Git fetch")}
      description={
        <T>
          Check for remote changes without merging. A custom interval stays in effect when the
          profile changes.
        </T>
      }
      value={intervalMs === presetMs ? "profile" : String(intervalMs)}
      disabled={!onChange}
      options={[
        {
          value: "profile",
          label: (
            <T>
              Use profile (<Var>{format(presetMs)}</Var>)
            </T>
          ),
        },
        ...Array.from(intervals)
          .sort((a, b) => a - b)
          .map((ms) => ({ value: String(ms), label: format(ms) })),
      ]}
      onValueChange={(value) => onChange?.(value === "profile" ? presetMs : Number(value))}
    />
  );
}

export function DevicesSettingsSection(
  p: Pick<
    SettingsSurfaceProps,
    | "devices"
    | "environmentId"
    | "environmentLabel"
    | "deviceHostsSlot"
    | "onPairNewClient"
    | "onRevokeDevice"
    | "onRevokeOtherClients"
    | "connectDevices"
    | "onRevokeConnectDevice"
    | "keybindings"
    | "onUpsertKeybinding"
    | "onRestoreKeybinding"
    | "onToggleConnectDeviceApproval"
    | "onChangeBackgroundActivityProfile"
    | "onChangeAutomaticGitFetch"
    | "onToggleSpeech"
    | "onChangeSpeechSettings"
  >,
) {
  const gt = useGT();
  const resolve = useMessages();
  const d = p.devices;
  const showPolicies =
    d.requireConnectDeviceApproval !== undefined || d.backgroundActivityProfile !== undefined;
  const rows =
    p.keybindings ??
    DEFAULT_KEYBINDINGS.map((b) => ({
      id: `${b.command}:${b.key}`,
      command: b.command,
      key: b.key,
      ...(b.when ? { when: b.when } : {}),
      source: "default" as const,
    }));
  const hostStatus = HOST_STATUS[d.hostStatus];
  const prefix = useId();
  const sections = [
    { id: prefix + "-host", label: <T>Local host</T> },
    { id: prefix + "-voice", label: <T>Voice & dictation</T> },
    { id: prefix + "-keys", label: <T>Keyboard shortcuts</T> },
  ] as const;
  const anchor = (id: string, label: ReactNode) => (
    <span id={id} data-slot="settings-device-anchor" tabIndex={-1}>
      {label}
    </span>
  );

  return (
    <>
      <nav aria-label={gt("On this page")} data-slot="settings-device-index">
        {sections.map(({ id, label }) => (
          <Button
            key={id}
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={() => {
              const heading = document.getElementById(id);
              heading?.focus({ preventScroll: true });
              heading?.scrollIntoView({ block: "start", inline: "nearest" });
            }}
          >
            {label}
          </Button>
        ))}
      </nav>
      <SettingsGroup title={anchor(sections[0].id, sections[0].label)}>
        <FormRow
          label={d.hostName}
          description={
            <span data-slot="settings-mono-value">
              {d.serverVersion ? `${d.hostAddress} · v${d.serverVersion}` : d.hostAddress}
            </span>
          }
          control={<StatusIndicator tone={hostStatus.tone} label={hostStatus.label} />}
        />
        {showPolicies ? (
          <>
            <SettingsSwitchRow
              label={<T>Require approval for new devices</T>}
              description={
                <T>New remote device keys wait for approval from an already trusted session.</T>
              }
              disabled={!p.onToggleConnectDeviceApproval}
              checked={Boolean(d.requireConnectDeviceApproval)}
              onCheckedChange={(next) => p.onToggleConnectDeviceApproval?.(next)}
            />
            <SettingsSegmentedRow<BackgroundActivityProfilePreference>
              label={<T>Background activity</T>}
              ariaLabel={gt("Background activity")}
              description={
                <T>
                  Sets the default Git fetch interval and when background activity pauses to save
                  power.
                </T>
              }
              optimistic={false}
              disabled={!p.onChangeBackgroundActivityProfile}
              items={[
                ["balanced", <T key="balanced">Balanced</T>],
                ["performance", <T key="performance">Performance</T>],
                ["battery-saver", <T key="battery-saver">Battery saver</T>],
              ]}
              value={d.backgroundActivityProfile ?? "balanced"}
              onValueChange={(profile) => p.onChangeBackgroundActivityProfile?.(profile)}
            />
            {d.gitFetch ? (
              <GitFetchPreference cadence={d.gitFetch} onChange={p.onChangeAutomaticGitFetch} />
            ) : null}
          </>
        ) : null}
      </SettingsGroup>

      <WindowsBackendSettingsConnection port={localWindowsBackendPort()} />

      <SettingsGroup
        title={<T>Paired clients</T>}
        action={
          p.onPairNewClient ? (
            <Button
              size="xs"
              variant="secondary"
              disabled={d.canPairClient === false}
              onClick={p.onPairNewClient}
            >
              <Plus size={13} weight="regular" aria-hidden="true" />
              <T>Pair new client</T>
            </Button>
          ) : undefined
        }
      >
        {d.pairedDevices.length === 0 ? (
          <FormRow
            label={<T>No paired clients</T>}
            description={<T>Connect another browser or mobile device to see it here.</T>}
          />
        ) : (
          d.pairedDevices.map((client) => (
            <FormRow
              key={client.id}
              label={client.name}
              description={
                [client.platform, client.lastSeen].filter(Boolean).join(" · ") || undefined
              }
              control={
                client.current ? (
                  <Badge size="sm" variant="secondary">
                    <T>This device</T>
                  </Badge>
                ) : p.onRevokeDevice ? (
                  <Button
                    size="xs"
                    variant="ghost-destructive"
                    onClick={() => p.onRevokeDevice?.(client.id)}
                  >
                    <T>Remove</T>
                  </Button>
                ) : undefined
              }
            />
          ))
        )}
        {p.onRevokeOtherClients ? (
          <FormRow
            label={<T>Other devices</T>}
            description={<T>Revoke every paired client except this one.</T>}
            control={
              <Button size="xs" variant="ghost-destructive" onClick={p.onRevokeOtherClients}>
                <T>Revoke other devices</T>
              </Button>
            }
          />
        ) : null}
        {p.connectDevices?.map((dev) => (
          <FormRow
            key={dev.id}
            label={dev.label}
            description={<T>Connect device</T>}
            control={
              p.onRevokeConnectDevice ? (
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  onClick={() => p.onRevokeConnectDevice?.(dev.id)}
                >
                  <T>Revoke</T>
                </Button>
              ) : undefined
            }
          />
        ))}
      </SettingsGroup>

      {p.deviceHostsSlot}
      <VoiceSettingsSection
        title={anchor(sections[1].id, sections[1].label)}
        devices={d}
        environmentId={p.environmentId}
        environmentLabel={p.environmentLabel}
        onToggleSpeech={p.onToggleSpeech}
        onChangeSpeechSettings={p.onChangeSpeechSettings}
      />

      <FormSection
        title={
          <SettingsJumpTarget id="keyboard-shortcuts">
            {anchor(sections[2].id, sections[2].label)}
          </SettingsJumpTarget>
        }
      >
        <div key={p.environmentId ?? "unbound"} className="grid gap-6">
          {SHORTCUT_GROUPS.map((group) => {
            const grouped = rows.filter((r) => shortcutGroup(r.command) === group.id);
            return grouped.length === 0 ? null : (
              <section key={group.id} aria-label={resolve(group.label)}>
                <h3 className="mt-0 mb-1.5 text-(length:--ex-text-caption) font-medium text-(--ex-text-muted)">
                  {resolve(group.label)}
                </h3>
                <InsetGroup>
                  {grouped.map((row) => (
                    <KeybindingRow
                      key={row.id}
                      row={row}
                      onUpsert={p.onUpsertKeybinding}
                      onRestore={p.onRestoreKeybinding}
                    />
                  ))}
                </InsetGroup>
              </section>
            );
          })}
        </div>
      </FormSection>
    </>
  );
}
