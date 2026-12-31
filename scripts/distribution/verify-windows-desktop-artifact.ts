#!/usr/bin/env node

// Runs the native-load probes a cross-built Windows desktop artifact skipped,
// on a host of the target's architecture.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import { verifyPiNativeSearchAsar } from "./native-search/pi-native-search.ts";
import { Command, Flag } from "effect/cli";

import {
  resolveDesktopProductName,
  WindowsPackagedPayloadValidationError,
  validateWindowsPackagedVariant,
  verifyWindowsPackagedRuntime,
} from "./build-desktop-artifact.ts";

const verifyWindowsDesktopArtifactCli = Command.make("verify-windows-desktop-artifact", {
  appDir: Flag.String("app-dir").pipe(
    Flag.withDescription("The electron-builder `win-<arch>-unpacked` directory."),
  ),
  arch: Flag.Literals("arch", ["arm64", "x64"] as const),
  buildVersion: Flag.String("build-version").pipe(
    Flag.withDescription("The artifact's build version."),
  ),
  windowsVariant: Flag.Literals("windows-variant", ["native", "wsl2"] as const),
  expectedWslSha256: Flag.String("expected-wsl-sha256").pipe(Flag.optional),
  verbose: Flag.Boolean("verbose").pipe(Flag.withDefault(false)),
}).pipe(
  Command.withDescription("Verify a Windows desktop artifact's packaged natives load."),
  Command.withHandler(
    ({ appDir, arch, buildVersion, windowsVariant, expectedWslSha256, verbose }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const expectWslRuntime = windowsVariant === "wsl2";
        const expectedWslArchiveSha256 = Option.getOrUndefined(expectedWslSha256);
        if (
          expectWslRuntime
            ? expectedWslArchiveSha256 === undefined ||
              !/^[a-f0-9]{64}$/.test(expectedWslArchiveSha256)
            : expectedWslArchiveSha256 !== undefined
        ) {
          return yield* new WindowsPackagedPayloadValidationError({
            reason: "windows-edition-invalid",
            packagedAppDir: appDir,
            cause: new Error(
              "The WSL2 edition requires the independent release archive SHA-256; native must not supply it.",
            ),
          });
        }
        yield* validateWindowsPackagedVariant({
          packagedAppDir: appDir,
          targetArch: arch,
          appVersion: buildVersion,
          expectWslRuntime,
          ...(expectedWslArchiveSha256 === undefined ? {} : { expectedWslArchiveSha256 }),
        });
        yield* verifyPiNativeSearchAsar(path.join(appDir, "resources", "server.asar"), "win", arch);
        yield* verifyWindowsPackagedRuntime({
          packagedAppDir: appDir,
          appExecutableName: `${resolveDesktopProductName()}.exe`,
          targetArch: arch,
          verbose,
        });
        yield* Effect.log(`[verify-windows-desktop-artifact] ${appDir} passed.`);
      }),
  ),
);

// No import.meta.main guard: CI bundles this file into one module together with
// build-desktop-artifact.ts, whose own guard is defined false in that bundle.
Command.run(verifyWindowsDesktopArtifactCli, { version: "0.0.0" }).pipe(
  Effect.scoped,
  Effect.provide(Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer)),
  NodeRuntime.runMain,
);
