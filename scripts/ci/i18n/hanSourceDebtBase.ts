// @effect-diagnostics nodeBuiltinImport:off -- Reads committed local Git objects in the CI ratchet, without fetching or resolving a guessed branch.
import * as NodeChildProcess from "node:child_process";
import { hanSourceKeys } from "./hanSourceDebt.ts";

const manifestPath = "scripts/ci/i18n/hanSourceDebt.json";

function git(root: string, args: readonly string[]): string {
  const result = NodeChildProcess.spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(
      `Could not read Git base (${args[0]}): ${result.stderr?.trim() ?? "unknown error"}`,
    );
  return result.stdout;
}

function readBaseJson(root: string, sha: string, path: string): unknown {
  // A missing file permits the initial baseline; a failed Git command does not.
  const files = git(root, ["ls-tree", "-r", "--name-only", sha, "--", path]).trim();
  if (files === "") return undefined;
  if (files !== path) throw new Error(`Unexpected base tree entry for ${path}`);
  return JSON.parse(git(root, ["show", `${sha}:${path}`]));
}

function readObject(value: unknown, file: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Invalid or missing base JSON object: ${file}`);
  return value as Record<string, unknown>;
}

export function createHanDebtBaseReader(root: string, baseSha: string) {
  // The lint workflow supplies the already resolved structure-check base commit.
  // No environment-based ref guessing, network fetch, or implicit HEAD fallback.
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(baseSha))
    throw new Error("Han source debt requires an exact Git base commit SHA");
  if (git(root, ["rev-parse", "--verify", `${baseSha}^{commit}`]).trim() !== baseSha)
    throw new Error("Han source-debt base is not the supplied commit");
  const head = git(root, ["rev-parse", "--verify", "HEAD^{commit}"]).trim();
  if (head === baseSha) throw new Error("Han source-debt base must be distinct from HEAD");
  git(root, ["merge-base", "--is-ancestor", baseSha, head]);

  const stored = readBaseJson(root, baseSha, manifestPath);
  const baseManifest = stored === undefined ? undefined : readObject(stored, manifestPath);
  return (app: string, sourceCatalogPath: string): readonly string[] => {
    if (baseManifest === undefined) {
      // The first manifest is constrained by the actual English catalog at
      // precisely the same base commit; it is not a free allowance.
      return hanSourceKeys(
        readObject(readBaseJson(root, baseSha, sourceCatalogPath), sourceCatalogPath),
      );
    }
    const keys = baseManifest[app];
    if (
      !Array.isArray(keys) ||
      !keys.every((key) => typeof key === "string") ||
      new Set(keys).size !== keys.length
    )
      throw new Error(`Invalid base Han source-debt keys for ${app}`);
    return keys;
  };
}

export function createOptionalHanDebtBaseReader(
  root: string,
  baseSha: string | undefined,
  hostedCi: boolean,
) {
  if (baseSha === undefined) {
    if (hostedCi) throw new Error("Hosted i18n check requires the validated EXODUS_I18N_BASE_SHA");
    return undefined;
  }
  return createHanDebtBaseReader(root, baseSha);
}
