import { useGT } from "gt-react";
import type { ComponentProps } from "react";

import { ConnectedWorkspaceCapabilityDirectory } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import { WorkspaceSurfaceFocusBoundary } from "~/ui/overlays/WorkspaceSurfaceFocusBoundary";

const INITIAL_FOCUS = ["[data-capabilities-heading]"];
const RETURN_FOCUS = ['[data-testid="shell-cluster-capabilities"]', "[data-ex-navigation-toggle]"];

export function WorkspaceCapabilitiesOverlay(
  props: ComponentProps<typeof ConnectedWorkspaceCapabilityDirectory>,
) {
  const gt = useGT();
  return (
    <WorkspaceSurfaceFocusBoundary
      label={gt("Capabilities")}
      initialFocusSelectors={INITIAL_FOCUS}
      returnFocusSelectors={RETURN_FOCUS}
      onClose={props.onClose}
    >
      <ConnectedWorkspaceCapabilityDirectory key={props.environmentId ?? "unbound"} {...props} />
    </WorkspaceSurfaceFocusBoundary>
  );
}
