// @effect-diagnostics nodeBuiltinImport:off - License provenance is resolved at build time.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

let firstPartyPackageRoots: Promise<Set<string>> | undefined;

async function collectFirstPartyPackageRoots(): Promise<Set<string>> {
  const repo = await NodeFSP.realpath(NodePath.resolve(import.meta.dirname, "../../.."));
  const roots = new Set<string>();
  for await (const relative of NodeFSP.glob(
    "{package.json,evals/package.json,scripts/package.json,oxlint-plugin-exodus/package.json,apps/*/package.json,packages/*/package.json,packages/connectors/*/package.json,packages/issue-trackers/*/package.json,packages/providers/*/package.json,packages/secret-providers/*/package.json,packages/source-control/*/package.json,infra/*/package.json}",
    { cwd: repo },
  )) {
    const manifest = NodePath.join(repo, relative);
    const workspace = await NodeFSP.realpath(NodePath.dirname(manifest));
    roots.add(workspace);
    const pkg = JSON.parse(await NodeFSP.readFile(manifest, "utf8")) as {
      readonly dependencies?: Readonly<Record<string, string>>;
      readonly optionalDependencies?: Readonly<Record<string, string>>;
    };
    for (const [name, spec] of Object.entries({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
    })) {
      if (!spec.startsWith("file:")) continue;
      const source = await NodeFSP.realpath(NodePath.resolve(workspace, spec.slice(5)));
      if (!(await NodeFSP.stat(source)).isDirectory()) continue;
      const sourceRelative = NodePath.relative(repo, source);
      if (sourceRelative === ".." || sourceRelative.startsWith(`..${NodePath.sep}`)) continue;
      roots.add(source);

      // pnpm can materialize a local directory dependency in the virtual store.
      const installed = await NodeFSP.realpath(
        NodePath.join(workspace, "node_modules", name),
      ).catch(() => undefined);
      if (installed === undefined) continue;
      const storeRelative = NodePath.relative(
        NodePath.join(repo, "node_modules", ".pnpm"),
        installed,
      );
      const [slot, ...packagePath] = storeRelative.split(NodePath.sep);
      const localSlot = `${name.replace("/", "+")}@file+${sourceRelative.split(NodePath.sep).join("+")}`;
      if (
        (slot === localSlot || slot?.startsWith(`${localSlot}_`)) &&
        packagePath.join("/") === `node_modules/${name}`
      ) {
        roots.add(installed);
      }
    }
  }
  return roots;
}

export async function isFirstPartyPackage(packageRoot: string): Promise<boolean> {
  firstPartyPackageRoots ??= collectFirstPartyPackageRoots();
  return (await firstPartyPackageRoots).has(packageRoot);
}
