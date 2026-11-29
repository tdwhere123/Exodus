import { useGT } from "gt-react";

import { Cpu } from "../icons";
import "./WorkerAvatar.css";

export interface WorkerAvatarProps {
  readonly size?: "xs" | "sm" | "md";
  readonly shape?: "rounded" | "circle";
  readonly running?: boolean;
  readonly responsibleBotPortraitSrc?: string;
  readonly responsibleBotName?: string;
  readonly ariaLabel?: string;
  readonly className?: string;
}

export function WorkerAvatar({
  size = "sm",
  shape = "rounded",
  running = false,
  responsibleBotPortraitSrc,
  responsibleBotName,
  ariaLabel,
  className,
}: WorkerAvatarProps) {
  const gt = useGT();
  return (
    <span
      data-slot="worker-avatar"
      data-size={size}
      data-shape={shape}
      data-running={running || undefined}
      className={className}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-description={
        ariaLabel && responsibleBotPortraitSrc && responsibleBotName
          ? gt("Dispatched by {name}", { name: responsibleBotName })
          : undefined
      }
      aria-hidden={ariaLabel ? undefined : true}
    >
      <Cpu size="60%" weight="regular" aria-hidden="true" />
      {responsibleBotPortraitSrc && <img src={responsibleBotPortraitSrc} alt="" />}
    </span>
  );
}
