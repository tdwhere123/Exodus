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
