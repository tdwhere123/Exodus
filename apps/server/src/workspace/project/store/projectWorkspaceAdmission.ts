import { expandHomePath } from "@exodus/provider-core/server/pathExpansion";
import * as HostProcess from "@exodus/shared/HostProcess";
import { canonicalStatePath, isPathWithin } from "@exodus/shared/devHome";
import { isWslSharePath } from "@exodus/shared/path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/** Intake only: existing project records are not rescanned or removed by this policy. */
export const projectWorkspaceRejection = Effect.fn("ProjectWorkspaceAdmission.check")(function* (
  workspaceRoot: string,
) {
  const input = workspaceRoot.trim();
  // Git for Windows can't trust the distro's index. Reject before statting that share.
  if (isWslSharePath(input) && (yield* HostProcess.isWindows)) {
    return `${input} is inside WSL. Add it to the WSL backend instead of the Windows one.`;
  }

  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const legacy = path.resolve(home, ".t3");
  const target = path.resolve(expandHomePath(input, home));
  const blocked = "Select a workspace outside the legacy T3 data directory.";
  if (isPathWithin(path, legacy, target)) return blocked;

  // Resolve existing ancestors as well: createIfMissing may follow an alias before a project exists.
  const canonical = yield* Effect.all([
    canonicalStatePath(legacy),
    canonicalStatePath(target),
  ] as const).pipe(Effect.option);
  if (Option.isNone(canonical)) {
    return "Could not verify that this workspace is outside the legacy T3 data directory.";
  }
  return isPathWithin(path, ...canonical.value) ? blocked : undefined;
});
