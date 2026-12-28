import {
  isBuiltInBotPortraitId,
  parseBotLook,
  type BuiltInBotPortraitId,
} from "@exodus/contracts/bot";

import xiHeadshot from "./young/xi-headshot.webp";
import xiHalfBody from "./young/xi-half-body.webp";
import noahHeadshot from "./young/noah-headshot.webp";
import noahHalfBody from "./young/noah-half-body.webp";
import miraHeadshot from "./young/mira-headshot.webp";
import miraHalfBody from "./young/mira-half-body.webp";
import finnHeadshot from "./young/finn-headshot.webp";
import finnHalfBody from "./young/finn-half-body.webp";
import renHeadshot from "./middle/ren-headshot.webp";
import renHalfBody from "./middle/ren-half-body.webp";
import adaHeadshot from "./middle/ada-headshot.webp";
import adaHalfBody from "./middle/ada-half-body.webp";
import arunHeadshot from "./middle/arun-headshot.webp";
import arunHalfBody from "./middle/arun-half-body.webp";
import claraHeadshot from "./middle/clara-headshot.webp";
import claraHalfBody from "./middle/clara-half-body.webp";
import lanHeadshot from "./senior/lan-headshot.webp";
import lanHalfBody from "./senior/lan-half-body.webp";
import ellisHeadshot from "./senior/ellis-headshot.webp";
import ellisHalfBody from "./senior/ellis-half-body.webp";
import nilaHeadshot from "./senior/nila-headshot.webp";
import nilaHalfBody from "./senior/nila-half-body.webp";
import hugoHeadshot from "./senior/hugo-headshot.webp";
import hugoHalfBody from "./senior/hugo-half-body.webp";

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
      width: 244,
      height: 244,
      opticalCenter: { x: 0.471, y: 0.583 },
    },
    halfBody: {
      src: xiHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.467, y: 0.585 },
    },
  },
  {
    id: "noah",
    slug: "02-noah",
    displayName: "Noah",
    generation: "young",
    headshot: {
      src: noahHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.444, y: 0.568 },
    },
    halfBody: {
      src: noahHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.466, y: 0.581 },
    },
  },
  {
    id: "mira",
    slug: "03-mira",
    displayName: "Mira",
    generation: "young",
    headshot: {
      src: miraHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.448, y: 0.571 },
    },
    halfBody: {
      src: miraHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.466, y: 0.589 },
    },
  },
  {
    id: "finn",
    slug: "04-finn",
    displayName: "Finn",
    generation: "young",
    headshot: {
      src: finnHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.474, y: 0.526 },
    },
    halfBody: {
      src: finnHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.486, y: 0.592 },
    },
  },
  {
    id: "ren",
    slug: "05-ren",
    displayName: "Theo",
    generation: "middle",
    headshot: {
      src: renHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.452, y: 0.536 },
    },
    halfBody: {
      src: renHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.479, y: 0.599 },
    },
  },
  {
    id: "ada",
    slug: "06-ada",
    displayName: "Ada",
    generation: "middle",
    headshot: {
      src: adaHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.469, y: 0.547 },
    },
    halfBody: {
      src: adaHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.506, y: 0.55 },
    },
  },
  {
    id: "arun",
    slug: "07-arun",
    displayName: "Arun",
    generation: "middle",
    headshot: {
      src: arunHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.496, y: 0.572 },
    },
    halfBody: {
      src: arunHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.499, y: 0.601 },
    },
  },
  {
    id: "clara",
    slug: "08-clara",
    displayName: "Clara",
    generation: "middle",
    headshot: {
      src: claraHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.444, y: 0.551 },
    },
    halfBody: {
      src: claraHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.471, y: 0.552 },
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
      width: 244,
      height: 244,
      opticalCenter: { x: 0.484, y: 0.551 },
    },
    halfBody: {
      src: ellisHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.487, y: 0.599 },
    },
  },
  {
    id: "nila",
    slug: "11-nila",
    displayName: "Nila",
    generation: "senior",
    headshot: {
      src: nilaHeadshot,
      width: 244,
      height: 244,
      opticalCenter: { x: 0.445, y: 0.58 },
    },
    halfBody: {
      src: nilaHalfBody,
      width: 320,
      height: 400,
      opticalCenter: { x: 0.482, y: 0.585 },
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
