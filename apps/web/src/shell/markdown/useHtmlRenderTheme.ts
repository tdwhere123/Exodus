import { HTML_RENDER_DEFAULT_FONTS, type HtmlRenderTheme } from "@exodus/shared/htmlRender";
import { useSyncExternalStore } from "react";

import { appearanceFontStack } from "~/appearance/appearanceFonts";
import {
  getAppearanceRuntimeServerSnapshot,
  getAppearanceRuntimeSnapshot,
  subscribeAppearanceRuntime,
} from "~/appearance/themeRuntime";
import { useTheme } from "~/appearance/useTheme";
import { useClientSettings } from "~/environments/settings/clientSettings";

const EXODUS_HTML_RENDER_TOKEN_MAP: ReadonlyArray<readonly [target: string, source: string]> = [
  ["--background", "--ex-canvas"],
  ["--foreground", "--ex-text"],
  ["--muted", "--ex-surface-subtle"],
  ["--muted-foreground", "--ex-text-muted"],
  ["--card", "--ex-surface"],
  ["--card-foreground", "--ex-text"],
  ["--popover", "--ex-surface"],
  ["--popover-foreground", "--ex-text"],
  ["--secondary", "--ex-surface-subtle"],
  ["--secondary-foreground", "--ex-text"],
  ["--border", "--ex-border"],
  ["--input", "--ex-border"],
  ["--ring", "--ex-accent"],
  ["--primary", "--ex-action-bg"],
  ["--primary-foreground", "--ex-action-fg"],
  ["--accent", "--ex-accent"],
  ["--accent-foreground", "--ex-action-fg"],
  ["--accent-surface", "--ex-surface-subtle"],
  ["--accent-surface-foreground", "--ex-text"],
  ["--destructive", "--ex-error"],
  ["--destructive-foreground", "--ex-error"],
  ["--destructive-surface", "--ex-diff-del-bg"],
  ["--warning", "--ex-warning"],
  ["--warning-foreground", "--ex-warning-text"],
  ["--warning-surface", "--ex-surface-subtle"],
  ["--success", "--ex-diff-add"],
  ["--success-foreground", "--ex-diff-add-fg"],
  ["--info", "--ex-info"],
  ["--info-foreground", "--ex-info"],
  ["--code-background", "--ex-code-bg"],
  ["--code-foreground", "--ex-text"],
  ["--chart-1", "--ex-graph-1"],
  ["--chart-2", "--ex-graph-2"],
  ["--chart-3", "--ex-graph-3"],
  ["--chart-4", "--ex-graph-4"],
  ["--chart-5", "--ex-graph-5"],
  ["--chart-6", "--ex-graph-6"],
];

function readExodusCssVariables(): Record<string, string> {
  const variables: Record<string, string> = {};
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") {
    return variables;
  }
  const target =
    document.querySelector<HTMLElement>("[data-exodus-shell]") ?? document.documentElement;
  const styles = getComputedStyle(target);
  for (const [variable, token] of EXODUS_HTML_RENDER_TOKEN_MAP) {
    const value = styles.getPropertyValue(token).trim();
    if (value.length > 0) {
      variables[variable] = value;
    }
  }
  const radius = styles.getPropertyValue("--ex-radius-card").trim();
  variables["--radius"] = radius.length > 0 ? radius : "0.625rem";
  return variables;
}

export function useHtmlRenderTheme(): HtmlRenderTheme {
  const { theme, resolvedTheme } = useTheme();
  const { activeCustomThemeId, customThemes, palettes } = useSyncExternalStore(
    subscribeAppearanceRuntime,
    getAppearanceRuntimeSnapshot,
    getAppearanceRuntimeServerSnapshot,
  );
  const sans = useClientSettings((settings) => settings.fontFamilySans);
  const mono = useClientSettings((settings) => settings.fontFamilyCode);
  // Subscribe to theme id and custom theme state so token changes recompute CSS variables.
  void theme;
  void activeCustomThemeId;
  void customThemes;
  void palettes;
  return {
    appearance: resolvedTheme,
    variables: {
      ...readExodusCssVariables(),
      "--font-sans": appearanceFontStack(sans, HTML_RENDER_DEFAULT_FONTS.sans),
      "--font-mono": appearanceFontStack(mono, HTML_RENDER_DEFAULT_FONTS.mono),
    },
  };
}
