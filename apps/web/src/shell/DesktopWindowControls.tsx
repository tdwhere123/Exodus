import "./shell.css";

import { useGT } from "gt-react";

import { CornersIn, Minus, PushPin, Square, X } from "~/ui/icons";

export interface DesktopWindowControlsProps {
  readonly onMinimize: () => void;
  readonly onToggleMaximize: () => void;
  readonly onClose: () => void;
  readonly onToggleAlwaysOnTop?: () => void;
  readonly maximized?: boolean;
}

export function DesktopWindowControls({
  onMinimize,
  onToggleMaximize,
  onClose,
  onToggleAlwaysOnTop,
  maximized = false,
}: DesktopWindowControlsProps) {
  const gt = useGT();
  const MaximizeIcon = maximized ? CornersIn : Square;
  return (
    <div data-ex-window-controls="" role="group" aria-label={gt("Window controls")}>
      {onToggleAlwaysOnTop ? (
        <button type="button" aria-label={gt("Keep on top")} onClick={onToggleAlwaysOnTop}>
          <PushPin size={14} weight="regular" aria-hidden="true" />
        </button>
      ) : null}
      <button type="button" aria-label={gt("Minimize window")} onClick={onMinimize}>
        <Minus size={14} weight="regular" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={maximized ? gt("Restore window") : gt("Maximize window")}
        onClick={onToggleMaximize}
      >
        <MaximizeIcon size={14} weight="regular" aria-hidden="true" />
      </button>
      <button
        type="button"
        data-ex-window-close=""
        aria-label={gt("Close window")}
        onClick={onClose}
      >
        <X size={14} weight="regular" aria-hidden="true" />
      </button>
    </div>
  );
}
