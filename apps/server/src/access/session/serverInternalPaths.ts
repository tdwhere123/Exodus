// @effect-diagnostics nodeBuiltinImport:off - Effect's realPath keeps the requested letter case.
import * as NodeFSP from "node:fs/promises";

import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { isWithinRoot } from "../../platform/filesystem/rootPath.ts";

/** Builds a check for the server's own state files, which client file reads and writes do not serve. */
export const makeIsServerInternalPath = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  // Native realpath returns the on-disk letter case. For paths that do not exist yet,
  // canonicalize the nearest existing ancestor so symlinked roots still match.
  const realPath = (value: string) =>
    Effect.promise(async () => {
      const resolved = path.resolve(value);
      try {
        return await NodeFSP.realpath(resolved);
      } catch {
        const suffix: string[] = [];
        let current = resolved;
        for (;;) {
          const parent = path.dirname(current);
          if (parent === current) return resolved;
          suffix.unshift(path.basename(current));
          current = parent;
          try {
            const canonicalParent = await NodeFSP.realpath(current);
            return path.join(canonicalParent, ...suffix);
          } catch {
            // Keep walking up until an existing ancestor is found.
          }
        }
      }
    });
  const piAgentAuthPath = path.join(config.baseDir, "pi", "agent", "auth.json");
  const legacyPiAgentAuthPath = path.join(config.baseDir, "pi-agent", "auth.json");
  return Effect.fn("ServerInternalPaths.isServerInternalPath")(function* (filePath: string) {
    const [file, stateDir, secretsDir, workflowsDir, piAuth, legacyPiAuth] = yield* Effect.all(
      [
        realPath(filePath),
        realPath(config.stateDir),
        realPath(config.secretsDir),
        realPath(config.workflowsDir),
        realPath(piAgentAuthPath),
        realPath(legacyPiAgentAuthPath),
      ],
      { concurrency: "unbounded" },
    );
    return (
      isWithinRoot(path, file, secretsDir) ||
      isWithinRoot(path, file, workflowsDir) ||
      isWithinRoot(path, file, piAuth) ||
      isWithinRoot(path, file, legacyPiAuth) ||
      (path.dirname(file) === stateDir && path.basename(file).includes(".sqlite")) ||
      // macOS does not resolve `/dev/fd/N` to the open file's path.
      isWithinRoot(path, file, "/dev/fd")
    );
  });
});
