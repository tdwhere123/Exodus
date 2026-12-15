import type { NeighborAvatarId } from "./avatarCatalog";
import read from "./mira/read.webp";
import work from "./mira/work.webp";
import rest from "./mira/rest.webp";
import nav24 from "./mira/nav24-1x.webp";
import nav24Double from "./mira/nav24-2x.webp";
import nav24Master from "./mira/nav24-4x.webp";
import nav32 from "./mira/nav32-1x.webp";
import nav32Double from "./mira/nav32-2x.webp";
import nav32Master from "./mira/nav32-4x.webp";
import island from "./mira/island36-1x.webp";
import islandDouble from "./mira/island36-2x.webp";
import islandMaster from "./mira/island36-4x.webp";

export type PortraitPose = "read" | "work" | "rest";

// Illustrations belong to a character and a surface, not an inferred runtime status.
// An unillustrated character always keeps its own catalog painting.
export const poses: Partial<Record<NeighborAvatarId, Record<PortraitPose, string>>> = {
  mira: { read, work, rest },
};

// Each WebP packs three independently sampled transparent frames top to bottom:
// open, half-closed, closed. Never stretch a small screen capture onto a HiDPI display.
const strips = {
  24: { src: nav24, srcSet: `${nav24} 24w, ${nav24Double} 48w, ${nav24Master} 96w` },
  32: { src: nav32, srcSet: `${nav32} 32w, ${nav32Double} 64w, ${nav32Master} 128w` },
  36: { src: island, srcSet: `${island} 36w, ${islandDouble} 72w, ${islandMaster} 144w` },
};

export function portraitBlink(id: NeighborAvatarId, size: number) {
  if (id !== "mira") return undefined;
  return strips[size <= 24 ? 24 : size <= 32 ? 32 : 36];
}
