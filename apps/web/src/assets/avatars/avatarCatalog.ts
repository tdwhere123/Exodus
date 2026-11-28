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

export type NeighborAvatarId =
  | "xi"
  | "noah"
  | "mira"
  | "finn"
  | "ren"
  | "ada"
  | "arun"
  | "clara"
  | "lan"
  | "ellis"
  | "nila"
  | "hugo";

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
      width: 199,
      height: 256,
      opticalCenter: { x: 0.521, y: 0.477 },
    },
    halfBody: {
      src: xiHalfBody,
      width: 276,
      height: 443,
      opticalCenter: { x: 0.456, y: 0.537 },
    },
  },
  {
    id: "noah",
    slug: "02-noah",
    displayName: "Noah",
    generation: "young",
    headshot: {
      src: noahHeadshot,
      width: 180,
      height: 256,
      opticalCenter: { x: 0.509, y: 0.499 },
    },
    halfBody: {
      src: noahHalfBody,
      width: 321,
      height: 454,
      opticalCenter: { x: 0.455, y: 0.593 },
    },
  },
  {
    id: "mira",
    slug: "03-mira",
    displayName: "Mira",
    generation: "young",
    headshot: {
      src: miraHeadshot,
      width: 215,
      height: 256,
      opticalCenter: { x: 0.486, y: 0.496 },
    },
    halfBody: {
      src: miraHalfBody,
      width: 316,
      height: 451,
      opticalCenter: { x: 0.461, y: 0.572 },
    },
  },
  {
    id: "finn",
    slug: "04-finn",
    displayName: "Finn",
    generation: "young",
    headshot: {
      src: finnHeadshot,
      width: 186,
      height: 256,
      opticalCenter: { x: 0.523, y: 0.483 },
    },
    halfBody: {
      src: finnHalfBody,
      width: 301,
      height: 477,
      opticalCenter: { x: 0.489, y: 0.579 },
    },
  },
  {
    id: "ren",
    slug: "05-ren",
    displayName: "Ren",
    generation: "middle",
    headshot: {
      src: renHeadshot,
      width: 194,
      height: 256,
      opticalCenter: { x: 0.512, y: 0.481 },
    },
    halfBody: {
      src: renHalfBody,
      width: 287,
      height: 467,
      opticalCenter: { x: 0.486, y: 0.582 },
    },
  },
  {
    id: "ada",
    slug: "06-ada",
    displayName: "Ada",
    generation: "middle",
    headshot: {
      src: adaHeadshot,
      width: 228,
      height: 256,
      opticalCenter: { x: 0.508, y: 0.488 },
    },
    halfBody: {
      src: adaHalfBody,
      width: 315,
      height: 462,
      opticalCenter: { x: 0.489, y: 0.547 },
    },
  },
  {
    id: "arun",
    slug: "07-arun",
    displayName: "Arun",
    generation: "middle",
    headshot: {
      src: arunHeadshot,
      width: 202,
      height: 256,
      opticalCenter: { x: 0.487, y: 0.49 },
    },
    halfBody: {
      src: arunHalfBody,
      width: 313,
      height: 436,
      opticalCenter: { x: 0.493, y: 0.586 },
    },
  },
  {
    id: "clara",
    slug: "08-clara",
    displayName: "Clara",
    generation: "middle",
    headshot: {
      src: claraHeadshot,
      width: 236,
      height: 256,
      opticalCenter: { x: 0.499, y: 0.493 },
    },
    halfBody: {
      src: claraHalfBody,
      width: 304,
      height: 455,
      opticalCenter: { x: 0.494, y: 0.555 },
    },
  },
  {
    id: "lan",
    slug: "09-lan",
    displayName: "Lan",
    generation: "senior",
    headshot: {
      src: lanHeadshot,
      width: 226,
      height: 256,
      opticalCenter: { x: 0.508, y: 0.499 },
    },
    halfBody: {
      src: lanHalfBody,
      width: 275,
      height: 436,
      opticalCenter: { x: 0.485, y: 0.543 },
    },
  },
  {
    id: "ellis",
    slug: "10-ellis",
    displayName: "Ellis",
    generation: "senior",
    headshot: {
      src: ellisHeadshot,
      width: 187,
      height: 256,
      opticalCenter: { x: 0.494, y: 0.498 },
    },
    halfBody: {
      src: ellisHalfBody,
      width: 322,
      height: 452,
      opticalCenter: { x: 0.489, y: 0.593 },
    },
  },
  {
    id: "nila",
    slug: "11-nila",
    displayName: "Nila",
    generation: "senior",
    headshot: {
      src: nilaHeadshot,
      width: 198,
      height: 256,
      opticalCenter: { x: 0.509, y: 0.483 },
    },
    halfBody: {
      src: nilaHalfBody,
      width: 324,
      height: 464,
      opticalCenter: { x: 0.476, y: 0.573 },
    },
  },
  {
    id: "hugo",
    slug: "12-hugo",
    displayName: "Hugo",
    generation: "senior",
    headshot: {
      src: hugoHeadshot,
      width: 204,
      height: 256,
      opticalCenter: { x: 0.522, y: 0.479 },
    },
    halfBody: {
      src: hugoHalfBody,
      width: 295,
      height: 445,
      opticalCenter: { x: 0.502, y: 0.583 },
    },
  },
];

const NEIGHBOR_AVATAR_BY_ID = new Map<string, NeighborAvatarEntry>(
  NEIGHBOR_AVATARS.map((entry) => [entry.id, entry]),
);

export function getNeighborAvatarById(id: string): NeighborAvatarEntry | undefined {
  return NEIGHBOR_AVATAR_BY_ID.get(id);
}
