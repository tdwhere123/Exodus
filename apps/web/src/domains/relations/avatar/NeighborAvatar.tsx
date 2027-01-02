import { selectBotPresence, type BotPresenceSummary } from "@exodus/client-runtime/bot";
import { selectMainBindingForBot } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useQuietThreadShells } from "~/environments/entities";

import type { ReactNode } from "react";

import { getNeighborAvatarById, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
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

  const catalogEntry = getNeighborAvatarById(trimmed);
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
  return (
    <span
      data-slot="neighbor-avatar"
      data-variant={variant}
      data-shape={shape}
      data-catalog-id={resolved.catalogId ?? undefined}
      className={cn(className)}
    >
      <span
        data-slot="neighbor-avatar-stage"
        data-ex-avatar-stage={shape === "open" ? "" : undefined}
        aria-hidden={decorative ? true : undefined}
      >
        <PortraitStage
          src={resolved.src}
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

/** null means no credible activity, including unknown, failure and lifecycle transitions. */
export function neighborActivity(
  presence: BotPresenceSummary | null | undefined,
  scope: "main" | "neighbor" = "main",
): PortraitActivity | null {
  if (presence?.bot.lifecycle !== "active") return null;
  const main = presence.mainConversation;
  if (main.state === "unknown" || main.state === "invalidated" || main.state === "failed") {
    return null;
  }
  if (main.state === "waiting") return "waiting";
  if (main.state === "active") return main.isRunning ? "thinking" : "waiting";
  if (scope === "neighbor") {
    if (presence.dimensions.pendingAttention.hasPending) return "waiting";
    if (presence.dimensions.backgroundWork.runningCount > 0) return "working";
    if (presence.dimensions.backgroundWork.hasFailure) return null;
  }
  // Unread and new outcomes are attention markers, not evidence of current activity.
  return "idle";
}

/** Scope the quiet shell to the current Main binding, never another Host or a Fork. */
export function useMainBotPresence(
  environmentId: EnvironmentId | null,
  domainState: DomainProjectionState,
  botId: BotId | null,
  ready: boolean,
): BotPresenceSummary | null {
  const binding = botId === null ? null : selectMainBindingForBot(domainState, botId);
  const threads = useQuietThreadShells(
    environmentId !== null && binding && ready
      ? { environmentId, threadIds: [binding.threadId] }
      : null,
  );
  if (!ready || botId === null || environmentId === null) return null;
  const thread = threads.find(
    (shell) => shell.environmentId === environmentId && shell.id === binding?.threadId,
  );
  return (
    selectBotPresence({
      domainState,
      botId,
      threads: thread ? [thread] : [],
      attentionItems: [],
    }) ?? null
  );
}
