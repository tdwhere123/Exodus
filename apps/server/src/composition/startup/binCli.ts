import * as Migrations from "./migrations/Migrations.ts";
import "../drivers/driverMetadata.ts";
import { doctorCommand } from "../../transport/cli/commands/doctor.ts";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Argument, Command, TerminalCapabilities } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import * as NetService from "@exodus/shared/Net";
import * as References from "effect/References";
import { FetchHttpClient } from "effect/http";
import packageJson from "../../../package.json" with { type: "json" };
import * as ServerOwnership from "../../host/connection/service/serverOwnership.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import {
  CliCompositionRuntimeError,
  CliDatabaseMaintenanceLayer,
  CliProjectServiceLayer,
  CliRunServer,
} from "../../transport/cli/runtime/cliCompositionPorts.ts";
import { authCommand } from "../../transport/cli/auth/auth.ts";
import { environmentCommand } from "../../transport/cli/runtime/environment.ts";
import { appCommand } from "../../transport/cli/runtime/app.ts";
import { browserCommand } from "../../transport/cli/commands/browser.ts";
import { pairCommand } from "../../transport/cli/auth/pair.ts";
import { hasCloudPublicConfig } from "../../host/connection/relay/config/publicConfig.ts";
import {
  extendConnectionAttemptTimeout,
  keepOutboundFetchOnHttp1,
} from "../../platform/http/outboundHttp.ts";
import { sharedServerCommandFlags } from "../../transport/cli/runtime/config.ts";
import { projectCommand } from "../../transport/cli/commands/project.ts";
import { threadCommand } from "../../transport/cli/commands/thread.ts";
import { workflowCommand } from "../../transport/cli/commands/workflow.ts";
import {
  runDefaultServerCommand,
  serveCommand,
  startCommand,
} from "../../transport/cli/server/server.ts";
import { updateCommand } from "../../transport/cli/commands/update.ts";
import {
  confirmCliInstall,
  inTerminalForeground,
  installCommand,
  offerCliInstall,
} from "../../transport/cli/commands/install.ts";
import { uninstallCommand } from "../../transport/cli/commands/uninstall.ts";
import { runServiceLauncherCli } from "../../transport/cli/service/serviceLauncher.ts";
import { speechWorkerCommand } from "../../transport/cli/runtime/speechWorker.ts";
import { sshHelperCommand } from "../../transport/cli/commands/sshHelper.ts";
import { serviceCommand } from "../../transport/cli/service/service.ts";
import { servicePreflightCommand } from "../../transport/cli/service/servicePreflight.ts";
import { themeCommand } from "../../transport/cli/commands/theme.ts";
import { traceCommand } from "../../transport/cli/commands/trace.ts";
import { connectCommand, statusCommand, upCommand } from "../../transport/cli/server/up.ts";

// Help/version color follows TTY and NO_COLOR, not FORCE_COLOR. Test runners
// set FORCE_COLOR, and Effect's default snapshot would paint `--version`.
const layerCliTerminal = Layer.effect(
  TerminalCapabilities.TerminalCapabilities,
  Effect.gen(function* () {
    const noColor = yield* Config.option(Config.String("NO_COLOR"));
    const stdoutIsTerminal = process.stdout.isTTY === true;
    return {
      canColor: stdoutIsTerminal && Option.isNone(noColor),
      canAnimate: stdoutIsTerminal,
      canPrompt: process.stdin.isTTY === true && stdoutIsTerminal,
    };
  }),
);

const layerCliBaseRuntime = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  Migrations.layerSqliteMigrator,
  ServerOwnership.layerDatabaseOwnershipLock,
  layerCliTerminal,
);

const layerCliCompositionPorts = Layer.mergeAll(
  Layer.succeed(CliDatabaseMaintenanceLayer, () =>
    Effect.promise(() => import("../runtime/maintenance/DatabaseMaintenance.ts")).pipe(
      Effect.map(({ layer }) => layer.pipe(Layer.provide(NodeServices.layer))),
    ),
  ),
  Layer.succeed(
    CliRunServer,
    Effect.promise(() => import("./server.ts")).pipe(
      Effect.flatMap(({ runServer }) => runServer.pipe(Effect.provide(layerCliBaseRuntime))),
      Effect.mapError((cause) => new CliCompositionRuntimeError({ operation: "runServer", cause })),
    ),
  ),
  Layer.succeed(CliProjectServiceLayer, (config) =>
    Effect.promise(() =>
      Promise.all([
        import("../runtime/runtimeLayer.ts"),
        import("../../workspace/project/store/ProjectService.ts"),
        import("../../workspace/project/store/ProjectEnrichmentService.ts"),
        import("../../workspace/project/store/RepositoryIdentityResolver.ts"),
        import("../../workspace/project/store/ProjectFaviconResolver.ts"),
        import("../../workspace/files/fs/WorkspacePaths.ts"),
        import("../../workspace/project/store/ExodusProjectFileLoader.ts"),
        import("../../host/settings/serverSettings.ts"),
        import("../../access/secrets/ServerSecretStore.ts"),
        import("../../platform/sqlite/Sqlite.ts"),
      ]),
    ).pipe(
      Effect.map(
        ([
          RuntimeLayer,
          ProjectService,
          ProjectEnrichmentService,
          RepositoryIdentityResolver,
          ProjectFaviconResolver,
          WorkspacePaths,
          ExodusProjectFileLoader,
          ServerSettings,
          ServerSecretStore,
          SqlitePersistence,
        ]) =>
          RuntimeLayer.layerProjectService.pipe(
            Layer.provide(ProjectEnrichmentService.layer),
            Layer.provide(RepositoryIdentityResolver.layer),
            Layer.provide(
              ProjectFaviconResolver.layer.pipe(
                Layer.provide(WorkspacePaths.layer),
                Layer.provide(ExodusProjectFileLoader.layer),
              ),
            ),
            Layer.provide(WorkspacePaths.layer),
            Layer.provide(ServerSettings.layer.pipe(Layer.provide(ServerSecretStore.layer))),
            // Built after acquireServerOwnership; layerCliConfig would contend with this process's own lock.
            Layer.provide(SqlitePersistence.layerConfig),
            Layer.provide(ServerConfig.layer(config)),
            Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(layerCliBaseRuntime),
            Layer.catch((cause) =>
              Layer.effect(
                ProjectService.ProjectService,
                Effect.fail(new CliCompositionRuntimeError({ operation: "projectRuntime", cause })),
              ),
            ),
          ),
      ),
    ),
  ),
);

export const layerCliRuntime = Layer.merge(layerCliBaseRuntime, layerCliCompositionPorts);

const connectPublicConfigMissingMessage =
  "T3 Connect commands are unavailable: this build is missing T3 Connect public configuration.";

class ConnectPublicConfigMissingError extends CliError.UserError {
  override get message() {
    return connectPublicConfigMissingMessage;
  }
}

const connectUnavailableCommand = Command.make("connect", {
  command: Argument.String("command").pipe(Argument.variadic),
}).pipe(
  Command.withDescription("T3 Connect is unavailable in builds without public configuration."),
  Command.unlisted,
  Command.withHandler(() =>
    Effect.fail(
      new CliError.ShowHelp({
        commandPath: ["exodus", "connect"],
        errors: [new ConnectPublicConfigMissingError({ cause: connectPublicConfigMissingMessage })],
      }),
    ),
  ),
);

export const makeCli = ({ cloudEnabled = hasCloudPublicConfig } = {}) =>
  Command.make("exodus", { ...sharedServerCommandFlags }).pipe(
    Command.withDescription(
      "Run Exodus in this terminal and open it in your browser. To use it from your other devices, run `exodus up`.",
    ),
    Command.withHandler(runDefaultServerCommand),
    Command.withSubcommands([
      Command.make("help").pipe(
        Command.withDescription("Show command help."),
        Command.withHandler(() =>
          Effect.fail(new CliError.ShowHelp({ commandPath: ["exodus"], errors: [] })),
        ),
      ),
      startCommand,
      serveCommand,
      appCommand,
      pairCommand,
      authCommand,
      environmentCommand,
      browserCommand,
      projectCommand,
      threadCommand,
      workflowCommand,
      upCommand,
      statusCommand,
      serviceCommand,
      updateCommand,
      installCommand,
      uninstallCommand,
      // bin.ts runs the bare service invocation; this keeps flags and help working like other commands.
      Command.make("__service-launcher").pipe(
        Command.unlisted,
        // The launcher owns shutdown until its child exits; `runMain` would interrupt that shutdown.
        Command.withHandler(() => Effect.sync(() => void runServiceLauncherCli())),
      ),
      speechWorkerCommand,
      sshHelperCommand,

      servicePreflightCommand,
      themeCommand,
      traceCommand,
      doctorCommand,
      cloudEnabled ? connectCommand : connectUnavailableCommand,
    ]),
  );

export const cli = makeCli();

export function runCli() {
  extendConnectionAttemptTimeout();
  keepOutboundFetchOnHttp1();
  offerCliInstall({
    args: process.argv.slice(2),
    // A child started over IPC (a service launcher) has no one to answer.
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY) && process.send === undefined,
    foreground: inTerminalForeground,
    confirm: confirmCliInstall,
  }).pipe(
    // The offer handles its own errors; even an unexpected defect must not stop the command.
    Effect.catchDefect(() => Effect.succeed(true)),
    Effect.flatMap((proceed) =>
      proceed
        ? Command.run(cli, { version: packageJson.version })
        : Effect.sync(() => {
            process.exitCode = 130;
          }),
    ),
    Effect.scoped,
    Effect.provide(layerCliRuntime),
    NodeRuntime.runMain,
  );
}
