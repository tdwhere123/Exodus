import type { DeviceResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useGT } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowsInSimple, ArrowsOutSimple, ArrowSquareOut, X, type Icon } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

export function loadDeviceHostSettings() {
  return import("./DeviceHostsSettings");
}

export function DeviceButton({
  label,
  icon: Glyph,
  onClick,
  disabled = false,
  active = false,
}: {
  readonly label: string;
  readonly icon: Icon;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly active?: boolean;
}) {
  return (
    <Button
      size="icon-sm-pill"
      variant={active ? "secondary" : "ghost"}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Glyph size={17} aria-hidden="true" />
    </Button>
  );
}

export function DeviceContainerView({
  resource,
  onClose,
  onFloat,
  children,
}: {
  readonly resource: DeviceResourceRef;
  readonly onClose: () => void;
  readonly onFloat?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const panel = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Escape and browser controls can end fullscreen independently.
  useEffect(() => {
    const sync = () => setExpanded(document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  return (
    <section
      ref={panel}
      aria-label={resource.deviceId}
      data-host={resource.hostId}
      className="@container relative flex h-full min-h-0 flex-1 flex-col gap-1 overflow-auto bg-(--ex-canvas) px-2 pt-1 pb-2 text-xs text-(color:--ex-text)"
    >
      <div className="flex min-h-6 shrink-0 items-center gap-1 border-b border-(--ex-border) pb-0.5">
        <span className="min-w-0 flex-1 truncate px-1 text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
          {resource.hostId} · {resource.deviceId}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          {typeof document !== "undefined" && document.fullscreenEnabled && (
            <DeviceButton
              label={expanded ? gt("Exit fullscreen") : gt("Fullscreen")}
              icon={expanded ? ArrowsInSimple : ArrowsOutSimple}
              onClick={() => {
                if (expanded) void document.exitFullscreen();
                else void panel.current?.requestFullscreen();
              }}
            />
          )}
          {onFloat && !expanded && (
            <DeviceButton label={gt("Float")} icon={ArrowSquareOut} onClick={onFloat} />
          )}
          <DeviceButton label={gt("Close view")} icon={X} onClick={onClose} />
        </div>
      </div>
      {children}
    </section>
  );
}
