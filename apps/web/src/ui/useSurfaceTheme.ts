import { useState } from "react";

import "./tokens.css";

function readSurfaceTheme(element?: Element) {
  const root = typeof document === "undefined" ? undefined : document.documentElement;
  const host = element ?? root;
  const style = host ? getComputedStyle(host) : undefined;
  const read = (property: string) => style?.getPropertyValue(property).trim() ?? "";
  const appearance =
    style?.colorScheme === "dark" ||
    (style?.colorScheme !== "light" && root?.classList.contains("dark"))
      ? ("dark" as const)
      : ("light" as const);
  return {
    appearance,
    canvas: read("--ex-canvas"),
    ink: read("--ex-text"),
    paper: read("--ex-surface"),
    border: read("--ex-border"),
    font: style?.font ?? "",
  };
}

export function useSurfaceTheme() {
  const [theme, setTheme] = useState(() => readSurfaceTheme());
  const attachTheme = (element: HTMLElement | null) => {
    if (!element) return;
    const update = () => {
      const next = readSurfaceTheme(element);
      setTheme((current) =>
        current.appearance === next.appearance &&
        current.canvas === next.canvas &&
        current.ink === next.ink &&
        current.paper === next.paper &&
        current.border === next.border &&
        current.font === next.font
          ? current
          : next,
      );
    };
    update();
    const observer = new MutationObserver(update);
    const options = {
      attributes: true,
      attributeFilter: ["class", "style", "data-exodus-theme", "data-theme-id"],
    };
    observer.observe(document.documentElement, options);
    const shell = element.closest("[data-exodus-shell]");
    if (shell) observer.observe(shell, options);
    return () => observer.disconnect();
  };
  return { theme, attachTheme };
}
