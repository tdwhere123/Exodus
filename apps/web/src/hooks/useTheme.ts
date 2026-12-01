import { useSyncExternalStore } from "react";

import {
  getThemeServerSnapshot,
  getThemeSnapshot,
  setExodusTheme,
  startAppearanceRuntime,
  subscribeAppearanceRuntime,
  syncBrowserChromeTheme,
} from "~/appearance/themeRuntime";

export {
  startAppearanceRuntime,
  startAppearanceRuntime as startExodusTheme,
  syncBrowserChromeTheme,
};

export function useTheme() {
  const { theme, resolvedTheme } = useSyncExternalStore(
    subscribeAppearanceRuntime,
    getThemeSnapshot,
    getThemeServerSnapshot,
  );
  return {
    theme,
    resolvedTheme,
    setTheme: setExodusTheme,
  } as const;
}

export function useRenderedAppearance() {
  return useSyncExternalStore(
    subscribeAppearanceRuntime,
    getThemeSnapshot,
    getThemeServerSnapshot,
  ).resolvedTheme;
}
