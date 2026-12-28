import { useGT } from "gt-react";

import { PortraitStage } from "../motion/PortraitStage";
import {
  normalizeProviderMarkId,
  ProviderMark,
  type ProviderMarkId,
  resolveProviderMarkId,
} from "./ProviderMark";
import "./WorkerAvatar.css";

export interface WorkerAvatarProps {
  readonly size?: "xs" | "sm" | "md";
  readonly shape?: "rounded" | "circle";
  readonly running?: boolean;
  readonly model?: string | null | undefined;
  readonly providerMarkId?: ProviderMarkId | undefined;
  readonly responsibleBotPortraitSrc?: string;
  readonly responsibleBotName?: string;
  readonly ariaLabel?: string;
  readonly className?: string;
}

export function WorkerAvatar({
  size = "sm",
  shape = "rounded",
  running = false,
  model,
  providerMarkId,
  responsibleBotPortraitSrc,
  responsibleBotName,
  ariaLabel,
  className,
}: WorkerAvatarProps) {
  const gt = useGT();
  const markId = providerMarkId ?? resolveProviderMarkId(model);
  const normalizedMarkId = normalizeProviderMarkId(markId);
  const markSize = size === "xs" ? 13 : size === "md" ? 16 : 15;
  return (
    <span
      data-slot="worker-avatar"
      data-size={size}
      data-shape={shape}
      data-provider={normalizedMarkId}
      data-running={running || undefined}
      className={className}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-description={
        ariaLabel && responsibleBotName
          ? gt("Dispatched by {name}", { name: responsibleBotName })
          : undefined
      }
      aria-hidden={ariaLabel ? undefined : true}
    >
      <ProviderMark id={markId} size={markSize} />
      {responsibleBotPortraitSrc && <PortraitStage src={responsibleBotPortraitSrc} size={8.5} />}
    </span>
  );
}
