import { expandHomePath } from "@exodus/provider-core/server/pathExpansion";
import * as HostProcess from "@exodus/shared/HostProcess";
import { canonicalStatePath, isPathWithin, RELEASE_HOME_NAME } from "@exodus/shared/devHome";
import { isWslSharePath } from "@exodus/shared/path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { ServerConfig } from "../../../platform/config/ServerConfig.ts";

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
  const blockedLegacy = "Select a workspace outside the legacy T3 data directory.";
  const blockedExodus = "Select a workspace outside Exodus data directories.";

  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const exodusRoots = [
    path.resolve(home, ".exodus"),
    path.resolve(home, RELEASE_HOME_NAME),
    ...(config === undefined
      ? []
      : [
          path.resolve(config.baseDir),
          path.resolve(config.stateDir),
          path.resolve(config.secretsDir),
          path.resolve(config.workflowsDir),
          path.resolve(config.baseDir, "pi", "agent"),
          path.resolve(config.baseDir, "pi-agent"),
        ]),
  ];

  const overlaps = (protectedRoot: string, candidate: string) =>
    isPathWithin(path, protectedRoot, candidate) || isPathWithin(path, candidate, protectedRoot);

  if (isPathWithin(path, legacy, target)) return blockedLegacy;
  if (exodusRoots.some((root) => overlaps(root, target))) return blockedExodus;
  if (isPathWithin(path, target, legacy)) return blockedLegacy;

  // Resolve existing ancestors as well: createIfMissing may follow an alias before a project exists.
  const canonicalTarget = yield* canonicalStatePath(target).pipe(Effect.option);
  if (Option.isNone(canonicalTarget)) {
    return "Could not verify that this workspace is outside protected data directories.";
  }
  const canonicalLegacy = yield* canonicalStatePath(legacy).pipe(
    Effect.orElseSucceed(() => legacy),
  );
  if (isPathWithin(path, canonicalLegacy, canonicalTarget.value)) return blockedLegacy;

  const canonicalExodusRoots = yield* Effect.forEach(exodusRoots, (root) =>
    canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
  );
  if (canonicalExodusRoots.some((root) => overlaps(root, canonicalTarget.value))) {
    return blockedExodus;
  }
  return isPathWithin(path, canonicalTarget.value, canonicalLegacy) ? blockedLegacy : undefined;
});
