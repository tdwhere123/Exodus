// @effect-diagnostics nodeBuiltinImport:off - Node SEA can only load this verified external through the filesystem's Node loader.
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeSea from "node:sea";
import * as NodeURL from "node:url";

const packageName = "@earendil-works/pi-coding-agent";

export function resolvePinnedPiPackageRoot(): string {
  // The archive places pnpm's hoisted external closure beside its executable.
  // SEA's embedded import loader cannot resolve bare dependencies from that filesystem.
  if (NodeSea.isSea())
    return NodePath.join(NodePath.dirname(process.execPath), "node_modules", packageName);
  return NodeURL.fileURLToPath(
    new URL("../../", import.meta.resolve("@earendil-works/pi-coding-agent/rpc-entry")),
  );
}

export function loadPinnedPiPackage(): typeof import("@earendil-works/pi-coding-agent") {
  // Pi exports only an "import" condition, so require the installed ESM entry by its pinned path.
  // Node supports requiring this synchronous ES module and its dependencies from the filesystem.
  const entry = NodePath.join(resolvePinnedPiPackageRoot(), "dist", "index.js");
  return NodeModule.createRequire(entry)(entry) as typeof import("@earendil-works/pi-coding-agent");
}
