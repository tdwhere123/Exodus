import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { build } from "esbuild";

/** Produce a relocatable SDK. The interpreter and its validation code ship together. */
export async function buildSdk(directory) {
  const output = NodePath.resolve(directory);
  const core = NodePath.resolve(import.meta.dirname, "../../../packages/observation-core");
  const dependencies = NodePath.resolve(core, "../../apps/server/node_modules");
  await NodeFSP.mkdir(output, { mode: 0o700 });
  await build({
    entryPoints: [NodePath.join(import.meta.dirname, "exodus-sdk.mjs")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node26",
    nodePaths: [dependencies],
    external: ["quickjs-wasi"],
    outfile: NodePath.join(output, "exodus-sdk.mjs"),
  });
  for (const part of ["LICENSE", "package.json", "dist", "quickjs.wasm"]) {
    await NodeFSP.cp(
      NodePath.join(dependencies, "quickjs-wasi", part),
      NodePath.join(output, "node_modules/quickjs-wasi", part),
      { recursive: true },
    );
  }
  await NodeFSP.copyFile(NodePath.resolve(core, "../../LICENSE"), NodePath.join(output, "LICENSE"));
  for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    await NodeFSP.copyFile(
      NodePath.join(core, "node_modules/effect", file),
      NodePath.join(output, "EFFECT-" + file),
    );
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error("Usage: node build-sdk.mjs <new-directory>");
  await buildSdk(process.argv[2]);
}
