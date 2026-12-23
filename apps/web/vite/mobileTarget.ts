// @effect-diagnostics nodeBuiltinImport:off - Vite build plugin runs in Node.
import * as NodePath from "node:path";

import type { Plugin } from "vite-plus";

export type AppBuildTarget = "desktop" | "mobile" | "web";

const MOBILE_TRIMMED_PACKAGE_PREFIXES = ["@xterm/", "@codemirror/", "@tiptap/", "@lezer/"] as const;

export function resolveAppBuildTarget(rawValue: string | undefined): AppBuildTarget {
  const normalized = rawValue?.trim().toLowerCase();
  if (normalized === "mobile") return "mobile";
  if (normalized === "desktop") return "desktop";
  return "web";
}

export function getMobileStubMap(webRoot: string): Readonly<Record<string, string>> {
  const srcRoot = NodePath.resolve(webRoot, "src");
  return {
    [NodePath.resolve(srcRoot, "domains/environment/terminal/terminalSurface.ts")]:
      NodePath.resolve(srcRoot, "platform/mobileStubs/terminalSurface.mobile.ts"),
    [NodePath.resolve(srcRoot, "domains/editing/codeMirrorSurface.tsx")]: NodePath.resolve(
      srcRoot,
      "platform/mobileStubs/codeMirrorSurface.mobile.tsx",
    ),
    [NodePath.resolve(srcRoot, "domains/editing/markdownWysiwyg.tsx")]: NodePath.resolve(
      srcRoot,
      "platform/mobileStubs/markdownWysiwyg.mobile.tsx",
    ),
  };
}

function normalizeResolvedCandidate(candidate: string): string {
  return candidate.replace(/\?.*$/, "");
}

export function resolveMobileStubTarget(
  source: string,
  importer: string | undefined,
  webRoot: string,
): string | null {
  const stubMap = getMobileStubMap(webRoot);
  const srcRoot = NodePath.resolve(webRoot, "src");

  let candidate: string | null = null;
  if (source.startsWith("~/")) {
    candidate = NodePath.resolve(srcRoot, source.slice(2));
  } else if (source.startsWith(".") && importer) {
    candidate = NodePath.resolve(NodePath.dirname(importer), source);
  } else if (NodePath.isAbsolute(source)) {
    candidate = source;
  }

  if (!candidate) return null;
  const clean = normalizeResolvedCandidate(candidate);

  if (stubMap[clean]) return stubMap[clean];
  for (const ext of [".ts", ".tsx"]) {
    const withExt = `${clean}${ext}`;
    if (stubMap[withExt]) return stubMap[withExt];
  }
  return null;
}

export function isTrimmedMobilePackage(source: string): boolean {
  return MOBILE_TRIMMED_PACKAGE_PREFIXES.some(
    (prefix) => source === prefix.slice(0, -1) || source.startsWith(prefix),
  );
}

/**
 * Replaces heavy desktop-only editor and terminal surfaces with lightweight mobile
 * stubs when VITE_APP_TARGET=mobile, preventing @xterm/*, @codemirror/*, @tiptap/*,
 * and @lezer/* from entering the mobile bundle.
 */
export function mobileHeavyDepsStubPlugin(webRoot: string): Plugin {
  return {
    name: "exodus-mobile-heavy-deps-stub",
    enforce: "pre",
    resolveId(source, importer) {
      const stub = resolveMobileStubTarget(source, importer, webRoot);
      if (stub) return stub;
      if (isTrimmedMobilePackage(source)) {
        throw new Error(
          `[mobile-build] Heavy desktop dependency "${source}" is forbidden in VITE_APP_TARGET=mobile (imported by ${importer ?? "unknown"}).`,
        );
      }
      return null;
    },
  };
}
