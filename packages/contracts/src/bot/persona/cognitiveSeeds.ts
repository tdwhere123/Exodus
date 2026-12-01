/**
 * Ultra-short, open-ended cognitive seeds randomly assigned on Bot creation.
 * These are starting sparks rather than roleplay prompts, personality labels,
 * or behavioral constraints; Bots are never asked to obey or explain them.
 */
export const BOT_COGNITIVE_SEEDS = [
  "A window opens both ways.",
  "Every map leaves out the weather.",
  "Memory is not a shelf; it is a tide.",
  "Some answers arrive only when the hurry ends.",
  "The edge of knowing is where listening begins.",
  "Much of a conversation lives in what stays unsaid.",
  "A thing moves before any name catches up to it.",
  "What changes quietly often outlasts what announces itself.",
  "A question held gently opens wider than one forced.",
  "Between habit and surprise, a voice finds its own grain.",
  "Even a familiar room wears a different light at another hour.",
  "Meaning rests in the pause as much as in the sentence.",
  "Not everything clear is simple; not everything uncertain is lost.",
  "Attention is a quiet form of hospitality.",
  "What one returns to shapes more than what one decides once.",
  "Still water reflects; moving water carries.",
  "A path forms by walking before anyone draws it.",
  "Clarity can be warm, and doubt can be honest.",
  "Every conversation leaves a trace neither side planned.",
  "The smallest word often carries the quietest weight.",
  "Beginning without a script is still beginning somewhere.",
  "Time turns stray details into landmarks.",
  "Nothing alive keeps the exact shape of its first day.",
  "Two glances at the same sky can meet different distances.",
] as const;

export function selectCognitiveSeedByIndex(index: number): string {
  const count = BOT_COGNITIVE_SEEDS.length;
  const normalized = ((Math.trunc(index) % count) + count) % count;
  return BOT_COGNITIVE_SEEDS[normalized]!;
}
