import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const CLI_SCRIPT = new URL("./cli.ts", import.meta.url);

it.layer(NodeServices.layer)("apps/server/scripts/cli.ts publish", (it) => {
  it.effect("requires exodus.tgz rather than t3.tgz and passes exodus.tgz to npm", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const hostEnv = yield* HostProcess.Environment;
      const nodePath = yield* HostProcess.ExecutablePath;
      const cliPath = yield* path.fromFileUrl(CLI_SCRIPT);
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-server-cli-publish-" });
      const packagesDir = path.join(root, "npm-packages");
      const binDir = path.join(root, "bin");
      const npmLog = path.join(root, "npm-args.txt");
      const fakeNpm = path.join(binDir, "npm");
      yield* fs.makeDirectory(packagesDir, { recursive: true });
      yield* fs.makeDirectory(binDir, { recursive: true });
      yield* fs.writeFileString(fakeNpm, `#!/bin/sh\nprintf '%s\\n' "$@" > "${npmLog}"\n`, {
        mode: 0o755,
      });

      // Having only legacy t3.tgz must fail because publish expects exodus.tgz.
      yield* fs.writeFileString(path.join(packagesDir, "t3.tgz"), "legacy");
      const runPublish = (args: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make(
              nodePath,
              [cliPath, "publish", "--packages-dir", packagesDir, ...args],
              {
                env: {
                  ...hostEnv,
                  PATH: `${binDir}:${hostEnv.PATH ?? ""}`,
                },
                stdout: "pipe",
                stderr: "pipe",
              },
            ),
          );
          const exitCode = yield* child.exitCode;
          return exitCode;
        }).pipe(Effect.scoped);

      assert.notEqual(yield* runPublish(["--dry-run"]), 0);
      assert.isFalse(yield* fs.exists(npmLog));

      yield* fs.writeFileString(path.join(packagesDir, "exodus.tgz"), "exodus");
      assert.equal(yield* runPublish(["--dry-run", "--tag", "nightly"]), 0);
      const invokedArgs = (yield* fs.readFileString(npmLog)).trim().split(/\r?\n/);
      assert.deepStrictEqual(invokedArgs, [
        "publish",
        "--access",
        "public",
        "--tag",
        "nightly",
        "--dry-run",
        path.join(packagesDir, "exodus.tgz"),
      ]);
    }),
  );
});
