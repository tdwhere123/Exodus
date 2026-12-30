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
const original = [0] as const;
const pins = [0, 5, 6, 7, 8] as const;
const fullHeadwear = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;

/** The two reserve characters retain their stable IDs and old static poster. */
export const PAINTED_BOT_PORTRAIT_IDS = [
  "xi",
  "noah",
  "mira",
  "finn",
  "ren",
  "ada",
  "arun",
  "clara",
  "ellis",
  "nila",
] as const satisfies readonly BuiltInBotPortraitId[];
export const isPaintedBotPortraitId = (id: string): boolean =>
  (PAINTED_BOT_PORTRAIT_IDS as readonly string[]).includes(id);
const defaultOutfits: Record<BuiltInBotPortraitId, number> = {
  mira: 19,
  xi: 20,
  ada: 21,
  clara: 20,
  nila: 21,
  noah: 19,
  finn: 22,
  ren: 22,
  arun: 19,
  ellis: 20,
  lan: 0,
  hugo: 0,
};
const paintedOutfits: Indices = [19, 20, 21, 22, 23];
const paintedHairColor: Indices = [0, 1, 2, 3];
const paintedSkin: Indices = [0, 1, 2];
const paintedColor: Indices = [0, 5, 7, 8, 11, 12];

export function botLookOptions({ id, hair }: BotLook) {
  if (!isPaintedBotPortraitId(id))
    return {
      outfits: original,
      habits: original,
      hair: original,
      hats: original,
      earrings: original,
      eyewear: original,
      beards: original,
      clip: false,
      hairColors: original,
      skins: original,
      colors: original,
    };
  const bald = (id === "arun" || id === "ellis") && hair === 2;
  const tied =
    (id === "mira" && (hair === 1 || hair === 2)) ||
    (id === "xi" && hair === 2) ||
    (id === "ada" && hair === 2) ||
    (id === "clara" && hair === 2) ||
    (id === "nila" && (hair === 0 || hair === 2));
  return {
    outfits: paintedOutfits,
    habits: original,
    hair: (id === "mira" ? [0, 1, 2, 3] : [0, 1, 2]) as Indices,
    hats: (bald ? [0] : tied ? [0, 1, 2, 3, 4, 5, 6, 7, 8] : [0, 1, 2, 3, 4, 5, 8]) as Indices,
    earrings: [0, 1, 2, 3, 4, 5, 6] as Indices,
    eyewear: [0, 1, 2, 3, 4, 5] as Indices,
    beards: original,
    clip: false,
    hairColors: bald ? original : paintedHairColor,
    skins: paintedSkin,
    colors: paintedColor,
  };
}

/** Convert a saved appearance to the authored palette only when rendering/editing;
 * parse and format continue to round-trip legacy wire tokens.
 */
export function normalizeBotLook(look: BotLook): BotLook {
  const { id } = look;
  if (!isPaintedBotPortraitId(id))
    return { id, hair: 0, hairColor: 0, skin: 0, outfit: 0, color: 0, accessories: 0, habit: 0 };
  const painted = look.outfit >= 19;
  const hair = painted ? look.hair : look.hair === 3 ? 2 : look.hair === 2 ? 1 : look.hair;
  const options = botLookOptions({ ...look, hair });
  const outfit =
    painted && options.outfits.includes(look.outfit)
      ? look.outfit
      : look.outfit === 17
        ? 20
        : look.outfit === 18
          ? 22
          : defaultOutfits[id];
  const mappedColor = painted
    ? look.color
    : (({ 1: 12, 2: 11, 3: 7, 4: 8, 6: 5, 9: 11, 10: 7 } as Record<number, number>)[look.color] ??
      look.color);
  const hat = painted ? look.hat : look.accessories & 4 ? 1 : undefined;
  return {
    id,
    hair: options.hair.includes(hair) ? hair : 0,
    hairColor: options.hairColors.includes(look.hairColor) ? look.hairColor : 0,
    skin: options.skins.includes(look.skin) ? look.skin : 0,
    outfit,
    color: options.colors.includes(mappedColor) ? mappedColor : 0,
    accessories: look.accessories & 1,
    habit: 0,
    ...(look.frames && look.frames <= 4 && look.accessories & 1 ? { frames: look.frames } : {}),
    ...(look.ear && look.ear <= 6 ? { ear: look.ear } : {}),
    ...(hat && options.hats.includes(hat) ? { hat } : {}),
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
// v4 reserves new outfit indices without reinterpreting any old wire token.
// hat denotes a fitted hair accessory, not legacy headwear, only in this version.
const v4Limits = [3, 3, 2, 23, 12, 1, 0, 4, 6, 8, 0];
const variants = /^look([1234]):([a-z]+):([0-9a-z]+)$/;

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
  const limits =
    version === "1" ? v1Limits : version === "2" ? v2Limits : version === "3" ? v3Limits : v4Limits;
  if (!withinPalette(fields, limits) || (version === "3" && fields[3]! < 17)) return null;
  if (
    version === "4" &&
    (fields[3]! < 19 ||
      !isPaintedBotPortraitId(match[2]!) ||
      (match[2] !== "mira" && fields[0] === 3) ||
      !paintedColor.includes(fields[4]!) ||
      (fields[7] !== 0 && fields[5] !== 1))
  )
    return null;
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
  if (version === "4") return look;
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
  if (outfit >= 19) {
    if (
      !isPaintedBotPortraitId(id) ||
      !withinPalette(raw, v4Limits) ||
      (id !== "mira" && hair === 3) ||
      !paintedColor.includes(color) ||
      ((look.frames ?? 0) > 0 && accessories !== 1)
    )
      throw new RangeError("Invalid painted Bot portrait configuration.");
    if (
      hair === 0 &&
      hairColor === 0 &&
      skin === 0 &&
      outfit === defaultOutfits[id] &&
      color === 0 &&
      accessories === 0 &&
      !look.ear &&
      !look.hat &&
      !look.frames
    )
      return id;
    return `look4:${id}:${raw.map((v) => v.toString(36)).join("")}`;
  }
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

/** The visible v4 appearance may be shared by distinct legacy wire tokens.
 * Preserve their saved identity, but reserve the same visible look for new edits. */
export function botAppearanceKey(avatar: string | null | undefined): string | null {
  const look = parseBotLook(avatar);
  if (!look) return null;
  return isPaintedBotPortraitId(look.id)
    ? formatBotLook(normalizeBotLook(look))
    : botLookKey(avatar);
}
