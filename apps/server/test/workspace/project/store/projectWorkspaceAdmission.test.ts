import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { projectWorkspaceRejection } from "../../../../src/access/policy/PolicyEngine.ts";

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

it.effect(
  "allows <baseDir>/scratch only when allowManagedScratchRoot is set and still rejects sibling/sensitive directories",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-adm-scratch-home-" });
      const customBaseDir = yield* fs.makeTempDirectoryScoped({
        prefix: "exodus-adm-scratch-base-",
      });
      const scratchDir = path.join(customBaseDir, "scratch");
      const siblingDir = path.join(customBaseDir, "other");
      yield* fs.makeDirectory(scratchDir, { recursive: true });
      yield* fs.makeDirectory(siblingDir, { recursive: true });

      const layer = Layer.mergeAll(
        Layer.succeed(HostProcess.HomeDirectory, homeDir),
        ServerConfig.ServerConfig.layerTest(process.cwd(), customBaseDir).pipe(
          Layer.provide(NodeServices.layer),
        ),
      );

      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        yield* fs.makeDirectory(config.secretsDir, { recursive: true });
        yield* fs.makeDirectory(config.workflowsDir, { recursive: true });

        // Without internal opt-in, <baseDir>/scratch is still rejected.
        expect(yield* projectWorkspaceRejection(scratchDir)).toBeDefined();

        // With internal opt-in, exact <baseDir>/scratch is allowed.
        expect(
          yield* projectWorkspaceRejection(scratchDir, { allowManagedScratchRoot: true }),
        ).toBeUndefined();

        // Even with internal opt-in, baseDir, sensitive dirs, siblings, and ~ remain rejected.
        expect(
          yield* projectWorkspaceRejection(config.baseDir, { allowManagedScratchRoot: true }),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection(config.stateDir, { allowManagedScratchRoot: true }),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection(config.secretsDir, { allowManagedScratchRoot: true }),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection(config.workflowsDir, { allowManagedScratchRoot: true }),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection(siblingDir, { allowManagedScratchRoot: true }),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection(homeDir, { allowManagedScratchRoot: true }),
        ).toBeDefined();
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.skipIf(!symlinksSupported)(
  "rejects <baseDir>/scratch when symlinked to a sensitive directory even with allowManagedScratchRoot",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-adm-slink-home-" });
      const customBaseDir = yield* fs.makeTempDirectoryScoped({
        prefix: "exodus-adm-slink-base-",
      });
      const layer = Layer.mergeAll(
        Layer.succeed(HostProcess.HomeDirectory, homeDir),
        ServerConfig.ServerConfig.layerTest(process.cwd(), customBaseDir).pipe(
          Layer.provide(NodeServices.layer),
        ),
      );
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        yield* fs.makeDirectory(config.secretsDir, { recursive: true });
        const scratchLink = path.join(config.baseDir, "scratch");
        yield* fs.symlink(config.secretsDir, scratchLink);
        expect(
          yield* projectWorkspaceRejection(scratchLink, { allowManagedScratchRoot: true }),
        ).toBeDefined();
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "allows <baseDir>/projects/<child> only when allowManagedNamedProject is set and rejects external callers and <baseDir>/projects itself",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-adm-named-home-" });
      const customBaseDir = yield* fs.makeTempDirectoryScoped({
        prefix: "exodus-adm-named-base-",
      });
      const projectsRoot = path.join(customBaseDir, "projects");
      const namedProjectDir = path.join(projectsRoot, "demo-app");
      yield* fs.makeDirectory(namedProjectDir, { recursive: true });

      const layer = Layer.mergeAll(
        Layer.succeed(HostProcess.HomeDirectory, homeDir),
        ServerConfig.ServerConfig.layerTest(process.cwd(), customBaseDir).pipe(
          Layer.provide(NodeServices.layer),
        ),
      );

      yield* Effect.gen(function* () {
        // Without internal opt-in, <baseDir>/projects/<child> MUST be rejected.
        expect(yield* projectWorkspaceRejection(namedProjectDir)).toBeDefined();
        expect(yield* projectWorkspaceRejection(projectsRoot)).toBeDefined();

        // With internal opt-in, strict child <baseDir>/projects/<child> is allowed,
        // while <baseDir>/projects itself remains rejected.
        expect(
          yield* projectWorkspaceRejection(namedProjectDir, { allowManagedNamedProject: true }),
        ).toBeUndefined();
        expect(
          yield* projectWorkspaceRejection(projectsRoot, { allowManagedNamedProject: true }),
        ).toBeDefined();
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "rejects desktop credential directories on macOS and Windows (including relocated env roots) while allowing same-name prefixes",
  () =>
    Effect.gen(function* () {
      const darwinLayer = Layer.mergeAll(
        NodePath.layerPosix,
        FileSystem.layerNoop({
          realPath: (target) => Effect.succeed(target),
        }),
        Layer.succeed(HostProcess.Platform, "darwin"),
        Layer.succeed(HostProcess.HomeDirectory, "/Users/Alice"),
        Layer.succeed(HostProcess.Environment, {}),
      );

      yield* Effect.gen(function* () {
        expect(yield* projectWorkspaceRejection("~/Library/Keychains")).toBeDefined();
        expect(yield* projectWorkspaceRejection("/Users/Alice/Library/Keychains")).toBeDefined();
        expect(
          yield* projectWorkspaceRejection("/users/alice/library/keychains/login.keychain-db"),
        ).toBeDefined();
        expect(yield* projectWorkspaceRejection("~/Library/Keychains-notes")).toBeUndefined();
        expect(
          yield* projectWorkspaceRejection("/Users/Alice/Library/CloudStorage/My Notes"),
        ).toBeUndefined();
      }).pipe(Effect.provide(darwinLayer));

      const winLayer = Layer.mergeAll(
        NodePath.layerWin32,
        FileSystem.layerNoop({
          realPath: (target) => Effect.succeed(target),
        }),
        Layer.succeed(HostProcess.Platform, "win32"),
        Layer.succeed(HostProcess.HomeDirectory, "C:\\Users\\Alice"),
        Layer.succeed(HostProcess.Environment, {
          appdata: "D:\\Profiles\\Alice\\Roaming",
          LOCALAPPDATA: "E:\\Profiles\\Alice\\Local",
        }),
      );

      yield* Effect.gen(function* () {
        expect(
          yield* projectWorkspaceRejection(
            "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Protect",
          ),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection(
            "c:/users/alice/appdata/roaming/microsoft/credentials/item",
          ),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection(
            "C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Credentials",
          ),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection("D:\\Profiles\\Alice\\Roaming\\Microsoft\\Protect"),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection("d:\\profiles\\alice\\roaming\\microsoft\\credentials"),
        ).toBeDefined();
        expect(
          yield* projectWorkspaceRejection("E:\\Profiles\\Alice\\Local\\Microsoft\\Credentials"),
        ).toBeDefined();

        expect(
          yield* projectWorkspaceRejection(
            "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Protect-backup",
          ),
        ).toBeUndefined();
        expect(
          yield* projectWorkspaceRejection("D:\\Profiles\\Alice\\Roaming\\Microsoft\\Credentials2"),
        ).toBeUndefined();
        expect(
          yield* projectWorkspaceRejection(
            "E:\\Profiles\\Alice\\Local\\Microsoft\\Credentials-dev",
          ),
        ).toBeUndefined();
        expect(
          yield* projectWorkspaceRejection("E:\\Profiles\\Alice\\Local\\Temp\\my-app"),
        ).toBeUndefined();
      }).pipe(Effect.provide(winLayer));
    }),
);
