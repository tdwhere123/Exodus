import {
  OfflineRestore,
  makeOfflineRestore,
} from "../../../platform/sqlite/backup/offlineRestore.ts";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, GlobalFlag } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import { awaitServiceLauncherStop } from "../../../host/connection/service/launcher/serviceLauncherClient.ts";
import { withDesktopGoogleCallbacks } from "../../../platform/http/desktopGoogleCallbacks.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import { awaitLauncherLoss } from "../../../host/connection/service/launcherWatch.ts";
import * as DatabaseMaintenance from "../../../host/diagnostics/maintenancePorts.ts";
import * as ProcessRunner from "../../../platform/process/processRunner.ts";
import * as AutomaticPort from "./automaticPort.ts";
import { CliDatabaseMaintenanceLayer, CliRunServer } from "../runtime/cliCompositionPorts.ts";
import {
  type CliServerFlags,
  resolveServerConfig,
  sharedServerCommandFlags,
} from "../runtime/config.ts";

const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

const runServerCommand = Effect.fn("server.runServerCommand")(function* (
  flags: CliServerFlags,
  options?: {
    readonly startupPresentation?: ServerConfig.StartupPresentation;
    readonly forceAutoBootstrapProjectFromCwd?: boolean;
    readonly rejectRunningServer?: boolean;
  },
) {
  // Before config resolution, which claims a port and creates directories.
  const runServer = yield* CliRunServer;
  const loadMaintenanceLayer = yield* CliDatabaseMaintenanceLayer;
  const maintenanceLayer = yield* loadMaintenanceLayer();
  const logLevel = yield* GlobalFlag.LogLevel;
  const selectAutomaticPort = yield* AutomaticPort.make.pipe(Effect.provide(ProcessRunner.layer));
  const config = yield* resolveServerConfig(flags, logLevel, { ...options, selectAutomaticPort });
  const offline = yield* makeOfflineRestore(config.baseDir);
  const run = Effect.raceFirst(
    runServer.pipe(
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(OfflineRestore, offline),
    ),
    awaitServiceLauncherStop().pipe(Effect.andThen(Effect.interrupt)),
  ).pipe(
    // Settings' Reclaim stops the server; repair once the database is closed, before the restart.
    Effect.ensuring(
      DatabaseMaintenance.runRequestedReclaim(config.dbPath).pipe(
        Effect.provide(maintenanceLayer),
        Effect.ensuring(offline.finish),
      ),
    ),
  );
  if (config.mode !== "desktop" || config.desktopBootstrapToken === undefined) return yield* run;
  return yield* Effect.raceFirst(
    config.desktopGoogleCallbackKey
      ? withDesktopGoogleCallbacks(run, config.desktopGoogleCallbackKey)
      : run,
    awaitLauncherLoss().pipe(
      // End like SIGTERM does (interrupt-only exit, so the runtime forces process exit).
      Effect.andThen(Effect.interrupt),
    ),
  );
});

export const runDefaultServerCommand = Effect.fn("server.runDefaultServerCommand")(function* (
  flags: CliServerFlags,
) {
  if (Option.isSome(flags.cwd)) {
    const cwd = flags.cwd.value.trim();
    const fs = yield* FileSystem.FileSystem;
    const platform = yield* HostProcess.Platform;
    const explicitPath =
      cwd === "." ||
      cwd === ".." ||
      cwd === "~" ||
      /[/\\]/.test(cwd) ||
      (platform === "win32" && /^[a-z]:/i.test(cwd));
    if (!explicitPath && (!(yield* fs.exists(cwd)) || (yield* fs.stat(cwd)).type !== "Directory")) {
      return yield* new CliError.UserError({
        cause: cwd,
        userMessage: `Unknown command ${yield* encodeCommand(cwd)}. Use "exodus --help" for commands or an explicit path such as "exodus ./my-project" for a new directory.`,
      });
    }
  }
  return yield* runServerCommand(flags, { rejectRunningServer: true });
});

export const startCommand = Command.make("start", { ...sharedServerCommandFlags }).pipe(
  Command.withDescription("Same as `exodus`."),
  Command.unlisted,
  Command.withHandler((flags) => runServerCommand(flags, { rejectRunningServer: true })),
);

// Serve never bootstraps a project, so it does not offer the flag that asks for one.
const { autoBootstrapProjectFromCwd: _, ...serveCommandFlags } = sharedServerCommandFlags;

export const serveCommand = Command.make("serve", serveCommandFlags).pipe(
  Command.withShortDescription("Run Exodus in this terminal, with no browser."),
  Command.withDescription(
    "Run Exodus in this terminal without opening a browser, and print pairing details. The background service runs this. To set up access from your other devices, run `exodus up`.",
  ),
  Command.withHandler((flags) =>
    runServerCommand(
      { ...flags, autoBootstrapProjectFromCwd: Option.none() },
      {
        startupPresentation: "headless",
        forceAutoBootstrapProjectFromCwd: false,
      },
    ),
  ),
);
