import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { deployFrozenRuntime } from "../runtime/frozen.ts";

// Exercise all three actual production dependency roots through the production
// materializer without assembling, signing or publishing an installer.
const verify = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  for (const [kind, platform] of [
    ["server", "win"],
    ["desktop", "win"],
    ["merged", "linux"],
  ] as const) {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: `exodus-release-${kind}-` });
        const destination = path.join(directory, "runtime");
        yield* deployFrozenRuntime({
          repoRoot,
          destination,
          kind,
          platform,
          arch: "x64",
          verbose: true,
        });
      }),
    );
  }
}).pipe(Effect.provide(NodeServices.layer));

if (import.meta.main) NodeRuntime.runMain(verify);
