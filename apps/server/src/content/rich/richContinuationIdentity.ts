import type { RichActionId } from "@exodus/contracts/content";

export const richContinuationEffectIdPrefix = "exodus:rich:continue:";
export const richContinuationEffectId = (actionId: RichActionId): string =>
  richContinuationEffectIdPrefix + actionId;
