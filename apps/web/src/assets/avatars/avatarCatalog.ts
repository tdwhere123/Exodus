import {
  isBuiltInBotPortraitId,
  isPaintedBotPortraitId,
  parseBotLook,
  type BuiltInBotPortraitId,
} from "@exodus/contracts/bot";

import xiHeadshot from "./painted/atlas/xi-poster.webp";
import noahHeadshot from "./painted/atlas/noah-poster.webp";
import miraHeadshot from "./painted/atlas/mira-poster.webp";
import finnHeadshot from "./painted/atlas/finn-poster.webp";
import renHeadshot from "./painted/atlas/ren-poster.webp";
import adaHeadshot from "./painted/atlas/ada-poster.webp";
import arunHeadshot from "./painted/atlas/arun-poster.webp";
import claraHeadshot from "./painted/atlas/clara-poster.webp";
import lanHeadshot from "./senior/lan-headshot.webp";
import lanHalfBody from "./senior/lan-half-body.webp";
import ellisHeadshot from "./painted/atlas/ellis-poster.webp";
import nilaHeadshot from "./painted/atlas/nila-poster.webp";
import hugoHeadshot from "./senior/hugo-headshot.webp";
import hugoHalfBody from "./senior/hugo-half-body.webp";

const miraHalfBody = miraHeadshot;
const xiHalfBody = xiHeadshot;
const adaHalfBody = adaHeadshot;
const claraHalfBody = claraHeadshot;
const nilaHalfBody = nilaHeadshot;
const noahHalfBody = noahHeadshot;
const finnHalfBody = finnHeadshot;
const renHalfBody = renHeadshot;
const arunHalfBody = arunHeadshot;
const ellisHalfBody = ellisHeadshot;

export type NeighborGeneration = "young" | "middle" | "senior";

export type NeighborAvatarId = BuiltInBotPortraitId;

export interface AvatarVariantMetrics {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly opticalCenter: { readonly x: number; readonly y: number };
}

export interface NeighborAvatarEntry {
  readonly id: NeighborAvatarId;
  readonly slug: string;
  readonly displayName: string;
  readonly generation: NeighborGeneration;
  readonly headshot: AvatarVariantMetrics;
  readonly halfBody: AvatarVariantMetrics;
}

export const NEIGHBOR_AVATARS: readonly NeighborAvatarEntry[] = [
  {
    id: "xi",
    slug: "01-xi",
    displayName: "Xi",
    generation: "young",
    headshot: {
      src: xiHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: xiHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "noah",
    slug: "02-noah",
    displayName: "Noah",
    generation: "young",
    headshot: {
      src: noahHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: noahHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "mira",
    slug: "03-mira",
    displayName: "Mira",
    generation: "young",
    headshot: {
      src: miraHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: miraHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "finn",
    slug: "04-finn",
    displayName: "Finn",
    generation: "young",
    headshot: {
      src: finnHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: finnHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "ren",
    slug: "05-ren",
    displayName: "Theo",
    generation: "middle",
    headshot: {
      src: renHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: renHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "ada",
    slug: "06-ada",
    displayName: "Ada",
    generation: "middle",
    headshot: {
      src: adaHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: adaHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "arun",
    slug: "07-arun",
    displayName: "Arun",
    generation: "middle",
    headshot: {
      src: arunHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: arunHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "clara",
    slug: "08-clara",
    displayName: "Clara",
    generation: "middle",
    headshot: {
      src: claraHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: claraHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "lan",
    slug: "09-lan",
    displayName: "Lan",
    generation: "senior",
    headshot: {
      src: lanHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.472, y: 0.574 },
    },
    halfBody: {
      src: lanHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.489, y: 0.576 },
    },
  },
  {
    id: "ellis",
    slug: "10-ellis",
    displayName: "Ellis",
    generation: "senior",
    headshot: {
      src: ellisHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: ellisHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "nila",
    slug: "11-nila",
    displayName: "Nila",
    generation: "senior",
    headshot: {
      src: nilaHeadshot,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
    halfBody: {
      src: nilaHalfBody,
      width: 192,
      height: 192,
      opticalCenter: { x: 0.5, y: 0.5 },
    },
  },
  {
    id: "hugo",
    slug: "12-hugo",
    displayName: "Hugo",
    generation: "senior",
    headshot: {
      src: hugoHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.487, y: 0.541 },
    },
    halfBody: {
      src: hugoHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.475, y: 0.589 },
    },
  },
];

export const SELECTABLE_NEIGHBOR_AVATARS = NEIGHBOR_AVATARS.filter(({ id }) =>
  isPaintedBotPortraitId(id),
);

const NEIGHBOR_AVATAR_BY_ID = new Map<string, NeighborAvatarEntry>(
  NEIGHBOR_AVATARS.map((entry) => [entry.id, entry]),
);

export function getNeighborAvatarById(id: string): NeighborAvatarEntry | undefined {
  const key = id.trim().toLowerCase();
  if (isBuiltInBotPortraitId(key)) return NEIGHBOR_AVATAR_BY_ID.get(key);
  const look = parseBotLook(key);
  const base = look && NEIGHBOR_AVATAR_BY_ID.get(look.id);
  if (!base) return undefined;
  // Contact, room and worker projections carry a portrait URL. A fragment
  // preserves the look through those projections and the browser still
  // fetches the same cacheable catalog image for the static fallback.
  return {
    ...base,
    headshot: { ...base.headshot, src: base.headshot.src + "#" + key },
    halfBody: { ...base.halfBody, src: base.halfBody.src + "#" + key },
  };
}
