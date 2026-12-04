import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T } from "gt-react";
import { lazy, Suspense, useState } from "react";

import type { SpaceStore } from "~/space/spaceStore";
import { FormSection } from "~/ui/form/FormSection";
import { Button } from "~/ui/primitives/button";

const DeviceHostSettingsPanel = lazy(async () => {
  const { loadDeviceHostSettings } =
    await import("~/domains/environment/device/DeviceContainerView");
  return loadDeviceHostSettings();
});

export function DeviceHostsSettingsSection({
  environmentId,
  store,
  onOpenView,
}: {
  readonly environmentId: EnvironmentId;
  readonly store: SpaceStore;
  readonly onOpenView: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <FormSection
      title={<T>Device hosts</T>}
      action={
        <Button
          size="xs"
          variant="secondary"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <T>Hide device hosts</T> : <T>Manage device hosts</T>}
        </Button>
      }
    >
      {expanded && (
        <Suspense
          fallback={
            <p role="status">
              <T>Loading device hosts…</T>
            </p>
          }
        >
          <DeviceHostSettingsPanel
            environmentId={environmentId}
            store={store}
            onOpenView={onOpenView}
          />
        </Suspense>
      )}
    </FormSection>
  );
}
