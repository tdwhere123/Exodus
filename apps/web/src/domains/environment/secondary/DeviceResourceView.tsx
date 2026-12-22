import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { T } from "gt-react";
import { useContext } from "react";

import { SpaceStoreContext } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { DeviceContainerView } from "../device/DeviceContainerView";
import { DeviceWorkbench } from "../device/DeviceWorkbench";

export default function DeviceResourceView({ resource, visible, onFloat }: ViewProps<"device">) {
  const spaceStore = useContext(SpaceStoreContext);
  const environmentId = usePrimaryEnvironmentId();
  if (!visible) return null;
  const identity = resourceRefIdentityKey(resource);
  return (
    <div className="flex h-full min-h-0 flex-col bg-(--ex-canvas)">
      <DeviceContainerView
        onFloat={onFloat}
        resource={resource}
        onClose={() => spaceStore.closeView("resources", identity)}
      >
        {environmentId ? (
          <DeviceWorkbench
            key={JSON.stringify([environmentId, identity])}
            environmentId={environmentId}
            resource={resource}
          />
        ) : (
          <p
            role="status"
            className="rounded-(--ex-radius-card) bg-(--ex-surface) p-4 text-(length:--ex-text-caption) text-(color:--ex-text-muted)"
          >
            <T>Connect to the environment to view devices.</T>
          </p>
        )}
      </DeviceContainerView>
    </div>
  );
}

export { default as ObservationResourceView } from "../observation/ObservationResourceView";
