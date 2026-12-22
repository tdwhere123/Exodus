import type { ReactNode } from "react";

import { getNeighborAvatarById, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { poses, type PortraitPose } from "~/assets/avatars/portraitPoses";
import { cn } from "~/ui/cn";
import {
  PortraitStage,
  type PortraitActivity,
  type PortraitGaze,
  type PortraitMediaPack,
  type PortraitOpticalCenter,
  type PortraitReaction,
  type PortraitSurface,
} from "~/ui/motion/PortraitStage";
import "./avatar.css";

export type NeighborPortraitVariant = "headshot" | "half-body";
export type NeighborAvatarShape = "open" | "soft-round";

export interface ResolvedNeighborPortrait {
  readonly src: string | null;
  readonly opticalCenter: PortraitOpticalCenter | null;
  readonly catalogId: NeighborAvatarId | null;
}

export interface NeighborAvatarProps {
  readonly variant?: NeighborPortraitVariant;
  readonly size?: number;
  readonly avatar?: string | null;
  readonly name: string;
  readonly shape?: NeighborAvatarShape;
  readonly decorative?: boolean;
  readonly gesture?: boolean | "interactive";
  readonly pose?: PortraitPose;
  readonly activity?: PortraitActivity | undefined;
  readonly gaze?: PortraitGaze | undefined;
  readonly reaction?: PortraitReaction | undefined;
  readonly surface?: PortraitSurface | undefined;
  readonly mediaPack?: PortraitMediaPack | null | undefined;
  readonly badge?: ReactNode;
  readonly className?: string;
}

const CUSTOM_PORTRAIT_URL_PATTERN = /^(?:https?:\/\/|blob:|data:image\/|file:\/\/|\/|\.\.?\/)/i;

const DEFAULT_AVATAR_SIZE: Readonly<Record<NeighborPortraitVariant, number>> = {
  headshot: 38,
  "half-body": 152,
};

export function resolveNeighborPortrait(
  avatar: string | null | undefined,
  variant: NeighborPortraitVariant = "headshot",
): ResolvedNeighborPortrait {
  const trimmed = avatar?.trim();
  if (!trimmed) {
    return { src: null, opticalCenter: null, catalogId: null };
  }

  const catalogEntry =
    getNeighborAvatarById(trimmed) ?? getNeighborAvatarById(trimmed.toLowerCase());
  if (catalogEntry) {
    const metrics = variant === "half-body" ? catalogEntry.halfBody : catalogEntry.headshot;
    return {
      src: metrics.src,
      opticalCenter: metrics.opticalCenter,
      catalogId: catalogEntry.id,
    };
  }

  if (CUSTOM_PORTRAIT_URL_PATTERN.test(trimmed)) {
    return {
      src: trimmed,
      opticalCenter: null,
      catalogId: null,
    };
  }

  return { src: null, opticalCenter: null, catalogId: null };
}

export function NeighborAvatar({
  variant = "headshot",
  size,
  avatar,
  name,
  shape = "open",
  decorative = true,
  gesture,
  pose,
  activity,
  gaze,
  reaction,
  surface,
  mediaPack,
  badge,
  className,
}: NeighborAvatarProps) {
  const resolvedSize = size ?? DEFAULT_AVATAR_SIZE[variant];
  const resolved = resolveNeighborPortrait(avatar, variant);
  const painting =
    variant === "half-body" && resolved.catalogId && pose
      ? poses[resolved.catalogId]?.[pose]
      : undefined;

  return (
    <span
      data-slot="neighbor-avatar"
      data-variant={variant}
      data-shape={shape}
      data-catalog-id={resolved.catalogId ?? undefined}
      data-pose={painting ? pose : undefined}
      className={cn(className)}
    >
      <span
        data-slot="neighbor-avatar-stage"
        data-ex-avatar-stage={shape === "open" ? "" : undefined}
        aria-hidden={decorative ? true : undefined}
      >
        <PortraitStage
          src={painting ?? resolved.src}
          alt={decorative ? "" : name}
          variant={variant}
          {...(variant === "half-body" ? { height: resolvedSize } : { size: resolvedSize })}
          {...(resolved.opticalCenter ? { opticalCenter: resolved.opticalCenter } : {})}
          fallbackLabel={name}
          shape={shape}
          gesture={gesture ?? variant === "half-body"}
          activity={activity}
          gaze={gaze}
          reaction={reaction}
          surface={surface}
          mediaPack={mediaPack}
        />
      </span>
      {badge ? <span data-slot="neighbor-avatar-badge">{badge}</span> : null}
    </span>
  );
}
