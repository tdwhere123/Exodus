import { useLocale } from "gt-react";
import type { CSSProperties } from "react";

export const VIEW_PREVIEW_ORDER = [
  "git",
  "file",
  "diff",
  "pr",
  "observation",
  "workflow",
  "preview",
  "terminal",
  "device",
  "issue",
  "artifact",
] as const;

// Captured from Exodus UI with the offline Gallery fixture. Never mount a view,
// connect to a Host or load a project's contents to paint the directory.
const screenshots = import.meta.glob<string>("./previews/*.webp", {
  eager: true,
  import: "default",
  query: "?url",
});

export function hasViewCatalogScreenshot(id: string): boolean {
  return ["en", "zh"].every((locale) =>
    ["light", "dark"].every((mode) => screenshots[`./previews/${id}-${locale}-${mode}.webp`]),
  );
}

export function ViewCatalogPreview({ id }: { readonly id: string }) {
  const locale = useLocale().startsWith("zh") ? "zh" : "en";
  const light = screenshots[`./previews/${id}-${locale}-light.webp`];
  const dark = screenshots[`./previews/${id}-${locale}-dark.webp`];
  return light && dark ? (
    <div
      data-catalog-preview-stage=""
      data-view-preview={id}
      aria-hidden="true"
      style={
        {
          "--catalog-preview-light": `url("${light}")`,
          "--catalog-preview-dark": `url("${dark}")`,
        } as CSSProperties
      }
    />
  ) : null;
}
