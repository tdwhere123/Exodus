import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { WorkspaceSurfaceFocusBoundary } from "~/ui/overlays/WorkspaceSurfaceFocusBoundary";

const INITIAL_FOCUS = [
  "[data-settings-jump-active]",
  '[data-slot="settings-nav-item"][aria-current="page"]',
];
const WORKSPACE_TRIGGERS = [
  '[data-testid="shell-cluster-settings"]',
  "[data-ex-navigation-toggle]",
];

export function SettingsFocusBoundary({
  onClose,
  children,
}: {
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <WorkspaceSurfaceFocusBoundary
      label={gt("Workspace settings")}
      initialFocusSelectors={INITIAL_FOCUS}
      returnFocusSelectors={WORKSPACE_TRIGGERS}
      onClose={onClose}
    >
      {children}
    </WorkspaceSurfaceFocusBoundary>
  );
}
