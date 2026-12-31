import { normalizeBotLook, type BotLook } from "@exodus/contracts/bot";
import rawManifest from "./atlas/manifest.json";

export type Point = readonly [number, number];
interface Pose {
  readonly hair: number;
  readonly outfit: number;
  readonly eyes: readonly [Point, Point];
  readonly skin?: readonly [number, number, number];
  readonly hairPigment?: readonly [number, number, number];
  readonly clothPigment?: readonly [number, number, number];
  readonly ear: Point | null;
  readonly clip: Point | null;
  readonly tie?: Point | null;
}
interface Accessory {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface Character {
  readonly hairCount: number;
  readonly defaultOutfit: number;
  readonly image: string;
  readonly mask: string;
  readonly poster: string;
  readonly poses: readonly Pose[];
}
interface PortraitManifest {
  readonly logicalSize: number;
  readonly tileSize: number;
  readonly maskSize: number;
  readonly columns: number;
  readonly characters: Readonly<Record<string, Character>>;
  readonly accessories: Readonly<Record<"clips" | "earrings" | "glasses", readonly Accessory[]>>;
}
export const portraitManifest = rawManifest as unknown as PortraitManifest;
const artwork = import.meta.glob<string>("./atlas/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
function url(file: string) {
  return artwork["./atlas/" + file];
}
export interface PaintedPortraitPack {
  readonly key: string;
  readonly id: string;
  readonly appearance: BotLook;
  readonly pose: Pose;
  readonly hairCount: number;
  readonly defaultPose: boolean;
  readonly customized: boolean;
  readonly poster: string;
  readonly artSrc: string;
  readonly maskSrc: string;
  readonly accessorySrc: string;
  readonly canTie: boolean;
}
const catalog = new Map<string, PaintedPortraitPack>();

/** All geometric combinations are actual authored plates, never a substituted look. */
export function resolvePaintedPortrait(look: BotLook | undefined): PaintedPortraitPack | undefined {
  if (!look) return;
  const c = portraitManifest.characters[look.id];
  if (!c) return;
  const appearance = normalizeBotLook(look);
  const hair = appearance.hair;
  const outfit = appearance.outfit - 19;
  const pose = c.poses[hair * portraitManifest.columns + outfit];
  if (!pose || pose.hair !== hair || pose.outfit !== outfit) return;
  const poster = url(c.poster);
  const artSrc = url(c.image);
  const maskSrc = url(c.mask);
  const accessorySrc = url("accessories.webp");
  if (!poster || !artSrc || !maskSrc || !accessorySrc) return;
  const key = JSON.stringify(appearance);
  const cached = catalog.get(key);
  if (cached) return cached;
  const pack: PaintedPortraitPack = {
    key,
    id: appearance.id,
    appearance,
    pose,
    hairCount: c.hairCount,
    defaultPose: hair === 0 && outfit === c.defaultOutfit,
    customized: Boolean(
      appearance.skin ||
      appearance.hairColor ||
      appearance.color ||
      appearance.accessories ||
      appearance.ear ||
      appearance.hat,
    ),
    poster,
    artSrc,
    maskSrc,
    accessorySrc,
    canTie: Boolean(pose.tie),
  };
  catalog.set(key, pack);
  if (catalog.size > 128) catalog.delete(catalog.keys().next().value!);
  return pack;
}
