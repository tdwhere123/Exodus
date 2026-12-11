import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { T } from "gt-react";

import { Button } from "~/ui/primitives/button";
import { defaultSpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { DeviceContainerView } from "../device/DeviceContainerView";
import { DeviceWorkbench } from "../device/DeviceWorkbench";

export default function DeviceResourceView({ resource, visible, onFloat }: ViewProps<"device">) {
  const environmentId = usePrimaryEnvironmentId();
  if (!visible) return null;
  const identity = resourceRefIdentityKey(resource);
  return (
    <div className="flex h-full min-h-0 flex-col">
      {onFloat ? (
        <div className="flex justify-end px-3 pt-2">
          <Button size="sm" variant="ghost" onClick={onFloat}>
            <T>Float</T>
          </Button>
        </div>
      ) : null}
      <DeviceContainerView
        resource={resource}
        onClose={() => defaultSpaceStore.closeView("resources", identity)}
      >
        {environmentId ? (
          <DeviceWorkbench
            key={JSON.stringify([environmentId, identity])}
            environmentId={environmentId}
            resource={resource}
          />
        ) : (
          <p role="status">
            <T>Connect to the environment to view devices.</T>
          </p>
        )}
      </DeviceContainerView>
    </div>
  );
}

export { default as ObservationResourceView } from "../observation/ObservationResourceView";
