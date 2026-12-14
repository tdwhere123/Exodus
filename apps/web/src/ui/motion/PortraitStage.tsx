import { useState, type CSSProperties } from "react";

import { describePortraitDirection } from "~/assets/avatars/portraitDirection";

import { cn } from "../cn";
import { UserCircle } from "../icons";
import { PortraitEye } from "./PortraitEye";
import "./motion.css";

export interface PortraitOpticalCenter {
  readonly x: number;
  readonly y: number;
}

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
  readonly gesture?: boolean;
  readonly className?: string;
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
  gesture = false,
  className,
}: PortraitStageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [loadedArt, setLoadedArt] = useState<string | null>(null);

  const normalizedSrc = src?.trim() || null;
  const resolvedHeight = height ?? size ?? (variant === "half-body" ? 152 : 38);
  const resolvedWidth =
    width ?? size ?? (variant === "half-body" ? Math.round(resolvedHeight * 0.85) : resolvedHeight);
  const resolvedCenter = opticalCenter ?? DEFAULT_OPTICAL_CENTER[variant];
  const showFallback = !normalizedSrc || failedSrc === normalizedSrc;
  const art = showFallback ? undefined : describePortraitDirection(normalizedSrc);
  const expressive = art !== undefined && gesture && resolvedHeight >= 50;
  const hasEyeLayer = art !== undefined && (expressive || art.eye[4] === true);
  const objectPosition = formatOpticalPosition(resolvedCenter);
  const [positionX, positionY] = objectPosition.split(" ").map((axis) => parseFloat(axis) / 100);
  const initial = resolvePortraitFallbackInitial(fallbackLabel);
  const iconSize = Math.max(16, Math.round(Math.min(resolvedWidth, resolvedHeight) * 0.56));
  const initialFontSize = Math.max(12, Math.round(Math.min(resolvedWidth, resolvedHeight) * 0.4));
  const image = showFallback ? null : (
    <img
      key={normalizedSrc}
      src={normalizedSrc}
      alt={alt}
      draggable={false}
      decoding="async"
      data-slot="portrait-stage-image"
      style={{ objectPosition }}
      ref={
        hasEyeLayer
          ? (node) => {
              // A regular avatar can become the prominent avatar after its image was cached.
              if (node?.complete && node.naturalWidth > 0) setLoadedArt(normalizedSrc);
            }
          : undefined
      }
      onLoad={hasEyeLayer ? () => setLoadedArt(normalizedSrc) : undefined}
      onError={() => setFailedSrc(normalizedSrc)}
    />
  );

  return (
    <span
      data-slot="portrait-stage"
      data-variant={variant}
      data-shape={shape}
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
      {showFallback ? (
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
      ) : art ? (
        <span
          data-slot="portrait-stage-paint"
          data-compact={variant === "headshot" && resolvedHeight <= 40 ? "" : undefined}
          style={
            {
              "--portrait-art-ratio": art.width / art.height,
              "--portrait-art-position-x": positionX,
              "--portrait-art-position-y": positionY,
            } as CSSProperties
          }
        >
          {image}
          {hasEyeLayer && loadedArt === normalizedSrc && (
            <PortraitEye key={normalizedSrc} profile={art} animated={expressive} />
          )}
        </span>
      ) : (
        image
      )}
    </span>
  );
}
