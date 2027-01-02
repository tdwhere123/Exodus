import { parseBotLook, type BotLook, type BuiltInBotPortraitId } from "@exodus/contracts/bot";
import type { CSSProperties } from "react";
import { mixHexColors } from "~/ui/color-picker/colorMath";

// Artist-reviewed pale pigments, independent of UI theme and uploaded image pixels.
const portraitTones: Readonly<Record<BuiltInBotPortraitId, string>> = {
  mira: "#dce4f4",
  ren: "#ebd4c2",
  finn: "#f3ddbd",
  xi: "#cfe5dd",
  noah: "#e0d9ef",
  arun: "#cee4e4",
  ada: "#e4e6cc",
  clara: "#efd6da",
  ellis: "#dce5d1",
  nila: "#ecd9cb",
};
const garmentTones: Readonly<Partial<Record<number, string>>> = {
  5: "#dce4ce", // sage
  7: "#eee6d8", // linen
  8: "#d8e3ed", // lake blue
  11: "#ecd8cc", // brick
  12: "#cfe2d4", // pine
};

export function neighborTone(look: BotLook): string {
  const base = portraitTones[look.id];
  const garment = garmentTones[look.color];
  return garment ? mixHexColors(base, garment, 0.82) : base;
}

/** Unknown and custom-uploaded portraits have no inferred personal color. */
export function neighborToneStyle(avatar: string | null | undefined): CSSProperties | undefined {
  const look = parseBotLook(avatar);
  return look ? ({ "--ex-neighbor-tone": neighborTone(look) } as CSSProperties) : undefined;
}

/** Draft-only pigment for the wardrobe surface. Never infer a color from custom uploads. */
export function neighborSelectionProps(selection: BotLook | string | null) {
  const look = typeof selection === "string" ? parseBotLook(selection) : selection;
  return look
    ? ({
        "data-neighbor-selection": "",
        style: { "--ex-neighbor-tone": neighborTone(look) } as CSSProperties,
      } as const)
    : {};
}
