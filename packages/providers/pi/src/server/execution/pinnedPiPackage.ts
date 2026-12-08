// @effect-diagnostics nodeBuiltinImport:off - Node SEA can only load this verified external through the filesystem's Node loader.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";

const packageName = "@earendil-works/pi-coding-agent";

export function resolvePinnedPiPackageRoot(): string {
  // The archive places pnpm's hoisted external closure beside its executable.
  // SEA's embedded import loader cannot resolve bare dependencies from that filesystem.
  if (isSea()) return join(dirname(process.execPath), "node_modules", packageName);
  return fileURLToPath(
    new URL("../../", import.meta.resolve("@earendil-works/pi-coding-agent/rpc-entry")),
  );
}

export function loadPinnedPiPackage(): typeof import("@earendil-works/pi-coding-agent") {
  // Pi exports only an "import" condition, so require the installed ESM entry by its pinned path.
  // Node supports requiring this synchronous ES module and its dependencies from the filesystem.
  const entry = join(resolvePinnedPiPackageRoot(), "dist", "index.js");
  return createRequire(entry)(entry) as typeof import("@earendil-works/pi-coding-agent");
}
