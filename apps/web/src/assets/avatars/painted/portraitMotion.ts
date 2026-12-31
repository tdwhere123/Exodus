import type { PaintedPortraitPack } from "./portraitFramePack";
import rawMotion from "./motion/manifest.json";

export type PaintedMotionState = "idle" | "attention" | "thinking" | "waiting" | "resting";

export interface MotionClip {
  readonly file: string;
  readonly times: readonly number[];
}

interface ActorMotion {
  readonly pools: Readonly<Record<PaintedMotionState, readonly string[]>>;
  readonly clips: Readonly<Record<string, MotionClip>>;
}

interface FittedClip extends MotionClip {
  readonly actor: string;
  readonly hair: number;
  readonly outfit: number;
  readonly state: PaintedMotionState;
  readonly glasses: boolean;
}

export const motionManifest = rawMotion as {
  readonly version: number;
  readonly tileSize: number;
  readonly columns: number;
  readonly actors: Readonly<Record<string, ActorMotion>>;
  readonly fits: readonly FittedClip[];
};

const clipUrls = import.meta.glob<string>("./motion/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

export function motionClipUrl(clip: MotionClip): string | undefined {
  return clipUrls["./motion/" + clip.file];
}

/** The portrait is presentation, not a second source of Bot operational status. */
export function paintedMotionState(activity: string): PaintedMotionState {
  switch (activity) {
    case "listening":
    case "replying":
    case "speaking":
      return "attention";
    case "thinking":
    case "reading":
    case "working":
      return "thinking";
    case "waiting":
      return "waiting";
    case "resting":
      return "resting";
    default:
      return "idle";
  }
}

/** Never silently substitute a hairstyle, garment, pigment, or accessory.
 * Motion with unverified contact geometry falls back to a fitted local eye expression. */
export function resolveMotionClip(
  pack: PaintedPortraitPack,
  state: PaintedMotionState,
  iteration: number,
): MotionClip | undefined {
  const actor = motionManifest.actors[pack.id];
  if (!actor) return;
  if (pack.defaultPose && !pack.customized) {
    const pool = actor.pools[state];
    const id = pool[iteration % pool.length];
    return id ? actor.clips[id] : undefined;
  }
  const look = pack.appearance;
  if (look.skin || look.hairColor || look.color || look.ear || look.hat || look.frames) return;
  return motionManifest.fits.find(
    (fit) =>
      fit.actor === pack.id &&
      fit.hair === pack.pose.hair &&
      fit.outfit === pack.pose.outfit &&
      fit.state === state &&
      fit.glasses === Boolean(look.accessories & 1),
  );
}

export function resolveMotionMicro(pack: PaintedPortraitPack): MotionClip | undefined {
  if (!pack.defaultPose || pack.customized) return;
  return motionManifest.actors[pack.id]?.clips.micro;
}
