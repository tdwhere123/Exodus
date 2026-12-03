import { T, Var, useGT } from "gt-react";

import type { ViewProps } from "~/space/viewRegistry";
import { DeviceMobile } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { DeviceContainerView } from "../device/DeviceContainerView";
import "./secondary-views.css";

export default function DeviceResourceView({ resource, visible }: ViewProps<"device">) {
  const gt = useGT();

  return (
    <DeviceContainerView
      resource={resource}
      visible={visible}
      onClose={() => {}}
      onPowerOff={() => {}}
      onFloat={() => {}}
      adapter={{
        renderWorkspace: ({ resource: deviceRef, visible: isVisible }) => (
          <section
            data-slot="secondary-resource-view"
            data-resource-kind="device"
            data-visible={isVisible ? "true" : "false"}
            aria-label={gt("Device {deviceId}", { deviceId: deviceRef.deviceId })}
          >
            <header data-slot="secondary-resource-header">
              <div data-slot="secondary-resource-heading">
                <DeviceMobile size={15} aria-hidden="true" />
                <span data-slot="secondary-resource-title">
                  <Var>{deviceRef.deviceId}</Var>
                </span>
                <Badge variant="secondary">{deviceRef.hostId}</Badge>
              </div>
            </header>
            <div data-slot="secondary-resource-body">
              <div data-slot="secondary-resource-card">
                <p data-slot="secondary-resource-subtitle">
                  <T>
                    Optional device stream view. Disabling it unloads the UI chunk without changing
                    Bot device capabilities.
                  </T>
                </p>
                <dl data-slot="secondary-resource-meta-grid">
                  <div data-slot="secondary-resource-meta-item">
                    <dt data-slot="secondary-resource-meta-label">
                      <T>Host</T>
                    </dt>
                    <dd data-slot="secondary-resource-meta-value">{deviceRef.hostId}</dd>
                  </div>
                  <div data-slot="secondary-resource-meta-item">
                    <dt data-slot="secondary-resource-meta-label">
                      <T>Device</T>
                    </dt>
                    <dd data-slot="secondary-resource-meta-value">{deviceRef.deviceId}</dd>
                  </div>
                </dl>
              </div>
            </div>
          </section>
        ),
      }}
    />
  );
}
