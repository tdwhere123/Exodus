import { useId } from "react";

import { marbleAvatarSvg } from "./marblePresets";
import { getUserAvatarPreset } from "./userAvatarPresets";

/**
 * Inline Marble avatar. Every mounted instance gets its own clipPath/filter ids
 * (React useId, hex-encoded by marbleAvatarSvg), so several avatars on one page
 * never share or steal each other's masks.
 */
export function MarbleAvatar({
  preset,
  slot,
  className,
}: {
  readonly preset: string;
  readonly slot?: string | undefined;
  readonly className?: string | undefined;
}) {
  const instanceId = useId();
  const resolved = getUserAvatarPreset(preset);
  if (!resolved) return null;
  const svg = marbleAvatarSvg(resolved.marble, { size: 100, instanceId });
  return (
    <span
      className={`block h-full w-full overflow-hidden rounded-full [&>svg]:block [&>svg]:h-full [&>svg]:w-full ${className ?? ""}`}
      data-slot={slot}
      data-marble-preset={resolved.id}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
