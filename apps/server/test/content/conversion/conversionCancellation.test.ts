// @effect-diagnostics nodeBuiltinImport:off -- the fixture observes the lifetime of its own native child and scratch directories.
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { convertAuthorized } from "../../../src/content/conversion/FormatConversion.ts";
import * as tools from "../../../src/content/conversion/externalTools.ts";
import { layerTestAdmission } from "../../host/admission/resourceAdmission.testkit.ts";

// The executable fixture is a POSIX shebang script.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "native conversion cancellation",
  () => {
    it.live("drains the cancelled converter before another heavy conversion gets the slot", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-cancel-test-" });
        const fake = path.join(dir, "fixture");
        const ready = path.join(dir, "ready.json");
        yield* fs.writeFileString(
          fake,
          `#!${process.execPath}
const fs = require("node:fs");
const [source, output] = process.argv.slice(-2);
const ready = ${JSON.stringify(ready)};
if (fs.readFileSync(source,"utf8") === "first") {
  process.on("SIGTERM", () => setTimeout(() => process.exit(0), 150));
  setTimeout(() => process.exit(3), 4000); // Also bounds this fixture against the unpatched implementation.
  fs.writeFileSync(ready, JSON.stringify({pid: process.pid, cwd:process.cwd(), source}));
} else {
  const {pid,cwd,source} = JSON.parse(fs.readFileSync(ready));
  let active = true;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== "ESRCH") throw e; active = false; }
  fs.writeFileSync(output, JSON.stringify({ active, outputStaged:fs.existsSync(cwd), inputStaged:fs.existsSync(source) }));
}
`,
          { mode: 0o700 },
        );
        // Both calls use the production conversion entry point, changing only discovery. No multimedia tool is required.
        const discovery = vi.spyOn(tools, "probeExternalTools").mockImplementation(() =>
          Effect.succeed({
            ffmpeg: fake,
            libreoffice: undefined,
            pandoc: undefined,
            chrome: undefined,
          }),
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => discovery.mockRestore()));
        const nextRead = yield* Deferred.make<void>();
        const run = (text: string) => {
          let output: Uint8Array | undefined;
          const effect = convertAuthorized({
            claimedRoot: dir,
            authorizedRoots: [dir],
            homeDir: path.join(dir, "fixture-home"),
            sourceRelativePath: "input.wav",
            outputRelativePath: "out.mp3",
            from: "wav",
            to: "mp3",
            open: () =>
              Effect.succeed({
                read: () =>
                  text === "first"
                    ? Effect.succeed(Buffer.from(text))
                    : Deferred.succeed(nextRead, undefined).pipe(Effect.as(Buffer.from(text))),
                create: (bytes) =>
                  Effect.sync(() => {
                    output = bytes;
                  }),
              }),
          });
          return effect.pipe(
            Effect.asVoid,
            Effect.map(() => output),
            Effect.provide(NodeServices.layer),
          );
        };
        const first = yield* run("first").pipe(Effect.forkScoped);
        yield* Effect.callback<void, Error>((resume) => {
          const watcher = NodeFS.watch(dir, (_event, name) => {
            if (name === "ready.json") resume(Effect.void);
          });
          watcher.on("error", (error) => resume(Effect.fail(error)));
          void NodeFSP.access(ready).then(
            () => resume(Effect.void),
            () => undefined,
          );
          return Effect.sync(() => watcher.close());
        });
        const next = yield* run("second").pipe(Effect.forkScoped);
        yield* Deferred.await(nextRead);
        yield* Fiber.interrupt(first);
        const result = yield* Fiber.join(next);
        expect(JSON.parse(Buffer.from(result!).toString())).toEqual({
          active: false,
          outputStaged: false,
          inputStaged: false,
        });
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerTestAdmission(), NodeServices.layer))),
    );
  },
);
