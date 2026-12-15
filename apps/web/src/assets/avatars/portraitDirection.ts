import { NEIGHBOR_AVATARS, type NeighborAvatarId } from "./avatarCatalog";
import { poses } from "./portraitPoses";

type EyePoint = readonly [
  x: number,
  y: number,
  angle: number,
  skin: string,
  /** The watercolor already draws a closed eyelid here, rather than a pupil. */
  inkLid?: true,
];

type GestureBeat = readonly [time: number, aperture: number, x?: number, y?: number];

interface Direction {
  readonly headshot: EyePoint;
  readonly halfBody: EyePoint;
  readonly duration: number;
  readonly delay: number;
  readonly beats: readonly GestureBeat[];
}

// Registration points in the *trimmed* WebPs, not the original inbox artwork.
// Keep the watercolor silhouette and the natural far eye in the original painting.
const direction = {
  xi: {
    headshot: [136, 80, -36, "#fbad61"],
    halfBody: [144, 93, -35, "#fdb164", true],
    // A quick blink before glancing back up.
    duration: 920,
    delay: 440,
    beats: [
      [0, 1],
      [0.22, 1],
      [0.31, 0.13],
      [0.42, 1],
      [0.65, 1, 2, -2],
      [1, 1],
    ],
  },
  noah: {
    headshot: [101, 76, -28, "#964e22", true],
    halfBody: [134, 87, -29, "#8e4c20", true],
    // Two small, asymmetric smiling squeezes.
    duration: 1040,
    delay: 310,
    beats: [
      [0, 1],
      [0.24, 0.12],
      [0.39, 1],
      [0.6, 0.42],
      [0.77, 1],
      [1, 1],
    ],
  },
  mira: {
    headshot: [137, 73, -30, "#ca6e30"],
    halfBody: [166, 80, -30, "#c96e34"],
    // A quiet side glance with an unbroken gaze.
    duration: 1320,
    delay: 530,
    beats: [
      [0, 1],
      [0.21, 0.91, -2, 1],
      [0.46, 1.04, 2.5, -1],
      [0.7, 1.04, 2.5, -1],
      [1, 1],
    ],
  },
  finn: {
    headshot: [118, 75, -31, "#feb67a"],
    halfBody: [159, 93, -30, "#feb67c"],
    // A bright upward look, then a quick settle.
    duration: 860,
    delay: 230,
    beats: [
      [0, 1],
      [0.24, 1.15, 2.4, -2.6],
      [0.45, 1.15, 2.4, -2.6],
      [0.63, 0.26],
      [0.78, 1],
      [1, 1],
    ],
  },
  ren: {
    headshot: [121, 94, -31, "#ffb066"],
    halfBody: [162, 101, -32, "#fcab60"],
    duration: 1180,
    delay: 540,
    beats: [
      [0, 1],
      [0.26, 0.72, 1, 2],
      [0.57, 0.72, 1, 2],
      [0.85, 1, 1, -1],
      [1, 1],
    ],
  },
  ada: {
    headshot: [144, 98, -31, "#ce762f"],
    halfBody: [174, 112, -29, "#cc7532"],
    duration: 1070,
    delay: 370,
    beats: [
      [0, 1],
      [0.22, 0.17],
      [0.35, 1.12, 2.2, -2],
      [0.58, 1.12, 2.2, -2],
      [0.81, 1, 1, 0],
      [1, 1],
    ],
  },
  arun: {
    headshot: [104, 77, -22, "#e08c46", true],
    halfBody: [152, 75, -24, "#de8946", true],
    duration: 1350,
    delay: 415,
    beats: [
      [0, 1],
      [0.32, 0.53, -1, 0],
      [0.52, 0.15, -1, 0],
      [0.74, 0.86, 1, -1.3],
      [1, 1],
    ],
  },
  clara: {
    headshot: [146, 95, -31, "#feb482"],
    halfBody: [169, 108, -27, "#feb27e"],
    duration: 1110,
    delay: 380,
    beats: [
      [0, 1],
      [0.29, 1.04, -2.2, 0.4],
      [0.48, 0.45, -1, 0],
      [0.64, 0.97, 1.6, -1.2],
      [1, 1],
    ],
  },
  lan: {
    headshot: [146, 82, -23, "#fdaa60", true],
    halfBody: [155, 80, -21, "#fba95e", true],
    duration: 1550,
    delay: 480,
    beats: [
      [0, 1],
      [0.26, 0.92, -1.4, 1],
      [0.45, 0.16, -1, 0],
      [0.55, 0.16, -1, 0],
      [0.8, 1.03, 1.4, -0.5],
      [1, 1],
    ],
  },
  ellis: {
    headshot: [112, 75, -22, "#a85a27", true],
    halfBody: [170, 77, -23, "#9e5927", true],
    duration: 1400,
    delay: 290,
    beats: [
      [0, 1],
      [0.26, 0.67, 0.8, 0],
      [0.51, 0.28, 1.6, 0],
      [0.66, 0.5, 1.6, 0],
      [0.86, 1, 1.3, 0],
      [1, 1],
    ],
  },
  nila: {
    headshot: [140, 103, -28, "#e5893b"],
    halfBody: [176, 115, -26, "#e68c42"],
    duration: 1280,
    delay: 330,
    beats: [
      [0, 1],
      [0.28, 1.09, 2.8, -1.5],
      [0.51, 0.76, 0, 1.6],
      [0.74, 1, -1.3, 0],
      [1, 1],
    ],
  },
  hugo: {
    headshot: [125, 76, -24, "#fead6f"],
    halfBody: [166, 78, -24, "#fdb16f"],
    duration: 1160,
    delay: 275,
    beats: [
      [0, 1],
      [0.26, 0.81, -2, 1],
      [0.46, 1.11, 2.5, -2.3],
      [0.65, 0.19, 1, 0],
      [0.84, 1, 0, -0.9],
      [1, 1],
    ],
  },
} satisfies Record<NeighborAvatarId, Direction>;

interface PortraitDirection {
  readonly id: NeighborAvatarId;
  readonly width: number;
  readonly height: number;
  readonly eye: EyePoint;
  readonly ink: string;
  readonly duration: number;
  readonly delay: number;
  readonly beats: readonly GestureBeat[];
}

const bySource = new Map<string, PortraitDirection>();
for (const portrait of NEIGHBOR_AVATARS) {
  const profile = direction[portrait.id];
  for (const variant of ["headshot", "halfBody"] as const) {
    const { src, width, height } = portrait[variant];
    bySource.set(src, {
      id: portrait.id,
      width,
      height,
      eye: profile[variant],
      // Pigment inside the watercolor, kept independent of shell themes.
      ink: "#34251e",
      duration: profile.duration,
      delay: profile.delay,
      beats: profile.beats,
    });
  }
}

// Register the three approved 273 × 390 paintings in their own coordinates.
// The eye in the old half-body crop is not at the same point as these originals.
if (poses.mira) {
  const { read, work, rest } = poses.mira;
  for (const [src, eye] of [
    [read, [159, 103, 18, "#cb7137"]],
    [work, [159, 104, 18, "#ca7036"]],
    [rest, [164, 94, 3, "#c86b30"]],
  ] as const) {
    bySource.set(src, {
      ...direction.mira,
      id: "mira",
      width: 273,
      height: 390,
      eye,
      ink: "#39241b",
    });
  }
}

export function describePortraitDirection(src: string | null): PortraitDirection | undefined {
  return src ? bySource.get(src) : undefined;
}
