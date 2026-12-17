import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@exodus/contracts/access";
import type { ServerSettings } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  DeviceHostId,
  DeviceServiceState,
  SshDeviceHostConfig,
} from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { DeviceStateNotice } from "./DeviceHostReadiness";
import { DeviceInventory } from "./DeviceInventory";
import { deviceEnvironment, useDeviceOperation, useDeviceState } from "./deviceRuntime";
import { ensureLocalApi } from "~/host/localApi";
import type { SpaceStore } from "~/space/spaceStore";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { serverEnvironment } from "~/environments/server";
import { useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";
import { FormRow } from "~/ui/form/FormRow";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";
import { DeviceHostEditor } from "./DeviceHostEditor";

type Editor = { readonly host: SshDeviceHostConfig | null };
const quiet = { reportFailure: false };

function updateHosts(
  hosts: readonly SshDeviceHostConfig[],
  id: DeviceHostId,
  replacement?: SshDeviceHostConfig,
) {
  const found = hosts.some((host) => host.id === id);
  if (replacement && !found) return [...hosts, replacement];
  return hosts.flatMap((host) => (host.id !== id ? [host] : replacement ? [replacement] : []));
}

function hostSettingsPatch(settings: ServerSettings, host: SshDeviceHostConfig, remove: boolean) {
  return { deviceHosts: updateHosts(settings.deviceHosts, host.id, remove ? undefined : host) };
}

function DeviceSupportControls({
  canOperate,
  environmentId,
  state,
  enabled,
  agentEnabled,
  disabled,
  canWrite,
  operation,
}: {
  readonly canOperate: boolean;
  readonly environmentId: EnvironmentId;
  readonly state: DeviceServiceState | null;
  readonly enabled: boolean | undefined;
  readonly agentEnabled: boolean | undefined;
  readonly disabled: boolean;
  readonly canWrite: boolean;
  readonly operation: ReturnType<typeof useDeviceOperation>;
}) {
  const gt = useGT();
  const supportSwitchId = useId();
  const agentSwitchId = useId();
  const configure = useAtomCommand(deviceEnvironment.configure, quiet);
  const list = useAtomCommand(deviceEnvironment.list, quiet);
  return (
    <>
      {(enabled !== undefined || state) && (
        <InsetGroup>
          <FormRow
            label={<T>Device support</T>}
            htmlFor={supportSwitchId}
            control={
              <Switch
                id={supportSwitchId}
                checked={enabled ?? state?.hostStatus !== "disabled"}
                disabled={disabled || !canWrite}
                onCheckedChange={(enabled) => {
                  void operation.run(async () => {
                    if (
                      !enabled &&
                      !(await ensureLocalApi().dialogs.confirm(
                        gt("Disable device support? Active device sessions will end."),
                        { variant: "destructive" },
                      ))
                    )
                      return null;
                    return configure({
                      environmentId,
                      input: { enabled, ...(enabled && { onboardingCompleted: true }) },
                    });
                  });
                }}
              />
            }
          />
          <FormRow
            label={<T>Agent device access</T>}
            htmlFor={agentSwitchId}
            control={
              <Switch
                id={agentSwitchId}
                checked={state?.agentAccessEnabled ?? agentEnabled ?? false}
                disabled={disabled || !canWrite}
                onCheckedChange={(agentAccessEnabled) => {
                  void operation.run(() =>
                    configure({ environmentId, input: { agentAccessEnabled } }),
                  );
                }}
              />
            }
          />
        </InsetGroup>
      )}
      {state && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled || !canOperate || state.hostStatus === "disabled"}
            onClick={() =>
              void operation.run(async () =>
                (await ensureLocalApi().dialogs.confirm(
                  gt(
                    "Discover devices? Missing device hub tools may be downloaded and started on configured hosts.",
                  ),
                ))
                  ? list({ environmentId, input: {} })
                  : null,
              )
            }
          >
            <T>Discover devices</T>
          </Button>
          {state.supportsToolInspection && (
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled}
              onClick={() =>
                void operation.run(() => list({ environmentId, input: { inspectOnly: true } }))
              }
            >
              <T>Check device tools</T>
            </Button>
          )}
        </div>
      )}
    </>
  );
}

function ConfiguredDeviceHosts({
  hosts,
  canWrite,
  canEdit,
  setEditor,
  onRemove,
}: {
  readonly hosts: readonly SshDeviceHostConfig[];
  readonly canWrite: boolean;
  readonly canEdit: boolean;
  readonly setEditor: (editor: Editor) => void;
  readonly onRemove: (host: SshDeviceHostConfig) => void;
}) {
  return (
    <>
      {
        <InsetGroup>
          {hosts.map((host) => (
            <FormRow
              key={`${host.kind}:${host.id}`}
              label={host.label}
              description={host.id}
              control={
                <div className="flex gap-2">
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={!canEdit}
                    onClick={() => setEditor({ host })}
                  >
                    <T>Edit</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost-destructive"
                    disabled={!canEdit}
                    onClick={() => onRemove(host)}
                  >
                    <T>Remove</T>
                  </Button>
                </div>
              }
            />
          ))}
        </InsetGroup>
      }
      {canWrite && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={!canEdit}
            onClick={() => setEditor({ host: null })}
          >
            <T>Add SSH host</T>
          </Button>
        </div>
      )}
    </>
  );
}

function useDeviceHostSettings(environmentId: EnvironmentId) {
  const gt = useGT();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const { state, connected, canRead, error, refresh } = useDeviceState(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [editor, setEditor] = useState<Editor | null>(null);
  const list = useAtomCommand(deviceEnvironment.list, quiet);
  const operation = useDeviceOperation();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, quiet);
  const disabled = !connected || operation.pending;
  const canEdit = !disabled && canWrite && settings !== null;
  const hosts = settings ? settings.deviceHosts : [];
  const patchHost = async (host: SshDeviceHostConfig, remove = false) => {
    if (!settings || !canEdit) return;
    await operation.run(
      async () => {
        if (!remove && !editor?.host && hosts.some((entry) => entry.id === host.id)) {
          throw new Error(gt("A device host already uses this ID."));
        }
        if (
          remove &&
          !(await ensureLocalApi().dialogs.confirm(
            gt("Remove device host {name}?", { name: host.label }),
            { variant: "destructive" },
          ))
        )
          return null;
        return updateSettings({
          environmentId,
          input: { patch: hostSettingsPatch(settings, host, remove) },
        });
      },
      () => setEditor(null),
    );
  };

  return {
    settings,
    state,
    connected,
    canRead,
    error,
    refresh,
    canWrite,
    canOperate,
    primaryEnvironmentId,
    editor,
    setEditor,
    list,
    operation,
    disabled,
    canEdit,
    hosts,
    patchHost,
  };
}

export default function DeviceHostsSettings({
  environmentId,
  store,
  onOpenView,
}: {
  readonly environmentId: EnvironmentId;
  readonly store: SpaceStore;
  readonly onOpenView: () => void;
}) {
  const {
    settings,
    state,
    connected,
    canRead,
    error,
    refresh,
    canWrite,
    canOperate,
    primaryEnvironmentId,
    editor,
    setEditor,
    list,
    operation,
    disabled,
    canEdit,
    hosts,
    patchHost,
  } = useDeviceHostSettings(environmentId);
  const gt = useGT();
  return (
    <div className="space-y-3">
      <DeviceStateNotice
        state={state}
        connected={connected}
        canRead={canRead}
        error={error}
        refresh={refresh}
      />
      {connected && !canWrite && (
        <p role="status">
          <T>This connection lacks permission to change device host settings.</T>
        </p>
      )}
      {operation.pending && (
        <p role="status">
          <T>Waiting for the device host…</T>
        </p>
      )}
      {operation.error && <p role="alert">{operation.error}</p>}
      <DeviceSupportControls
        canOperate={canOperate}
        environmentId={environmentId}
        state={state}
        enabled={settings?.enableDeviceSupport}
        agentEnabled={settings?.enableAgentDeviceAccess}
        disabled={disabled}
        canWrite={canWrite}
        operation={operation}
      />
      {state && (
        <DeviceInventory
          environmentId={environmentId}
          state={state}
          store={store}
          primary={primaryEnvironmentId === environmentId}
          canOperate={canOperate}
          disabled={disabled}
          onOpenView={onOpenView}
          onRetryHost={(id) =>
            void operation.run(async () =>
              (await ensureLocalApi().dialogs.confirm(
                gt("Retry this host? Missing device tools may be downloaded and started."),
              ))
                ? list({ environmentId, input: { retryHostId: id } })
                : null,
            )
          }
        />
      )}
      {settings && (
        <ConfiguredDeviceHosts
          hosts={hosts}
          canWrite={canWrite}
          canEdit={canEdit}
          setEditor={setEditor}
          onRemove={(host) => void patchHost(host, true)}
        />
      )}
      {editor && (
        <DeviceHostEditor
          key={editor.host?.id ?? ""}
          environmentId={environmentId}
          saved={editor.host}
          disabled={!canEdit}
          onSave={patchHost}
          onCancel={() => setEditor(null)}
        />
      )}
    </div>
  );
}
