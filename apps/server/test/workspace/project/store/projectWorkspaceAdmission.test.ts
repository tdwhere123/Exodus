import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { projectWorkspaceRejection } from "../../../../src/workspace/project/store/projectWorkspaceAdmission.ts";

it.effect(
  "rejects home directory, ~/.exodus, ~/.t3, and active ServerConfig directories while allowing subprojects under ~",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-admission-home-" });
      const customBaseDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-admission-base-" });
      const subProject = path.join(homeDir, "projects", "my-app");
      yield* fs.makeDirectory(subProject, { recursive: true });
      yield* fs.makeDirectory(path.join(homeDir, ".exodus", "workflows"), { recursive: true });
      yield* fs.makeDirectory(path.join(homeDir, ".t3"), { recursive: true });

      const layer = Layer.mergeAll(
        Layer.succeed(HostProcess.HomeDirectory, homeDir),
        ServerConfig.ServerConfig.layerTest(process.cwd(), customBaseDir).pipe(
          Layer.provide(NodeServices.layer),
        ),
      );

      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;

        // ~ itself contains ~/.exodus and ~/.t3 -> must be rejected.
        expect(yield* projectWorkspaceRejection("~")).toBeDefined();
        expect(yield* projectWorkspaceRejection(homeDir)).toBeDefined();

        // ~/.exodus and subdirectories -> must be rejected.
        expect(yield* projectWorkspaceRejection("~/.exodus")).toBeDefined();
        expect(yield* projectWorkspaceRejection(path.join(homeDir, ".exodus"))).toBeDefined();
        expect(
          yield* projectWorkspaceRejection(path.join(homeDir, ".exodus", "workflows")),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection(path.join(homeDir, ".exodus-release")),
        ).toBeDefined();

        // ~/.t3 -> must keep legacy T3 message.
        expect(yield* projectWorkspaceRejection(path.join(homeDir, ".t3"))).toContain(
          "legacy T3 data directory",
        );

        // Active ServerConfig paths -> must be rejected.
        expect(yield* projectWorkspaceRejection(config.baseDir)).toBeDefined();
        expect(yield* projectWorkspaceRejection(config.stateDir)).toBeDefined();
        expect(yield* projectWorkspaceRejection(config.secretsDir)).toBeDefined();
        expect(yield* projectWorkspaceRejection(config.workflowsDir)).toBeDefined();

        // Legitimate subproject directory under ~ -> must be allowed!
        expect(yield* projectWorkspaceRejection(subProject)).toBeUndefined();
        expect(yield* projectWorkspaceRejection("~/projects/my-app")).toBeUndefined();
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.skipIf(!symlinksSupported)("rejects symlinks that resolve to ~ or ~/.exodus", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-adm-link-home-" });
    const externalDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-adm-link-ext-" });
    const exodusDir = path.join(homeDir, ".exodus");
    yield* fs.makeDirectory(exodusDir, { recursive: true });

    const linkToHome = path.join(externalDir, "home-alias");
    const linkToExodus = path.join(externalDir, "exodus-alias");
    yield* fs.symlink(homeDir, linkToHome);
    yield* fs.symlink(exodusDir, linkToExodus);

    yield* Effect.gen(function* () {
      expect(yield* projectWorkspaceRejection(linkToHome)).toBeDefined();
      expect(yield* projectWorkspaceRejection(linkToExodus)).toBeDefined();
    }).pipe(Effect.provideService(HostProcess.HomeDirectory, homeDir));
  }).pipe(Effect.provide(NodeServices.layer)),
);
