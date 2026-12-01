import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import { CommandAvailability, WindowsShellEnvironment } from "@exodus/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeOS from "node:os";
import { assert, expect, it, vi } from "vite-plus/test";

import {
  fixPath,
  hydratePosixHome,
  LoginShellExecFile,
  refreshWindowsPath,
  resolveBaseDir,
  type LoginShellExecFileReader,
} from "../../../src/platform/process/os-jank.ts";

it("hydrates HOME independently of a blank process HOME", () => {
  const originalHome = process.env.HOME;
  const env: NodeJS.ProcessEnv = { HOME: " " };

  try {
    process.env.HOME = " ";
    hydratePosixHome(env);
  } finally {
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
  }

  assert.equal(env.HOME, NodeOS.userInfo().homedir);
});

it("preserves an explicitly configured HOME", () => {
  const env: NodeJS.ProcessEnv = { HOME: "/custom/home" };

  hydratePosixHome(env, () => {
    throw new Error("HOME lookup should not run");
  });

  assert.equal(env.HOME, "/custom/home");
});

const loginShellCapture = (lines: ReadonlyArray<string>): LoginShellExecFileReader =>
  vi.fn<LoginShellExecFileReader>(() => lines.join("\n"));

const posixFixPath = (
  env: NodeJS.ProcessEnv,
  execFile: LoginShellExecFileReader,
  platform: "linux" | "darwin" = "linux",
) =>
  fixPath().pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Environment, env),
    Effect.provideService(LoginShellExecFile, execFile),
    Effect.provide(NodeServices.layer),
  );

effectIt.effect("hydrates PATH when the desktop handoff is absent", () =>
  Effect.gen(function* () {
    const probe = loginShellCapture([
      "__EXODUS_ENV_PATH_START__",
      "/opt/tools/bin",
      "__EXODUS_ENV_PATH_END__",
    ]);
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/bash", PATH: "/usr/bin" };

    yield* posixFixPath(env, probe);

    assert.equal(probe.mock.calls.length, 1);
    assert.equal(env.PATH, "/opt/tools/bin:/usr/bin");
  }),
);

const timedOut = (file: string) =>
  Object.assign(new Error(`spawnSync ${file} ETIMEDOUT`), { code: "ETIMEDOUT" });

effectIt.effect("waits longer for a login shell that times out at startup", () =>
  Effect.gen(function* () {
    const probe = vi.fn<LoginShellExecFileReader>((file, _args, options) => {
      // This profile takes 8 seconds while the machine is under load.
      if ((options?.timeout ?? 0) < 8_000) throw timedOut(String(file));
      return "__EXODUS_ENV_PATH_START__\n/opt/tools/bin\n__EXODUS_ENV_PATH_END__\n";
    });
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };

    yield* posixFixPath(env, probe);

    assert.equal(env.PATH, "/opt/tools/bin:/usr/bin");
  }),
);

effectIt.effect("waits longer for only one hung login shell", () =>
  Effect.gen(function* () {
    const probe = vi.fn<LoginShellExecFileReader>((file) => {
      throw timedOut(String(file));
    });
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };

    yield* posixFixPath(env, probe);

    const timeouts = probe.mock.calls.map(([, , options]) => options?.timeout);
    assert.equal(timeouts.filter((timeout) => (timeout ?? 0) > 5_000).length, 1);
    assert.equal(env.PATH, "/usr/bin");
  }),
);

effectIt.effect("keeps mise's PATH record with the login shell PATH", () =>
  Effect.gen(function* () {
    const probe = loginShellCapture([
      "__EXODUS_ENV_PATH_START__",
      "/home/me/.local/bin:/mise/installs/claude/latest:/mise/shims",
      "__EXODUS_ENV_PATH_END__",
      "__EXODUS_ENV___MISE_DIFF_START__",
      "mise-diff",
      "__EXODUS_ENV___MISE_DIFF_END__",
    ]);
    const env: NodeJS.ProcessEnv = { SHELL: "/bin/bash", PATH: "/usr/bin" };

    yield* posixFixPath(env, probe);

    assert.equal(env.__MISE_DIFF, "mise-diff");
  }),
);

effectIt.effect(
  "hydrates missing JAVA_HOME and feature flags from the login shell and keeps explicit ones",
  () =>
    Effect.gen(function* () {
      const probe = loginShellCapture([
        "__EXODUS_ENV_PATH_START__",
        "/opt/homebrew/bin",
        "__EXODUS_ENV_PATH_END__",
        "__EXODUS_ENV_JAVA_HOME_START__",
        "/opt/homebrew/opt/openjdk@17",
        "__EXODUS_ENV_JAVA_HOME_END__",
        "__EXODUS_ENV_EXODUS_FEATURE_FLAGS_START__",
        "tanstack_source",
        "__EXODUS_ENV_EXODUS_FEATURE_FLAGS_END__",
      ]);
      const missing: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: "/usr/bin" };
      const explicit: NodeJS.ProcessEnv = {
        SHELL: "/bin/zsh",
        PATH: "/usr/bin",
        JAVA_HOME: "/custom/jdk",
        EXODUS_FEATURE_FLAGS: "",
      };

      for (const env of [missing, explicit]) {
        yield* posixFixPath(env, probe, "darwin");
      }

      assert.equal(missing.JAVA_HOME, "/opt/homebrew/opt/openjdk@17");
      assert.equal(explicit.JAVA_HOME, "/custom/jdk");
      assert.equal(missing.EXODUS_FEATURE_FLAGS, "tanstack_source");
      assert.equal(explicit.EXODUS_FEATURE_FLAGS, "");
    }),
);

effectIt.effect("replaces a Path-spelled Windows PATH instead of adding a second key", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { Path: "C:\\Windows" };

    yield* fixPath().pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(WindowsShellEnvironment, () => Effect.succeed({ PATH: "C:\\Tools" })),
      Effect.provideService(CommandAvailability, () => Effect.succeed(true)),
      Effect.provide(NodeServices.layer),
    );

    assert.deepEqual(env, { PATH: "C:\\Tools;C:\\Windows" });
  }),
);

effectIt.effect("adds a directory an installer wrote to the registry after launch", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { Path: "C:\\Tools;C:\\Windows" };
    const installed = "C:\\Users\\me\\AppData\\Local\\cursor-agent";

    yield* refreshWindowsPath().pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(WindowsShellEnvironment, () =>
        Effect.succeed({ PATH: `C:\\Windows;${installed}` }),
      ),
    );

    assert.deepEqual(env, { PATH: `C:\\Tools;C:\\Windows;${installed}` });
  }),
);

effectIt.effect(
  "falls back to the Exodus home when configured paths could reach protected state",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-home-" });
      const upstream = path.join(home, ".t3");
      const dangling = path.join(home, "dangling");
      const defaultHome = path.join(home, ".exodus");
      const resolve = (raw?: string) =>
        resolveBaseDir(raw).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      for (const name of [".t3", ".pi", ".codex", ".claude"]) {
        const root = path.join(home, name);
        const alias = path.join(home, `alias-${name}`);
        yield* fs.makeDirectory(path.join(root, "userdata"), { recursive: true });
        yield* fs.symlink(root, alias);
        for (const raw of [
          `~/${name}`,
          `~/${name}/sub`,
          root,
          alias,
          path.join(alias, "missing"),
        ]) {
          expect(yield* resolve(raw)).toBe(defaultHome);
        }
      }
      yield* fs.symlink(path.join(upstream, "missing"), dangling);
      expect(yield* resolve(path.join(dangling, "sub"))).toBe(defaultHome);
      expect(yield* resolve("~/.t3-sibling/missing")).toBe(
        path.join(home, ".t3-sibling", "missing"),
      );

      yield* fs.makeDirectory(defaultHome);
      yield* fs.symlink(path.join(upstream, "userdata"), path.join(defaultHome, "dev"));
      expect(
        (yield* resolveBaseDir(undefined, true).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.flip,
        )).message,
      ).toContain("isolated --base-dir");
      yield* fs.symlink(path.join(upstream, "userdata"), path.join(defaultHome, "userdata"));
      expect((yield* resolve().pipe(Effect.flip)).message).toContain("isolated --base-dir");
    }).pipe(Effect.provide(NodeServices.layer)),
);
