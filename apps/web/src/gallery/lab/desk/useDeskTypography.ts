import { useLayoutEffect, useState } from "react";
import { DEFAULT_CODE_FONT_STACK, DEFAULT_SANS_FONT_STACK } from "~/appearance/appearanceFonts";

import { defaultTypography, type Typography } from "~/appearance/deskTypography";

export function useDeskTypography(enabled: boolean) {
  const [values, setValues] = useState(defaultTypography);
  const { ui, code, spacing, weight } = values;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the shell and its Base UI portals share lab-only variables
  useLayoutEffect(() => {
    if (!enabled) return;
    const mi = ui.family === "misans";
    const vars = {
      "--desk-ui-size": `${ui.size}px`,
      "--desk-code-size": `${code.size}px`,
      "--desk-ui-family": mi
        ? '"Inter Variable", "MiSans VF", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif'
        : ui.family === "system"
          ? "system-ui, sans-serif"
          : DEFAULT_SANS_FONT_STACK,
      "--desk-code-family":
        code.family === "jetbrains" ? DEFAULT_CODE_FONT_STACK : "ui-monospace, monospace",
      "--desk-regular": mi ? "330" : "400",
      "--desk-medium": mi ? "380" : "500",
      "--desk-semibold": mi ? "520" : "600",
      "--desk-spacing": spacing === "standard" ? "0" : spacing === "compact" ? "-0.2" : "0.22",
      "--desk-reading-weight": weight === "regular" ? "var(--desk-regular)" : "var(--desk-medium)",
    };
    for (const [name, value] of Object.entries(vars)) document.body.style.setProperty(name, value);
    return () => {
      for (const name of Object.keys(vars)) document.body.style.removeProperty(name);
    };
  }, [enabled, ui, code, spacing, weight]);

  if (!enabled) return undefined;
  return {
    values,
    update: (patch: Partial<Typography>) => setValues((current) => ({ ...current, ...patch })),
  };
}
