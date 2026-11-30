import { File as FileIcon, Folder as FolderIcon } from "~/ui/icons";
import { memo } from "react";

import { ensurePierreIconSprite, resolvePierreIconForEntry } from "~/ui/file-tree/pierre-icons";
import { cn } from "~/ui/cn";

const ICON_PALETTES: Readonly<Record<string, string>> = {
  astro: "violet",
  babel: "gold",
  bash: "green",
  biome: "blue",
  bootstrap: "purple",
  browserslist: "gold",
  bun: "plum",
  c: "blue",
  claude: "orange",
  cpp: "blue",
  css: "purple",
  database: "violet",
  default: "neutral",
  docker: "blue",
  eslint: "purple",
  git: "git",
  go: "sky",
  graphql: "pink",
  html: "orange",
  image: "pink",
  javascript: "gold",
  json: "orange",
  markdown: "green",
  mcp: "teal",
  nextjs: "neutral",
  npm: "red",
  oxc: "sky",
  postcss: "red",
  prettier: "teal",
  python: "blue",
  react: "sky",
  ruby: "red",
  rust: "orange",
  sass: "pink",
  stylelint: "neutral",
  svelte: "red",
  svg: "orange",
  svgo: "green",
  swift: "orange",
  table: "teal",
  tailwind: "sky",
  terraform: "purple",
  text: "neutral",
  typescript: "blue",
  vite: "violet",
  vscode: "blue",
  vue: "green",
  wasm: "purple",
  webpack: "blue",
  yml: "red",
  zig: "orange",
  zip: "orange",
};

// Every icon references the one shared sprite, so it is in the document before any renders.
ensurePierreIconSprite();

export const PierreEntryIcon = memo(function PierreEntryIcon(props: {
  pathValue: string;
  kind: "file" | "directory";
  mimeType?: string | undefined;
  theme: "light" | "dark";
  className?: string;
}) {
  const icon = resolvePierreIconForEntry(props.pathValue, props.kind, props.mimeType);

  if (!icon) {
    return props.kind === "directory" ? (
      <FolderIcon className={cn("size-4 text-(color:--ex-text-muted)", props.className)} />
    ) : (
      <FileIcon className={cn("size-4 text-(color:--ex-text-muted)", props.className)} />
    );
  }

  const palette = ICON_PALETTES[icon.token ?? "default"] ?? "neutral";
  return (
    <svg
      aria-hidden="true"
      data-pierre-icon={icon.name}
      data-icon-token={icon.token}
      className={cn("size-4 shrink-0", props.className)}
      style={{ color: `var(--ex-file-icon-${palette}-${props.theme})` }}
      viewBox="0 0 16 16"
    >
      <use href={`#${icon.name}`} />
    </svg>
  );
});
