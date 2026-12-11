/** Keep bundler externals aligned with the staged production dependency list. */
const DESKTOP_RUNTIME_EXTERNAL_PREFIXES = [
  "@napi-rs/keyring",
  "@crowecawcaw/xa11y",
  "electron-webauthn",
  "ffi-rs",
  "@yuuang/",
  // Playwright reads its runtime bundle/driver from disk; inlining cannot replace those files.
  "playwright-core",
] as const;

export function isDesktopRuntimeExternalDependency(id: string): boolean {
  return DESKTOP_RUNTIME_EXTERNAL_PREFIXES.some((prefix) => id.startsWith(prefix));
}

export function selectDesktopRuntimeExternalDependencies(
  dependencies: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(dependencies).filter(([name]) => isDesktopRuntimeExternalDependency(name)),
  );
}

export function resolveDesktopNativeAsarConfig(platform: "mac" | "linux" | "win") {
  if (platform === "win") {
    // Keep native binaries loadable without slowing NSIS by unpacking their JS and metadata.
    return {
      asar: { smartUnpack: false },
      asarUnpack: ["{**/*.node,**/*.dll,**/*.exe,**/*.so,**/*.so.*,**/*.dylib}"],
    };
  }

  return {
    asarUnpack: [
      "**/node_modules/@transcribe-cpp/**/*.{dylib,so,so.*}",
      ...(platform === "mac" ? ["**/node_modules/@koromix/koffi-darwin-*/**/*.node"] : []),
    ],
  };
}
