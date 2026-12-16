// @effect-diagnostics nodeBuiltinImport:off -- Explicit real Pi artifact fixture and pinned executable.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { reviewedPiPackage } from "@exodus/shared/exodusSkills";
export const packageRoot = NodeProcess.env.EXODUS_TEST_DO_IT_PI;
export function readDoItPackage() {
  const root = packageRoot!;
  const paths = [
    "package.json",
    "LICENSE",
    ...["skills", "agents", "extensions", "hooks"].flatMap((part) =>
      NodeFS.readdirSync(NodePath.join(root, part), { recursive: true, encoding: "utf8" })
        .map((item) => part + "/" + item)
        .filter((path) => NodeFS.lstatSync(NodePath.join(root, path)).isFile()),
    ),
  ];
  const files = paths.map((path) => ({
    path,
    contents: NodeFS.readFileSync(NodePath.join(root, path), "utf8"),
  }));
  return { files, ...reviewedPiPackage(files) };
}
