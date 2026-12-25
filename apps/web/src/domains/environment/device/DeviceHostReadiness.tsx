import { deviceToolVersionLabels } from "@exodus/client-runtime/workspace/device";
import {
  LOCAL_DEVICE_HOST_ID,
  type DeviceHostStatus,
  type DeviceHostSummary,
  type DeviceServiceState,
} from "@exodus/contracts/workspace";
import { msg, T, useMessages } from "gt-react";
import { Button } from "~/ui/primitives/button";
import type { useDeviceState } from "./deviceRuntime";

const statusLabels = {
  disabled: msg("Device support disabled"),
  idle: msg("Not started"),
  installing: msg("Installing device tools"),
  starting: msg("Starting device hub"),
  ready: msg("Device hub ready"),
  failed: msg("Device hub unavailable"),
} satisfies Record<DeviceHostStatus, string>;

export function DeviceHostReadiness({
  host,
  state,
}: {
  readonly host: DeviceHostSummary;
  readonly state?: DeviceServiceState | undefined;
}) {
  const resolve = useMessages();
  const status = state?.hostStatuses[host.id];
  const phase =
    status?.status ?? (host.id === LOCAL_DEVICE_HOST_ID ? state?.hostStatus : undefined);
  const detail =
    status?.detail ?? (host.id === LOCAL_DEVICE_HOST_ID ? state?.hostStatusDetail : undefined);
  return (
    <div className="space-y-1 text-sm text-(color:--ex-text-muted)">
      {state && (
        <p>
          {resolve(statusLabels[phase ?? (state.hostStatus === "disabled" ? "disabled" : "idle")])}
        </p>
      )}
      {detail && <p>{detail}</p>}
      {host.platforms.map(({ platform, available, reason }) => (
        <p key={platform}>
          {platform === "ios" ? <T>iOS</T> : <T>Android</T>}
          {" · "}
          {available ? <T>Available</T> : <T>Unavailable</T>}
          {reason && <> · {reason}</>}
        </p>
      ))}
      {host.toolInspectionError && <p>{host.toolInspectionError}</p>}
      {host.tools &&
        deviceToolVersionLabels(host.tools, resolve).map((label) => <p key={label}>{label}</p>)}
    </div>
  );
}

export function DeviceStateNotice({
  state,
  connected,
  canRead,
  error,
  refresh,
}: Pick<
  ReturnType<typeof useDeviceState>,
  "state" | "connected" | "canRead" | "error" | "refresh"
>) {
  if (state) return null;
  if (!connected)
    return (
      <p role="status">
        <T>Connect to the environment to view devices.</T>
      </p>
    );
  if (!canRead)
    return (
      <p role="status">
        <T>This connection lacks permission to view devices.</T>
      </p>
    );
  if (error) {
    return (
      <div role="alert">
        {error}{" "}
        <Button size="sm" variant="secondary" onClick={refresh}>
          <T>Reconnect device state</T>
        </Button>
      </div>
    );
  }
  return (
    <p role="status">
      <T>Connecting to device state…</T>
    </p>
  );
}
