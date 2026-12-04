import type { DeviceResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { T } from "gt-react";
import type { ReactNode } from "react";

import { Button } from "~/ui/primitives/button";

export function loadDeviceHostSettings() {
  return import("./DeviceHostsSettings");
}

export function DeviceContainerView({
  resource,
  onClose,
  children,
}: {
  readonly resource: DeviceResourceRef;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <section className="h-full space-y-3 overflow-auto p-3" aria-label={resource.deviceId}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 wrap-break-word">
          <h2>{resource.deviceId}</h2>
          <p className="text-sm text-muted-foreground">{resource.hostId}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          <T>Close view</T>
        </Button>
      </header>
      {children}
    </section>
  );
}
