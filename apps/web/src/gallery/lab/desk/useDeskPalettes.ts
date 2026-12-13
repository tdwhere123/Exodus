import { useLayoutEffect, useState } from "react";
import {
  defaultPalettes,
  pigmentTokens,
  paletteControls,
  type PalettePreferences,
} from "~/appearance/deskPalette";

export function useDeskPalettes(enabled: boolean) {
  const [state, setState] = useState<PalettePreferences>({
    choices: defaultPalettes,
    custom: [],
    mode: "light",
  });
  const { choices, custom } = state;
  const light = custom.find((item) => item.id === choices.light)?.light;
  const dark = custom.find((item) => item.id === choices.dark)?.dark;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- single-view portals and split panes inherit the same lab-only pigments
  useLayoutEffect(() => {
    if (!enabled) return;
    const style = document.body.style;
    const tokens = { ...pigmentTokens("light", light), ...pigmentTokens("dark", dark) };
    for (const [name, color] of Object.entries(tokens)) style.setProperty(name, color);
    return () => {
      for (const key of Object.keys(tokens)) style.removeProperty(key);
    };
  }, [enabled, light, dark]);

  const { onSave, onRemove, onPick } = paletteControls(state, setState);
  return { choices, custom, pick: onPick, onSave, onRemove };
}
