import type { BotLook } from "@exodus/contracts/bot";

import { performance, type PoseKey } from "./portraitPerformance";

type Ink = CanvasRenderingContext2D;
type Sample = readonly [
  frame: number,
  leftX: number,
  leftY: number,
  rightX: number,
  rightY: number,
  skull: number,
  thorax: number,
];

// Projected from each 640 × 800 Blender camera at 24 fps. The last two channels
// are independent rig poses (0 at rest, 100 at the turn, 200 facing us).
// Theo's references are his original spectacle rims, even during a blink.
const motion: Record<BotLook["id"], readonly [Sample, ...Sample[]]> = {
  ada: [
    [1, 370, 216, 432, 193, 0, 0],
    [11, 370, 208, 431, 183, 0, 0],
    [20, 364, 214, 427, 191, 5, 4],
    [24, 359, 220, 425, 200, 32, 25],
    [30, 351, 230, 426, 216, 90, 90],
    [32, 348, 234, 424, 221, 100, 100],
    [35, 333, 237, 411, 227, 121, 112],
    [40, 300, 237, 384, 233, 171, 151],
    [46, 280, 234, 368, 232, 199, 191],
    [49, 273, 234, 362, 231, 200, 199],
    [56, 280, 235, 369, 234, 200, 200],
    [70, 279, 245, 368, 240, 200, 200],
    [101, 280, 231, 369, 230, 200, 200],
    [120, 280, 236, 369, 236, 200, 200],
  ],
  arun: [
    [1, 322, 176, 387, 132, 0, 0],
    [16, 320, 168, 384, 122, 0, 0],
    [21, 321, 174, 385, 129, 0, 0],
    [25, 316, 182, 382, 137, 9, 7],
    [29, 316, 184, 386, 147, 43, 31],
    [33, 322, 191, 397, 164, 90, 85],
    [34, 324, 193, 399, 168, 97, 96],
    [36, 321, 195, 398, 171, 103, 102],
    [43, 285, 202, 376, 196, 176, 151],
    [47, 271, 203, 366, 203, 198, 180],
    [50, 267, 202, 362, 203, 200, 195],
    [53, 268, 203, 363, 203, 200, 200],
    [58, 274, 204, 369, 204, 200, 200],
    [64, 274, 204, 369, 204, 200, 200],
    [73, 272, 213, 367, 209, 200, 200],
    [85, 274, 205, 369, 202, 200, 200],
    [92, 274, 203, 369, 204, 200, 200],
    [109, 274, 201, 369, 200, 200, 200],
    [120, 274, 205, 369, 205, 200, 200],
  ],
  clara: [
    [1, 394, 310, 446, 322, 0, 0],
    [21, 394, 309, 445, 322, 0, 0],
    [24, 393, 305, 445, 318, 2, 4],
    [26, 387, 300, 441, 313, 9, 15],
    [29, 375, 290, 434, 301, 36, 52],
    [32, 359, 280, 426, 288, 83, 90],
    [33, 354, 277, 423, 284, 95, 97],
    [36, 340, 270, 413, 276, 111, 104],
    [38, 331, 268, 407, 273, 134, 116],
    [42, 307, 264, 392, 265, 176, 151],
    [46, 293, 260, 383, 259, 198, 184],
    [51, 287, 260, 378, 259, 200, 200],
    [55, 292, 263, 382, 263, 200, 200],
    [63, 292, 264, 382, 264, 200, 200],
    [71, 294, 272, 384, 267, 200, 200],
    [77, 296, 265, 386, 261, 200, 200],
    [90, 294, 262, 384, 260, 200, 200],
    [120, 292, 263, 382, 264, 200, 200],
  ],
  ellis: [
    [1, 333, 169, 405, 142, 0, 0],
    [12, 332, 163, 403, 133, 0, 0],
    [17, 330, 173, 402, 143, 1, 1],
    [19, 330, 174, 403, 147, 8, 6],
    [22, 330, 176, 406, 153, 29, 23],
    [29, 324, 190, 411, 177, 92, 92],
    [31, 322, 194, 411, 182, 100, 100],
    [34, 310, 197, 402, 188, 122, 110],
    [39, 278, 201, 378, 198, 179, 152],
    [43, 265, 201, 369, 199, 199, 185],
    [48, 263, 200, 366, 198, 200, 200],
    [61, 267, 201, 371, 201, 200, 200],
    [68, 266, 208, 370, 210, 200, 200],
    [73, 267, 198, 371, 200, 200, 200],
    [80, 267, 206, 371, 205, 200, 200],
    [103, 267, 198, 371, 195, 200, 200],
    [120, 267, 202, 371, 202, 200, 200],
  ],
  finn: [
    [1, 358, 202, 412, 172, 0, 0],
    [7, 357, 195, 411, 164, 0, 0],
    [16, 353, 200, 408, 171, 5, 4],
    [20, 352, 206, 411, 184, 32, 25],
    [26, 353, 219, 419, 210, 90, 90],
    [28, 351, 223, 419, 217, 100, 100],
    [31, 337, 225, 410, 221, 121, 112],
    [36, 308, 224, 390, 223, 171, 152],
    [39, 295, 222, 382, 222, 189, 174],
    [42, 289, 221, 378, 220, 199, 190],
    [46, 282, 220, 371, 219, 200, 200],
    [55, 290, 221, 379, 222, 200, 200],
    [70, 287, 228, 376, 233, 200, 200],
    [101, 290, 217, 379, 217, 200, 200],
    [120, 290, 222, 379, 224, 200, 200],
  ],
  hugo: [
    [1, 354, 174, 426, 140, 0, 0],
    [8, 353, 169, 424, 132, 0, 0],
    [19, 350, 173, 422, 138, 0, 0],
    [23, 350, 172, 423, 139, 5, 6],
    [28, 345, 182, 421, 155, 47, 33],
    [32, 343, 190, 421, 166, 86, 78],
    [34, 342, 192, 422, 170, 98, 97],
    [37, 329, 195, 411, 176, 108, 105],
    [44, 282, 194, 368, 190, 182, 156],
    [48, 274, 187, 362, 188, 199, 186],
    [52, 269, 186, 357, 188, 200, 200],
    [61, 273, 188, 361, 188, 200, 200],
    [69, 276, 201, 364, 198, 200, 200],
    [75, 272, 193, 360, 187, 200, 200],
    [105, 273, 183, 361, 184, 200, 200],
    [120, 273, 189, 361, 189, 200, 200],
  ],
  lan: [
    [1, 373, 191, 448, 163, 0, 0],
    [12, 372, 183, 446, 153, 0, 0],
    [18, 371, 193, 444, 155, 0, 1],
    [20, 370, 198, 444, 162, 5, 4],
    [24, 365, 215, 446, 193, 32, 25],
    [29, 354, 242, 445, 243, 80, 79],
    [31, 350, 247, 443, 256, 97, 97],
    [34, 339, 248, 434, 257, 111, 106],
    [38, 314, 245, 416, 249, 154, 135],
    [41, 296, 243, 402, 246, 178, 159],
    [46, 282, 240, 393, 238, 199, 191],
    [49, 276, 239, 386, 237, 200, 199],
    [56, 283, 240, 394, 240, 200, 200],
    [62, 283, 241, 393, 241, 200, 200],
    [68, 280, 247, 391, 252, 200, 200],
    [100, 283, 236, 394, 235, 200, 200],
    [120, 283, 241, 394, 242, 200, 200],
  ],
  mira: [
    [1, 403, 296, 467, 313, 0, 0],
    [13, 400, 300, 464, 319, 0, 0],
    [24, 400, 281, 465, 297, 5, 4],
    [28, 388, 262, 457, 269, 32, 25],
    [33, 362, 235, 434, 226, 80, 79],
    [35, 353, 230, 425, 215, 97, 97],
    [38, 339, 230, 413, 215, 111, 106],
    [42, 305, 233, 389, 225, 154, 135],
    [45, 283, 230, 373, 226, 178, 159],
    [50, 266, 230, 361, 227, 199, 192],
    [53, 261, 230, 356, 228, 200, 200],
    [59, 267, 231, 361, 230, 200, 200],
    [70, 265, 242, 360, 236, 200, 200],
    [101, 266, 227, 361, 226, 200, 200],
    [120, 266, 232, 361, 232, 200, 200],
  ],
  nila: [
    [1, 372, 230, 427, 208, 0, 0],
    [10, 371, 223, 426, 199, 0, 0],
    [15, 372, 228, 427, 205, 0, 0],
    [21, 364, 235, 421, 216, 19, 7],
    [24, 358, 241, 418, 226, 40, 25],
    [29, 348, 255, 411, 250, 90, 79],
    [31, 348, 259, 412, 255, 99, 97],
    [33, 342, 262, 407, 259, 103, 102],
    [40, 281, 275, 356, 274, 179, 151],
    [42, 270, 276, 347, 275, 192, 167],
    [45, 262, 274, 340, 272, 200, 186],
    [50, 259, 274, 337, 272, 200, 200],
    [56, 264, 274, 343, 274, 200, 200],
    [61, 264, 274, 342, 274, 200, 200],
    [71, 262, 281, 340, 285, 200, 200],
    [100, 264, 270, 342, 269, 200, 200],
    [120, 264, 275, 342, 275, 200, 200],
  ],
  noah: [
    [1, 322, 194, 386, 147, 0, 0],
    [12, 321, 187, 383, 138, 0, 0],
    [18, 319, 196, 382, 146, 2, 2],
    [20, 316, 199, 380, 151, 9, 7],
    [24, 308, 202, 378, 161, 43, 31],
    [27, 303, 206, 381, 172, 80, 70],
    [29, 303, 211, 384, 180, 97, 96],
    [32, 296, 212, 380, 185, 110, 106],
    [38, 275, 209, 372, 203, 176, 151],
    [42, 266, 208, 366, 206, 198, 180],
    [45, 261, 208, 363, 205, 200, 195],
    [48, 262, 208, 364, 206, 200, 200],
    [52, 268, 208, 369, 208, 200, 200],
    [61, 268, 208, 370, 208, 200, 200],
    [70, 266, 215, 368, 220, 200, 200],
    [80, 269, 209, 370, 211, 200, 200],
    [100, 268, 204, 370, 204, 200, 200],
    [120, 268, 208, 370, 209, 200, 200],
  ],
  ren: [
    [1, 329, 199, 402, 173, 0, 0],
    [13, 329, 193, 401, 167, 0, 0],
    [17, 329, 196, 402, 171, 0, 0],
    [19, 328, 198, 402, 174, 5, 6],
    [21, 326, 203, 402, 180, 21, 23],
    [25, 320, 219, 403, 201, 74, 79],
    [26, 319, 222, 403, 205, 87, 90],
    [27, 317, 224, 403, 208, 96, 97],
    [29, 310, 227, 397, 214, 104, 102],
    [30, 307, 227, 393, 215, 114, 108],
    [33, 295, 223, 382, 216, 155, 135],
    [35, 287, 220, 376, 216, 175, 154],
    [38, 278, 216, 368, 216, 194, 178],
    [40, 275, 215, 365, 217, 199, 189],
    [42, 272, 214, 362, 216, 200, 196],
    [44, 273, 215, 363, 216, 200, 200],
    [48, 277, 216, 368, 216, 200, 200],
    [56, 278, 216, 368, 216, 200, 200],
    [65, 276, 222, 366, 226, 200, 200],
    [67, 276, 223, 366, 226, 200, 200],
    [78, 278, 216, 368, 219, 200, 200],
    [89, 278, 215, 368, 215, 200, 200],
    [109, 278, 219, 368, 218, 200, 200],
    [120, 278, 217, 368, 217, 200, 200],
  ],
  xi: [
    [1, 323, 186, 372, 147, 0, 0],
    [9, 323, 187, 373, 149, 0, 0],
    [15, 323, 186, 373, 147, 0, 0],
    [19, 319, 186, 370, 147, 0, 0],
    [21, 319, 187, 370, 148, 2, 4],
    [23, 322, 190, 373, 152, 9, 9],
    [27, 328, 199, 383, 166, 34, 25],
    [29, 332, 205, 390, 176, 52, 37],
    [30, 334, 208, 393, 181, 62, 46],
    [33, 338, 219, 403, 197, 91, 85],
    [34, 339, 221, 405, 201, 97, 96],
    [35, 339, 222, 405, 202, 100, 100],
    [36, 336, 223, 403, 203, 102, 101],
    [37, 333, 223, 401, 205, 108, 104],
    [39, 323, 226, 395, 211, 125, 115],
    [42, 307, 229, 386, 220, 154, 139],
    [45, 295, 231, 379, 227, 177, 164],
    [47, 289, 231, 376, 230, 189, 179],
    [50, 284, 231, 373, 231, 199, 193],
    [53, 280, 231, 369, 231, 200, 200],
    [58, 283, 231, 372, 232, 200, 200],
    [65, 283, 232, 372, 233, 200, 200],
    [74, 283, 236, 372, 240, 200, 200],
    [84, 283, 234, 372, 239, 200, 200],
    [106, 283, 228, 372, 229, 200, 200],
    [109, 283, 231, 372, 232, 200, 200],
    [120, 283, 232, 372, 234, 200, 200],
  ],
};

// Artwork is specified at half resolution. The hair fastening travels with
// the near eye. The sweater and pin follow the slower turn of the shoulders.
type Mount = readonly [
  hairDx: number,
  hairDy: number,
  neckX: number,
  neckY: number,
  width: number,
  tilt: number,
  pinX: number,
  pinY: number,
  templeX: number,
  templeY: number,
];
interface Costume {
  hair: string;
  wool: string;
  style: "knot" | "curls" | "wave";
  poses: readonly [Mount, Mount, Mount];
}

// Canvas pigments match the Blender artwork across light and dark themes.
const palette = {
  hair: [
    "#934823",
    "#35272a",
    "#e5d4c3",
    "#b1552c",
    "#875331",
    "#c58742",
    "#392618",
    "#827673",
    "#733c43",
    "#242f39",
  ],
  wool: [
    "#487978",
    "#a04a50",
    "#d79c39",
    "#455878",
    "#78916c",
    "#907189",
    "#e3ceb0",
    "#3d7b8c",
    "#b36159",
    "#807670",
    "#a64d43",
    "#324541",
  ],
  walnut: "#4a2a20",
  hairOutline: "#3c241bbd",
  fineStroke: "#3b201977",
  shadow: "#351b164c",
  sunlight: "#ffdd9d46",
  gold: "#ffca58",
  goldEdge: "#e9a231",
  glint: "#fff0b7",
  jade: "#76ac9b",
  glass: "#ffeab21a",
  yarn: "#ffe1abcb",
  seam: "#43251fba",
  woolLight: "#ffdb9e9a",
};

export const costumes: Record<BotLook["id"], Costume> = {
  ada: {
    hair: "#582e1d",
    wool: "#ce7422",
    style: "knot",
    poses: [
      [-78, -26, 192, 224, 105, 9, 118, 245, -33, -3],
      [-70, -28, 182, 225, 110, 6, 112, 245, -34, -3],
      [-52, -33, 158, 226, 116, 0, 90, 246, -30, 2],
    ],
  },
  arun: {
    hair: "#6a5145",
    wool: "#a74a2b",
    style: "wave",
    poses: [
      [-70, -4, 168, 205, 105, 10, 107, 227, -51, 17],
      [-67, -7, 158, 206, 107, 7, 105, 225, -48, 13],
      [-42, -18, 159, 207, 109, 0, 103, 225, -38, 2],
    ],
  },
  clara: {
    hair: "#ac4d1f",
    wool: "#ba8884",
    style: "knot",
    poses: [
      [-73, -58, 165, 202, 93, 15, 147, 264, -33, -6],
      [-68, -47, 163, 201, 96, 10, 137, 264, -33, -5],
      [-41, -51, 163, 199, 105, 0, 125, 267, -29, 1],
    ],
  },
  ellis: {
    hair: "#e3cbb6",
    wool: "#af4921",
    style: "wave",
    poses: [
      [-73, -11, 165, 197, 108, 10, 124, 237, -51, 20],
      [-70, -23, 164, 200, 109, 6, 104, 238, -51, 9],
      [-43, -21, 159, 199, 110, 0, 87, 236, -34, 3],
    ],
  },
  finn: {
    hair: "#91441e",
    wool: "#4a5369",
    style: "curls",
    poses: [
      [-61, -24, 178, 242, 86, 13, 100, 275, -34, 14],
      [-68, -38, 172, 240, 90, 8, 83, 272, -44, 8],
      [-50, -39, 162, 239, 96, 0, 60, 273, -30, 4],
    ],
  },
  hugo: {
    hair: "#e2cfbb",
    wool: "#685768",
    style: "wave",
    poses: [
      [-78, 1, 167, 208, 110, 16, 113, 265, -54, 20],
      [-77, -9, 163, 210, 111, 10, 108, 264, -49, 10],
      [-54, -9, 156, 215, 116, 0, 81, 266, -38, 4],
    ],
  },
  lan: {
    hair: "#e2cbb6",
    wool: "#5b7587",
    style: "knot",
    poses: [
      [-72, 0, 173, 221, 136, -15, 123, 288, -31, 14],
      [-80, -24, 152, 228, 139, -3, 108, 289, -35, 1],
      [-49, -34, 159, 239, 151, 1, 105, 298, -35, 0],
    ],
  },
  mira: {
    hair: "#48261a",
    wool: "#9f4135",
    style: "wave",
    poses: [
      [-70, -59, 180, 226, 69, 5, 218, 278, -52, -13],
      [-61, -41, 178, 226, 68, 5, 218, 278, -40, 1],
      [-44, -38, 164, 226, 68, 0, 211, 278, -29, 3],
    ],
  },
  nila: {
    hair: "#e1cbb7",
    wool: "#817037",
    style: "wave",
    poses: [
      [-69, -18, 177, 224, 94, 12, 157, 304, -39, 14],
      [-70, -27, 167, 224, 95, 9, 140, 302, -38, 7],
      [-49, -36, 151, 224, 96, 0, 108, 303, -30, 1],
    ],
  },
  noah: {
    hair: "#40221a",
    wool: "#355456",
    style: "curls",
    poses: [
      [-60, -22, 173, 200, 99, 9, 228, 241, -44, 18],
      [-58, -30, 160, 201, 105, 6, 218, 237, -45, 11],
      [-43, -36, 158, 200, 110, 0, 210, 242, -35, 1],
    ],
  },
  ren: {
    hair: "#44241a",
    wool: "#5e6980",
    style: "wave",
    poses: [
      [-63, -24, 156, 200, 106, 8, 205, 232, 0, 0],
      [-63, -33, 153, 202, 109, 6, 206, 231, 0, 0],
      [-40, -38, 158, 203, 115, 0, 218, 226, 0, 0],
    ],
  },
  xi: {
    hair: "#422b1d",
    wool: "#9e874e",
    style: "knot",
    poses: [
      [-68, -18, 154, 210, 84, 9, 149, 281, -42, 14],
      [-73, -26, 145, 210, 85, 8, 133, 283, -40, 8],
      [-48, -32, 140, 212, 83, 5, 118, 285, -30, 3],
    ],
  },
};

function blend(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function interpolate(frames: readonly PoseKey[], frame: number) {
  const next = frames.findIndex(([time]) => time >= frame);
  const end = next < 0 ? frames.length - 1 : next;
  const a = frames[Math.max(0, end - 1)]!;
  const b = frames[end]!;
  const t = b === a ? 0 : Math.min(1, (frame - a[0]) / (b[0] - a[0]));
  return {
    leftX: blend(a[1], b[1], t) / 2,
    leftY: blend(a[2], b[2], t) / 2,
    rightX: blend(a[3], b[3], t) / 2,
    rightY: blend(a[4], b[4], t) / 2,
    skull: blend(a[5], b[5], t) / 100,
    thorax: blend(a[6], b[6], t) / 100,
  };
}

// Retain the separate 120-frame artwork for saved, retired combinations.
export function hasPastime(look: BotLook) {
  if (look.id === "noah" && (look.ear || (look.hat ?? 0) >= 2)) return false;
  return !look.habit && (look.outfit === 0 || look.outfit === 17 || look.outfit === 18);
}

export function poseAt(id: BotLook["id"], frame: number) {
  const { skull: sourceFrame, thorax: bodyFrame, ...eyes } = interpolate(performance[id], frame);
  return {
    ...eyes,
    sourceFrame,
    bodyFrame,
    skull: interpolate(motion[id], sourceFrame).skull,
    thorax: interpolate(motion[id], bodyFrame).thorax,
  };
}

export function poseForLook(look: BotLook, frame: number) {
  if (hasPastime(look)) return poseAt(look.id, frame);
  return { ...interpolate(motion[look.id], frame), sourceFrame: frame, bodyFrame: frame };
}

function follow(poses: Costume["poses"], t: number, axis: number) {
  const start = t < 1 ? 0 : 1;
  return blend(poses[start][axis]!, poses[start + 1]![axis]!, t - start);
}

function paint(
  ctx: Ink,
  path: string | Path2D,
  colour: string,
  edge = palette.walnut,
  width = 2.6,
) {
  const shape = typeof path === "string" ? new Path2D(path) : path;
  if (colour) {
    ctx.fillStyle = colour;
    ctx.fill(shape);
  }
  if (width) {
    ctx.strokeStyle = edge;
    ctx.lineWidth = width;
    ctx.stroke(shape);
  }
}

function oval(x: number, y: number, rx: number, ry: number) {
  const p = new Path2D();
  p.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  return p;
}

function spectacles(
  ctx: Ink,
  gold: boolean,
  span: number,
  turn: number,
  templeX: number,
  templeY: number,
  angle: number,
  style: number,
  covered: boolean,
) {
  const ink = gold
    ? palette.gold
    : style === 1
      ? "#38282a"
      : style === 2
        ? "#713c3a"
        : style === 4
          ? "#a95725"
          : style === 5
            ? "#bc7a2e"
            : palette.walnut;
  const near = gold ? 15.3 : Math.min(20, span * 0.419);
  const far = gold ? blend(13.5, 15.4, turn) : near * blend(0.77, 1, turn);
  const height = gold ? 16 : Math.min(20, near * 0.48 + 10);
  const bridge = new Path2D();
  bridge.moveTo(near, -1);
  bridge.bezierCurveTo(near + 2, -5, span - far - 2, -5, span - far, -1);
  if (!gold) {
    bridge.moveTo(-near, 0);
    bridge.lineTo(
      templeX * Math.cos(angle) + templeY * Math.sin(angle),
      templeY * Math.cos(angle) - templeX * Math.sin(angle),
    );
    if (!covered && turn > 0.6) {
      bridge.moveTo(span + far, 0);
      bridge.lineTo(span + far + (turn - 0.6) * 26, 1);
    }
  }
  paint(ctx, bridge, "", ink, gold ? 1.85 : 2.6);
  for (const [x, r] of [
    [0, near],
    [span, far],
  ] as const) {
    const rim = new Path2D();
    const h = height * (style === 1 || style === 2 || style === 3 ? 0.78 : 1);
    if (style === 1 || style === 3) {
      rim.roundRect(
        x - r,
        -h,
        2 * r,
        2 * h,
        style === 1 ? r * 0.34 : [r * 0.35, r * 0.35, r * 0.75, r * 0.75],
      );
    } else if (style === 2) {
      const side = x === 0 ? -1 : 1;
      rim.moveTo(x - side * r, -h * 0.6);
      rim.quadraticCurveTo(x - side * r * 0.45, -h * 1.15, x + side * r * 1.24, -h * 1.12);
      rim.bezierCurveTo(x + side * r * 0.99, h * 0.75, x + side * r * 0.66, h, x, h);
      rim.quadraticCurveTo(x - side * r, h, x - side * r, -h * 0.6);
    } else if (style === 4) {
      for (let i = 0; i < 6; i++)
        rim.lineTo(x + Math.cos((i * Math.PI) / 3) * r, Math.sin((i * Math.PI) / 3) * h);
    } else rim.ellipse(x, 0, r, h, 0, 0, Math.PI * 2);
    rim.closePath();
    paint(
      ctx,
      rim,
      gold ? "" : palette.glass,
      ink,
      gold ? 2.15 : style === 3 ? 1 : style === 5 ? 1.9 : style === 1 ? 4 : 3.1,
    );
    if (style === 3) {
      const bar = new Path2D();
      bar.moveTo(x - r, 0);
      bar.quadraticCurveTo(x - r, -h, x - r * 0.65, -h);
      bar.lineTo(x + r * 0.65, -h);
      bar.quadraticCurveTo(x + r, -h, x + r, 0);
      paint(ctx, bar, "", palette.walnut, 3.6);
    }
    const glint = new Path2D();
    if (style === 1 || style === 2 || style === 3 || style === 4) {
      glint.moveTo(x - r * 0.52, -h * 0.61);
      glint.lineTo(x - r * 0.33, -h * 0.7);
    } else glint.ellipse(x, 0, r, h, 0, 3.61, 4.82);
    paint(ctx, glint, "", gold || style ? palette.glint : palette.goldEdge, 1.35);
  }
}

export function coiffure(ctx: Ink, style: Costume["style"], shade: string, id: BotLook["id"]) {
  ctx.save();
  if (style === "knot") {
    ctx.translate(-32, -14);
    ctx.rotate(-0.25);
    paint(
      ctx,
      "M29 8 C41 -15 17 -39 -8 -33 Q-27 -32 -32 -15 C-45 -3 -35 17 -27 20 Q-19 35 9 28 Q28 25 32 18",
      shade,
      palette.hairOutline,
      2.8,
    );
    paint(
      ctx,
      "M-29 13 Q-9 35 24 6 Q9 35 -20 26 M-21 4 C-36 -24 16 -45 23 -12 Q-6 -39 -21 4",
      palette.shadow,
      "",
      0,
    );
    paint(
      ctx,
      "M-33 6 Q-32 -11 -15 -21 Q-30 -2 -28 6 M-13 -24 C7 -34 32 -18 18 -1 Q17 -25 -13 -24 M-12 12 Q12 11 21 -8 Q18 18 -12 12",
      palette.sunlight,
      "",
      0,
    );
    paint(
      ctx,
      "M-32 -15 Q-28 -21 -20 -23 M-13 -18 C12 -32 34 -12 14 6 C-6 25 -27 11 -17 -5 Q-8 -18 7 -10 M-27 19 Q-11 27 7 21 M5 -32 Q26 -27 29 -11",
      "",
      palette.fineStroke,
      2.3,
    );
    paint(ctx, "M-20 -9 Q-21 -4 -18 0 M5 -12 Q23 -5 4 5 Q-2 9 -11 7", "", palette.sunlight, 3.8);
    paint(ctx, "M-26 -15 C-40 -12 -42 5 -35 11 M-11 25 Q12 34 36 13", "", palette.fineStroke, 1.4);
  } else if (style === "curls") {
    paint(
      ctx,
      "M-28 6 Q-38 -19 -14 -23 C-9 -43 11 -41 18 -30 Q32 -42 41 -28 Q58 -24 48 -8 Q44 -3 49 1 Q33 5 32 -9 Q28 -5 20 -7 C11 6 -11 -6 -14 19 Q-29 18 -28 6",
      shade,
    );
    paint(
      ctx,
      "M-24 -10 Q-25 -20 -9 -19 M-9 -24 Q-6 -37 10 -30 M25 -28 Q30 -33 36 -28 M36 -22 Q48 -24 46 -14",
      "",
      palette.sunlight,
      4.1,
    );
    paint(
      ctx,
      "M-14 -23 Q-9 -23 -9 -17 M0 -13 Q14 -9 17 -23 M33 -10 Q28 -25 43 -22 M9 -4 Q-10 -8 -11 6",
      "",
      palette.hairOutline,
      2.1,
    );
  } else {
    if (id === "arun" || id === "hugo" || id === "ellis") {
      ctx.translate(-4, id === "hugo" ? -18 : -14);
      ctx.rotate(-0.12);
      ctx.scale(id === "hugo" ? 0.75 : 0.88, 0.88);
    } else {
      ctx.translate(-3, 0);
      ctx.rotate(-0.24);
    }
    paint(
      ctx,
      "M-22 -2 C-8 -35 48 -7 46 -41 Q56 -29 51 -19 Q60 -23 59 -31 C70 -19 58 10 30 9 Q-9 6 -10 23 Q-17 16 -16 4",
      shade,
      palette.hairOutline,
      2.3,
    );
    paint(
      ctx,
      "M-14 7 Q-4 -12 24 -12 Q46 -12 48 -29 Q42 -20 16 -19 Q-10 -18 -14 7 M-5 10 Q45 -9 50 -8 Q46 1 31 2Z",
      palette.sunlight,
      "",
      0,
    );
    paint(
      ctx,
      "M-16 4 Q-4 -7 23 -5 C43 -4 57 -9 60 -23 M-21 -2 Q-12 -23 20 -23 Q46 -24 46 -41 M49 0 Q42 6 27 6 M-10 22 Q-3 6 16 7",
      "",
      palette.fineStroke,
      2.1,
    );
    paint(ctx, "M-15 2 Q-11 -10 23 -15 M48 1 Q36 7 13 2", "", palette.sunlight, 3);
  }
  ctx.restore();
}

function clip(ctx: Ink) {
  ctx.scale(0.88, 0.88);
  ctx.rotate(-0.52);
  paint(
    ctx,
    "M-19 1 Q-24 -3 -18 -6 Q-4 -8 13 -5 Q21 -5 19 1 Q19 4 13 4 L-16 4Z",
    palette.goldEdge,
    palette.walnut,
    2.5,
  );
  paint(ctx, "M-15 -2 L10 -2", "", palette.glint, 2.1);
  paint(ctx, "M6 -1 L12 -7 L18 -1 L12 5 Z", palette.jade, palette.walnut, 1.65);
}

function brooch(ctx: Ink) {
  ctx.rotate(0.27);
  for (let i = 0; i < 5; i++) {
    ctx.rotate(Math.PI * 0.4);
    paint(ctx, "M0 -1 C-10 -6 -5 -16 0 -14 Q8 -13 5 -6 L0 -1Z", palette.gold, palette.walnut, 2.25);
    paint(ctx, "M-3 -9 Q-3 -12 0 -12", "", palette.glint, 1.65);
  }
  paint(ctx, oval(0, 0, 5, 5), palette.jade, palette.walnut, 2.1);
  paint(ctx, oval(-1.5, -1.6, 1.6, 1), palette.glint, "", 0);
}

export function drawPortraitDetails(ctx: Ink, look: BotLook, frame: number): void {
  if (!look.accessories) return;
  const costume = costumes[look.id];
  const { leftX: lx, leftY: ly, rightX: rx, rightY: ry, skull, thorax } = poseForLook(look, frame);
  const head = (axis: number) => follow(costume.poses, skull, axis);
  const chest = (axis: number) => follow(costume.poses, thorax, axis);
  const angle = Math.atan2(ry - ly, rx - lx);
  ctx.save();
  ctx.scale(2, 2);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (look.accessories & 2) {
    ctx.save();
    ctx.translate(chest(6), chest(7));
    ctx.scale(0.88, 0.88);
    brooch(ctx);
    ctx.restore();
  }
  if (look.accessories & 1) {
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(angle);
    const headphones =
      look.hat === 1 || look.habit === 3 || (look.id === "noah" && hasPastime(look));
    spectacles(
      ctx,
      look.id === "ren",
      Math.hypot(rx - lx, ry - ly),
      skull / 2,
      head(8) * (headphones ? 0.8 : 1),
      head(9) * (headphones ? 0.8 : 1),
      angle,
      look.frames ?? 0,
      headphones || look.id === "xi" || look.hat === 2,
    );
    ctx.restore();
  }
  if (look.accessories & 4) {
    ctx.save();
    ctx.translate(lx + head(0), ly + head(1));
    ctx.rotate(angle * 0.38);
    if (look.accessories & 4 && look.id !== "hugo") clip(ctx);
    ctx.restore();
    if (look.accessories & 4 && look.id === "hugo") {
      ctx.save();
      ctx.translate(chest(6) + 119, chest(7) - 6);
      clip(ctx);
      ctx.restore();
    }
  }
  ctx.restore();
}

export { palette as portraitPigments };
