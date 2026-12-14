import "./shell.css";

import { useGT } from "gt-react";

import { type Icon, Gear, Wrench } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

export interface ShellBottomClusterProps {
  readonly expanded: boolean;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onOpenCapabilities?: (() => void) | undefined;
}

function ClusterButton({
  expanded,
  label,
  name,
  icon: Glyph,
  onOpen,
}: {
  readonly expanded: boolean;
  readonly label: string;
  readonly name: "settings" | "capabilities";
  readonly icon: Icon;
  readonly onOpen: () => void;
}) {
  const button = (
    <button
      type="button"
      data-ex-cluster-btn=""
      data-expanded={expanded ? "true" : "false"}
      data-testid={`shell-cluster-${name}`}
      aria-label={label}
      onClick={onOpen}
    >
      <Glyph size={15} weight="regular" aria-hidden="true" />
      {expanded ? <span data-ex-cluster-label="">{label}</span> : null}
    </button>
  );
  return expanded ? (
    button
  ) : (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipPopup side="right" sideOffset={8}>
        {label}
      </TooltipPopup>
    </Tooltip>
  );
}

export function ShellBottomCluster({
  expanded,
  onOpenSettings,
  onOpenCapabilities,
}: ShellBottomClusterProps) {
  const gt = useGT();
  return (
    <div data-ex-bottom-cluster="" data-expanded={expanded ? "true" : "false"}>
      {onOpenCapabilities && (
        <ClusterButton
          expanded={expanded}
          label={gt("Capabilities")}
          name="capabilities"
          icon={Wrench}
          onOpen={onOpenCapabilities}
        />
      )}
      {onOpenSettings && (
        <ClusterButton
          expanded={expanded}
          label={gt("Settings")}
          name="settings"
          icon={Gear}
          onOpen={onOpenSettings}
        />
      )}
    </div>
  );
}
