import type { DeviceResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { ReactNode } from "react";

interface DeviceViewAdapter {
  readonly renderWorkspace: (input: {
    readonly resource: DeviceResourceRef;
    readonly visible: boolean;
    readonly onClose: () => void;
    readonly onPowerOff: () => void;
    readonly onFloat: () => void;
  }) => ReactNode;
}

export function DeviceContainerView({
  adapter,
  ...input
}: Parameters<DeviceViewAdapter["renderWorkspace"]>[0] & {
  readonly adapter: DeviceViewAdapter;
}) {
  return adapter.renderWorkspace(input);
}
