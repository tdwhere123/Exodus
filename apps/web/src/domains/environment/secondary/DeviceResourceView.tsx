import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { T } from "gt-react";

import { defaultSpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { DeviceContainerView } from "../device/DeviceContainerView";
import { DeviceWorkbench } from "../device/DeviceWorkbench";

export default function DeviceResourceView({ resource, visible }: ViewProps<"device">) {
  const environmentId = usePrimaryEnvironmentId();
  if (!visible) return null;
  const identity = resourceRefIdentityKey(resource);
  return (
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
  );
}

export { default as ObservationResourceView } from "../observation/ObservationResourceView";
