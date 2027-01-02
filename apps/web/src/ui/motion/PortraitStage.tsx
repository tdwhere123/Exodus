import { useState, type CSSProperties } from "react";

import { resolvePaintedPortrait } from "~/assets/avatars/painted/portraitFramePack";
import { PaintedPortrait } from "./PaintedPortrait";

import { resolveBotPortrait } from "~/assets/avatars/portraitMedia";

import { cn } from "../cn";
import { UserCircle } from "../icons";
import { useExodusReducedMotion } from "./motionTokens";
import "./motion.css";

export interface PortraitOpticalCenter {
  readonly x: number;
  readonly y: number;
}

export type PortraitActivity =
  | "static"
  | "idle"
  | "listening"
  | "thinking"
  | "reading"
  | "working"
  | "waiting"
  | "replying"
  | "speaking"
  | "resting";

export type PortraitGaze = "center" | "left" | "right" | "up" | "down";
export type PortraitReaction = "none" | "ack" | "warm" | "curious" | "done";
export type PortraitSurface = "rail" | "island" | "card" | "welcome" | "room" | "picker";

export interface PortraitVideoClip {
  readonly webm?: string | undefined;
  readonly mp4?: string | undefined;
  readonly animatedImage?: string | undefined;
  readonly loop?: boolean | undefined;
}

/**
 * Multi-format portrait pack contract supporting static portraits, state-keyed
 * WebM/MP4/animated-WebP loops, and future Rive `.riv` state-machine packs.
 */
export type PortraitMediaPack =
  | {
      readonly kind: "static";
      readonly posterSrc: string;
      readonly activitySrc?: Readonly<Partial<Record<PortraitActivity, string>>> | undefined;
    }
  | {
      readonly kind: "video-loop";
      readonly posterSrc: string;
      readonly clips: Readonly<Partial<Record<PortraitActivity, PortraitVideoClip>>>;
    }
  | {
      readonly kind: "rive";
      readonly src: string;
      readonly stateMachine: string;
      readonly posterSrc: string;
    };

export interface PortraitStageProps {
  readonly src?: string | null;
  readonly alt?: string;
  readonly variant?: "headshot" | "half-body";
  readonly size?: number;
  readonly height?: number;
  readonly width?: number;
  readonly opticalCenter?: PortraitOpticalCenter;
  readonly fallbackLabel?: string;
  readonly shape?: "open" | "soft-round";
  readonly gesture?: boolean | "interactive";
  readonly activity?: PortraitActivity | undefined;
  readonly gaze?: PortraitGaze | undefined;
  readonly reaction?: PortraitReaction | undefined;
  readonly surface?: PortraitSurface | undefined;
  readonly mediaPack?: PortraitMediaPack | null | undefined;
  readonly className?: string;
}

export interface ResolvedPortraitMedia {
  readonly packKind: PortraitMediaPack["kind"];
  readonly imageSrc: string | null;
  readonly videoClip: PortraitVideoClip | null;
  readonly posterSrc: string | null;
  readonly rive?: { readonly src: string; readonly stateMachine: string } | undefined;
}

export function resolvePortraitMedia({
  src,
  mediaPack,
  activity,
  reducedMotion,
}: {
  readonly src?: string | null | undefined;
  readonly mediaPack?: PortraitMediaPack | null | undefined;
  readonly activity: PortraitActivity;
  readonly reducedMotion: boolean;
}): ResolvedPortraitMedia {
  const fallbackSrc = src?.trim() || null;
  if (!mediaPack) {
    return { packKind: "static", imageSrc: fallbackSrc, videoClip: null, posterSrc: fallbackSrc };
  }
  const posterSrc = mediaPack.posterSrc.trim() || fallbackSrc;
  if (mediaPack.kind === "static") {
    const stateSrc = mediaPack.activitySrc?.[activity]?.trim();
    return {
      packKind: "static",
      imageSrc: stateSrc || posterSrc,
      videoClip: null,
      posterSrc,
    };
  }
  if (mediaPack.kind === "rive") {
    return {
      packKind: "rive",
      imageSrc: posterSrc,
      videoClip: null,
      posterSrc,
      rive: { src: mediaPack.src, stateMachine: mediaPack.stateMachine },
    };
  }
  const clip = reducedMotion ? undefined : (mediaPack.clips[activity] ?? mediaPack.clips.idle);
  if (clip?.webm || clip?.mp4) {
    return { packKind: "video-loop", imageSrc: posterSrc, videoClip: clip, posterSrc };
  }
  if (clip?.animatedImage) {
    return {
      packKind: "video-loop",
      imageSrc: clip.animatedImage.trim() || posterSrc,
      videoClip: null,
      posterSrc,
    };
  }
  return { packKind: "video-loop", imageSrc: posterSrc, videoClip: null, posterSrc };
}

const DEFAULT_OPTICAL_CENTER: Readonly<Record<"headshot" | "half-body", PortraitOpticalCenter>> = {
  headshot: { x: 50, y: 100 },
  "half-body": { x: 50, y: 18 },
};

const preloadedPortraitUrls = new Set<string>();

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(100, Math.max(0, value));
}

export function formatOpticalPosition(center: PortraitOpticalCenter): string {
  const isNormalizedFraction = center.x >= 0 && center.y >= 0 && Math.max(center.x, center.y) <= 1;
  const x = clampPercent(isNormalizedFraction ? center.x * 100 : center.x);
  const y = clampPercent(isNormalizedFraction ? center.y * 100 : center.y);
  return `${Number(x.toFixed(1))}% ${Number(y.toFixed(1))}%`;
}

export function resolvePortraitFallbackInitial(label?: string): string | null {
  const trimmed = label?.trim();
  if (!trimmed) return null;
  const first = Array.from(trimmed)[0];
  return first ? first.toUpperCase() : null;
}

export function preloadPortraitImages(srcs: readonly string[]): void {
  if (typeof Image === "undefined") return;
  for (const raw of srcs) {
    const url = raw.trim();
    if (!url || preloadedPortraitUrls.has(url)) continue;
    preloadedPortraitUrls.add(url);
    const image = new Image();
    image.decoding = "async";
    image.src = url;
  }
}

export function PortraitStage({
  src,
  alt = "",
  variant = "headshot",
  size,
  height,
  width,
  opticalCenter,
  fallbackLabel,
  shape = "open",
  gesture,
  activity = "idle",
  gaze = "center",
  reaction = "none",
  surface,
  mediaPack,
  className,
}: PortraitStageProps) {
  const reducedMotion = useExodusReducedMotion() === true;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [failedVideoKey, setFailedVideoKey] = useState<string | null>(null);

  const media = resolvePortraitMedia({
    src,
    mediaPack,
    activity,
    reducedMotion: reducedMotion || activity === "static",
  });
  const art = mediaPack ? undefined : resolveBotPortrait(media.imageSrc, variant);
  const painted = resolvePaintedPortrait(art?.look);
  const normalizedSrc = painted?.poster ?? art?.src ?? media.imageSrc;
  const videoKey = media.videoClip
    ? `${media.videoClip.webm ?? ""}|${media.videoClip.mp4 ?? ""}`
    : null;
  const activeVideoClip = videoKey && failedVideoKey !== videoKey ? media.videoClip : null;
  const resolvedHeight = height ?? size ?? (variant === "half-body" ? 152 : 38);
  const resolvedWidth =
    width ??
    size ??
    (variant === "half-body" && !painted ? Math.round(resolvedHeight * 0.85) : resolvedHeight);
  const resolvedCenter = opticalCenter ?? DEFAULT_OPTICAL_CENTER[variant];
  const paintedMotion =
    !reducedMotion && activity !== "static" && painted
      ? surface === "welcome" ||
        ((surface === "island" || surface === "picker") && gesture === "interactive")
        ? "full"
        : (surface === "island" || surface === "card") && gesture === true
          ? "micro"
          : undefined
      : undefined;
  const showFallback = !activeVideoClip && (!normalizedSrc || failedSrc === normalizedSrc);
  const objectPosition = formatOpticalPosition(resolvedCenter);
  const initial = resolvePortraitFallbackInitial(fallbackLabel);
  const iconSize = Math.max(16, Math.round(Math.min(resolvedWidth, resolvedHeight) * 0.56));
  const initialFontSize = Math.max(12, Math.round(Math.min(resolvedWidth, resolvedHeight) * 0.4));
  const videoElement = activeVideoClip ? (
    <video
      key={videoKey}
      autoPlay
      muted
      playsInline
      loop={activeVideoClip.loop !== false}
      poster={media.posterSrc ?? undefined}
      aria-label={alt || undefined}
      aria-hidden={alt ? undefined : true}
      data-slot="portrait-stage-video"
      style={{ objectPosition }}
      onError={() => setFailedVideoKey(videoKey)}
    >
      {activeVideoClip.webm && <source src={activeVideoClip.webm} type="video/webm" />}
      {activeVideoClip.mp4 && <source src={activeVideoClip.mp4} type="video/mp4" />}
    </video>
  ) : null;
  const image =
    showFallback || activeVideoClip || !normalizedSrc ? null : (
      <img
        key={normalizedSrc}
        src={normalizedSrc}
        alt={alt}
        draggable={false}
        decoding="async"
        data-slot="portrait-stage-image"
        style={{ objectPosition }}
        onError={() => setFailedSrc(normalizedSrc)}
      />
    );

  return (
    <span
      data-slot="portrait-stage"
      data-variant={variant}
      data-shape={shape}
      data-portrait-activity={activity}
      data-portrait-gaze={gaze !== "center" ? gaze : undefined}
      data-portrait-reaction={reaction !== "none" ? reaction : undefined}
      data-portrait-surface={surface}
      data-portrait-pack={painted ? "painted-static" : media.packKind}
      data-painted-motion={paintedMotion}
      data-rive-src={media.rive?.src}
      data-rive-machine={media.rive?.stateMachine}
      data-fallback={showFallback ? "" : undefined}
      className={cn(className)}
      style={
        {
          width: resolvedWidth,
          height: resolvedHeight,
          "--portrait-inset": `${Math.min(resolvedWidth, resolvedHeight) * 0.08}px`,
        } as CSSProperties
      }
    >
      {painted ? (
        <PaintedPortrait
          pack={painted}
          alt={alt}
          size={Math.min(resolvedWidth, resolvedHeight)}
          activity={activity}
          motion={paintedMotion}
        />
      ) : showFallback ? (
        <span
          data-slot="portrait-stage-fallback"
          role={alt ? "img" : undefined}
          aria-label={alt || undefined}
          aria-hidden={alt ? undefined : true}
        >
          {initial ? (
            <span data-slot="portrait-stage-initial" style={{ fontSize: initialFontSize }}>
              {initial}
            </span>
          ) : (
            <UserCircle size={iconSize} weight="light" aria-hidden="true" />
          )}
        </span>
      ) : videoElement ? (
        videoElement
      ) : (
        image
      )}
    </span>
  );
}
