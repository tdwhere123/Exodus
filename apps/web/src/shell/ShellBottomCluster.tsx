import "./shell.css";

import { useGT } from "gt-react";

import { Gear } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

export interface ShellBottomClusterProps {
  readonly expanded: boolean;
  readonly onOpenSettings?: (() => void) | undefined;
}

export function ShellBottomCluster({ expanded, onOpenSettings }: ShellBottomClusterProps) {
  const gt = useGT();
  const label = gt("Settings");

  const button = (
    <button
      type="button"
      data-ex-cluster-btn=""
      data-expanded={expanded ? "true" : "false"}
      data-testid="shell-cluster-settings"
      aria-label={label}
      onClick={onOpenSettings}
    >
      <Gear size={15} weight="regular" aria-hidden="true" />
      {expanded ? <span data-ex-cluster-label="">{label}</span> : null}
    </button>
  );

  return (
    <div data-ex-bottom-cluster="" data-expanded={expanded ? "true" : "false"}>
      {expanded ? (
        button
      ) : (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipPopup side="right" sideOffset={8}>
            {label}
          </TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}
