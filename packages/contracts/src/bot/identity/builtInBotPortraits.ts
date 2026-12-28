/** Stable catalog IDs only. Clients own artwork, metrics and localization. */
export const BUILT_IN_BOT_PORTRAIT_IDS = [
  "xi",
  "noah",
  "mira",
  "finn",
  "ren",
  "ada",
  "arun",
  "clara",
  "lan",
  "ellis",
  "nila",
  "hugo",
] as const;

export type BuiltInBotPortraitId = (typeof BUILT_IN_BOT_PORTRAIT_IDS)[number];

export const isBuiltInBotPortraitId = (id: string): id is BuiltInBotPortraitId =>
  (BUILT_IN_BOT_PORTRAIT_IDS as readonly string[]).includes(id);

/** Indices into the versioned portrait palette. Accessories are a three-bit mask. */
export interface BotLook {
  readonly id: BuiltInBotPortraitId;
  readonly hair: number;
  readonly hairColor: number;
  readonly skin: number;
  readonly outfit: number;
  readonly color: number;
  readonly accessories: number;
  /** Native portrait gesture. Nonzero tracks only occur on older saved looks. */
  readonly habit: number;
  /** Frame variant when glasses (accessory bit 1) are on. Zero uses the original frames. */
  readonly frames?: number;
  readonly ear?: number;
  readonly hat?: number;
  readonly beard?: number;
}

type Indices = readonly number[];
interface Fitting {
  hair: Indices;
  hats: Indices;
  earrings: Indices;
  eyewear: Indices;
  beards: Indices;
}

const original = [0] as const;
const swept = [0, 2, 3] as const;
const pins = [0, 5, 6, 7, 8] as const;
const fullHeadwear = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;
const catEye = [0, 1, 3, 4, 6] as const;
const square = [0, 1, 2, 4, 6] as const;
const regular = [0, 1, 4, 6] as const;
const tailoredOutfits: Indices = [0, 17, 18];

// These are stable menu indices. Keeping them sparse preserves the meaning
// of every saved appearance when a style is retired for just one portrait.
const fittings: Record<BuiltInBotPortraitId, Fitting> = {
  xi: {
    hair: swept,
    hats: [0, 2, 3, 4, 5, 6, 7, 8],
    earrings: [0, 1, 2, 5],
    eyewear: catEye,
    beards: original,
  },
  noah: {
    hair: [0, 3],
    // Both finishes belong to the headphones Noah holds to his ear.
    hats: [0, 1],
    earrings: original,
    eyewear: square,
    beards: [0, 1, 4],
  },
  mira: {
    hair: swept,
    hats: fullHeadwear,
    earrings: [0, 2, 3, 4],
    eyewear: catEye,
    beards: original,
  },
  finn: {
    hair: swept,
    hats: [0, 1, 3, 4, 6, 8],
    earrings: [0, 1, 5],
    eyewear: square,
    beards: [0, 1],
  },
  ren: {
    hair: swept,
    hats: [0, 1, 3, 4, 6, 8],
    earrings: [0, 1, 5],
    eyewear: [0, 1],
    beards: [0, 1],
  },
  ada: {
    hair: [0, 3],
    hats: pins,
    earrings: [0, 2, 3, 4],
    eyewear: catEye,
    beards: original,
  },
  arun: {
    hair: original,
    hats: original,
    earrings: [0, 5],
    eyewear: regular,
    beards: original,
  },
  clara: {
    hair: swept,
    hats: pins,
    earrings: [0, 1, 2, 3, 4],
    eyewear: catEye,
    beards: original,
  },
  lan: {
    hair: [0, 2],
    hats: [0, 5, 6],
    earrings: [0, 1, 2, 3, 4],
    eyewear: catEye,
    beards: original,
  },
  ellis: {
    hair: [0, 2],
    hats: [0, 1, 3, 4],
    earrings: [0, 5],
    eyewear: square,
    beards: [0, 4],
  },
  nila: {
    hair: [0, 2],
    hats: pins,
    earrings: [0, 1, 2, 3, 4],
    eyewear: catEye,
    beards: original,
  },
  hugo: {
    hair: original,
    hats: [0, 1],
    earrings: [0, 5],
    eyewear: regular,
    beards: [0, 4, 5],
  },
};

/** New garments follow the same anatomy and gesture as the original turn. */
export function botLookOptions({ id, hat }: BotLook) {
  const fit = fittings[id];
  const headwear = hat && fit.hats.includes(hat) ? hat : 0;
  return {
    outfits: tailoredOutfits,
    habits: original,
    hair: headwear === 3 || headwear === 4 ? original : fit.hair,
    hats: fit.hats,
    earrings: headwear === 1 ? original : fit.earrings,
    eyewear: fit.eyewear,
    beards: fit.beards,
    clip: id === "hugo" || (!["arun", "ellis", "noah"].includes(id) && !headwear),
  };
}

/** Curate only the editor draft. Existing portraits retain their original tokens. */
export function normalizeBotLook(look: BotLook): BotLook {
  const { frames, ear, hat, beard, ...base } = look;
  const allowed = botLookOptions(look);
  return {
    ...base,
    outfit: allowed.outfits.includes(look.outfit) ? look.outfit : 0,
    habit: 0,
    hair: allowed.hair.includes(look.hair) ? look.hair : 0,
    accessories: allowed.clip ? look.accessories : look.accessories & ~4,
    ...(frames && look.accessories & 1 && allowed.eyewear.includes(frames + 1) ? { frames } : {}),
    ...(ear && allowed.earrings.includes(ear) ? { ear } : {}),
    ...(hat && allowed.hats.includes(hat) ? { hat } : {}),
    ...(beard && allowed.beards.includes(beard) ? { beard } : {}),
  };
}

// Wire validity is frozen independently of the curated menu. In particular,
// old IDs must still round-trip and reserve the same active Bot appearance.
function savedLook(look: BotLook): BotLook {
  const { frames, ear, hat, beard, ...base } = look;
  const { id } = look;
  const hats: Indices =
    id === "hugo"
      ? [0, 1, 2]
      : ["xi", "noah", "mira", "finn", "ren", "ellis"].includes(id)
        ? fullHeadwear
        : pins;
  return {
    ...base,
    ...(frames && look.accessories & 1 && id !== "ren" ? { frames } : {}),
    ...(ear && (hat !== 1 || !hats.includes(1)) ? { ear } : {}),
    ...(hat && hats.includes(hat) ? { hat } : {}),
    ...(beard && ["noah", "finn", "ren", "arun", "ellis", "hugo"].includes(id) ? { beard } : {}),
  };
}

// One base-36 digit per index, in wire order. Keep v1 bounds frozen so previously
// malformed tokens never acquire a new meaning when a palette expands.
const v1Limits = [1, 3, 2, 1, 3, 7, 3];
const v2Limits = [3, 10, 8, 16, 12, 7, 9, 5, 5, 8, 5];
// look3 reserves two new slots per sitter, both using the built-in gesture.
// The first two versions never expand to admit previously invalid tokens.
const v3Limits = [3, 10, 8, 18, 12, 7, 0, 5, 5, 8, 5];
const variants = /^look([123]):([a-z]+):([0-9a-z]+)$/;

function withinPalette(values: readonly number[], limits: readonly number[]): boolean {
  return (
    values.length === limits.length &&
    values.every((value, i) => Number.isInteger(value) && value >= 0 && value <= limits[i]!)
  );
}

export function parseBotLook(avatar: string | null | undefined): BotLook | null {
  const value = avatar?.trim();
  if (!value || value.length > 32) return null;
  const token = value.toLowerCase();
  if (isBuiltInBotPortraitId(token)) {
    return {
      id: token,
      hair: 0,
      hairColor: 0,
      skin: 0,
      outfit: 0,
      color: 0,
      accessories: 0,
      habit: 0,
    };
  }
  const match = variants.exec(token);
  if (!match || !isBuiltInBotPortraitId(match[2]!)) return null;
  const fields = Array.from(match[3]!, (digit) => Number.parseInt(digit, 36));
  const version = match[1];
  const limits = version === "1" ? v1Limits : version === "2" ? v2Limits : v3Limits;
  if (!withinPalette(fields, limits) || (version === "3" && fields[3]! < 17)) return null;
  const accessories = fields[5]!;
  const [frames, ear, hat, beard] = fields.slice(v1Limits.length);
  const look = {
    id: match[2]!,
    hair: fields[0]!,
    hairColor: fields[1]!,
    skin: fields[2]!,
    outfit: fields[3]!,
    color: fields[4]!,
    accessories,
    habit: fields[6]!,
    ...(frames && accessories & 1 ? { frames } : {}),
    ...(ear ? { ear } : {}),
    ...(hat ? { hat } : {}),
    ...(beard ? { beard } : {}),
  };
  const normalized = savedLook(look);
  if (
    look.frames !== normalized.frames ||
    look.ear !== normalized.ear ||
    look.hat !== normalized.hat ||
    look.beard !== normalized.beard
  )
    return null;
  return normalized;
}

export function formatBotLook(look: BotLook): string {
  const { id, hair, hairColor, skin, outfit, color, accessories, habit } = look;
  const base = [hair, hairColor, skin, outfit, color, accessories, habit];
  const raw = [...base, look.frames ?? 0, look.ear ?? 0, look.hat ?? 0, look.beard ?? 0];
  const tailored = outfit >= 17;
  if (!isBuiltInBotPortraitId(id) || !withinPalette(raw, tailored ? v3Limits : v2Limits)) {
    throw new RangeError("Invalid built-in Bot portrait configuration.");
  }
  const { frames = 0, ear = 0, hat = 0, beard = 0 } = savedLook(look);
  const details = [frames, ear, hat, beard];
  if (details.every((value) => value === 0) && withinPalette(base, v1Limits)) {
    return base.every((value) => value === 0) ? id : `look1:${id}:${base.join("")}`;
  }
  return `look${tailored ? 3 : 2}:${id}:${[...base, ...details].map((value) => value.toString(36)).join("")}`;
}

/** Activities do not change which appearance an active Bot occupies. */
export function botLookKey(avatar: string | null | undefined): string | null {
  const look = parseBotLook(avatar);
  return look && formatBotLook({ ...look, habit: 0 });
}
