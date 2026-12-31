// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - This generator must run before workspace dependencies exist.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import rootPackage from "../../../package.json" with { type: "json" };
import serverPackage from "../../../apps/server/package.json" with { type: "json" };
import desktopPackage from "../../../apps/desktop/package.json" with { type: "json" };
import { selectCliRuntimeExternalDependencies } from "../../lib/cli-external-packages.ts";
import { selectDesktopRuntimeExternalDependencies } from "../../lib/desktop-external-packages.ts";

export function createRuntimeImporterManifests(
  serverDependencies: Readonly<Record<string, string>>,
  desktopDependencies: Readonly<Record<string, string>>,
  packageManager: string,
) {
  const server = selectCliRuntimeExternalDependencies(serverDependencies);
  const desktop = selectDesktopRuntimeExternalDependencies(desktopDependencies);
  for (const name of Object.keys(server)) {
    if (Object.hasOwn(desktop, name) && server[name] !== desktop[name]) {
      throw new Error(`Conflicting runtime dependency specifier: ${name}`);
    }
  }

  return Object.entries({ server, desktop, merged: { ...server, ...desktop } }).map(
    ([kind, dependencies]) => ({
      kind,
      manifest: {
        name: `@exodus/runtime-stage-${kind}`,
        private: true,
        packageManager,
        dependencies: Object.fromEntries(
          Object.keys(dependencies)
            .sort()
            .map((name) => [name, dependencies[name]]),
        ),
      },
    }),
  );
}

export const formatRuntimeImporterManifest = (
  manifest: ReturnType<typeof createRuntimeImporterManifests>[number]["manifest"],
) => JSON.stringify(manifest, null, 2) + "\n";

if (import.meta.main) {
  const args = process.argv.slice(2);
  const write = args.length === 1 && args[0] === "--write";
  const print = args.length === 1 && args[0] === "--print";
  if (args.length !== 0 && !write && !print) {
    throw new Error("Usage: node scripts/distribution/runtime/imports.ts [--write|--print]");
  }
  const manifests = createRuntimeImporterManifests(
    serverPackage.dependencies,
    desktopPackage.dependencies,
    rootPackage.packageManager,
  );
  if (print) {
    console.log(JSON.stringify(manifests, null, 2));
  } else {
    for (const { kind, manifest } of manifests) {
      const dir = NodePath.join(import.meta.dirname, kind);
      const file = NodePath.join(dir, "package.json");
      const expected = formatRuntimeImporterManifest(manifest);
      if (write) {
        NodeFS.mkdirSync(dir, { recursive: true });
        NodeFS.writeFileSync(file, expected);
      } else if (NodeFS.readFileSync(file, "utf8") !== expected) {
        throw new Error(`Generated runtime manifest outdated: ${file}`);
      }
    }
  }
}
