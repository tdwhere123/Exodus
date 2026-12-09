import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { probeExternalTools, runPandoc } from "../../../src/content/conversion/externalTools.ts";

it.effect(
  "discovers only native Windows conversion binaries, refreshes installed tools, and never requires a locator executable",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped();
      const target = path.join(cwd, "pandoc.exe");
      const script = path.join(cwd, "pandoc.cmd");
      yield* fs.writeFileString(script, "");
      const probe = probeExternalTools().pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Environment, { PATH: cwd, PATHEXT: ".CMD;.EXE" }),
      );
      expect((yield* probe).pandoc).toBeUndefined();
      yield* fs.writeFileString(target, "");
      expect((yield* probe).pandoc).toBe(target);
      const denied = yield* runPandoc(script, "source", "rst", "markdown").pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.flip,
      );
      expect(denied).toMatchObject({ code: "CONVERSION_FAILED", tool: "pandoc" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
