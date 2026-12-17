import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { DeviceDevelopment } from "./DeviceDevelopment";
import type { DeviceHostId, DeviceServiceState } from "@exodus/contracts/workspace";
import { T } from "gt-react";
import { useSyncExternalStore } from "react";

import type { SpaceStore } from "~/space/spaceStore";
import { FormRow } from "~/ui/form/FormRow";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import { DeviceHostReadiness } from "./DeviceHostReadiness";

export function DeviceInventory({
  state,
  environmentId,
  store,
  primary,
  canOperate,
  disabled,
  onOpenView,
  onRetryHost,
}: {
  readonly state: DeviceServiceState;
  readonly environmentId: EnvironmentId;
  readonly store: SpaceStore;
  readonly primary: boolean;
  readonly canOperate: boolean;
  readonly disabled: boolean;
  readonly onOpenView: () => void;
  readonly onRetryHost: (id: DeviceHostId) => void;
}) {
  const readViewEnabled = () => store.registry.isEnabled("device");
  const viewEnabled = useSyncExternalStore(store.subscribe, readViewEnabled, readViewEnabled);
  return (
    <>
      {state.hosts.map((host) => (
        <div key={host.id} className="space-y-2">
          <h3>{host.label}</h3>
          <DeviceHostReadiness host={host} state={state} />
          {canOperate && (host.kind === "local" || host.kind === "ssh") && (
            <details>
              <summary className="cursor-pointer">
                <T>Development environment</T>
              </summary>
              <DeviceDevelopment environmentId={environmentId} host={host} />
            </details>
          )}
          {canOperate &&
            state.supportsHostRetry &&
            state.hostStatuses[host.id]?.status === "failed" && (
              <Button
                size="sm"
                variant="secondary"
                disabled={disabled}
                onClick={() => onRetryHost(host.id)}
              >
                <T>Retry host</T>
              </Button>
            )}
          <InsetGroup>
            {state.devices
              .filter((device) => device.hostId === host.id)
              .map((device) => (
                <FormRow
                  key={device.id}
                  label={device.name}
                  description={
                    <>
                      {device.platform === "ios" ? <T>iOS</T> : <T>Android</T>} {device.version} ·{" "}
                      {device.booted ? <T>Running</T> : <T>Stopped</T>}
                    </>
                  }
                  control={
                    viewEnabled && primary ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => {
                          if (
                            readViewEnabled() &&
                            store.openResourceInTemporaryLayer({
                              kind: "device",
                              hostId: host.id,
                              deviceId: device.id,
                            })
                          )
                            onOpenView();
                        }}
                      >
                        <T>Open device view</T>
                      </Button>
                    ) : null
                  }
                />
              ))}
          </InsetGroup>
        </div>
      ))}
      {!state.devices.length && (
        <p>
          <T>
            No devices in the current inventory. Discover devices after installing the toolchain and
            connecting a device or creating an emulator on the host.
          </T>
        </p>
      )}
      {!viewEnabled && (
        <p>
          <T>Enable Mobile Devices in Spaces & Views to open device views.</T>
        </p>
      )}
      {!primary && (
        <p>
          <T>Device views open in the primary environment.</T>
        </p>
      )}
    </>
  );
}
