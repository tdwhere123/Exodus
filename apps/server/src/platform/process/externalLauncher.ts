import { expandHomePath } from "@exodus/provider-core/server/pathExpansion";
import {
  EDITORS,
  ExternalLauncherError,
  ExternalLauncherBrowserSpawnError,
  ExternalLauncherCommandNotFoundError,
  ExternalLauncherEditorSpawnError,
  ExternalLauncherRevealTargetMissingError,
  ExternalLauncherUnknownEditorError,
  ExternalLauncherUnsupportedEditorError,
  ExternalLauncherUnsupportedTargetError,
  type EditorId,
  type FileManagerRevealKind,
  type LaunchEditorInput,
} from "@exodus/contracts/workspace";
import { resolveEditorCommand } from "@exodus/shared/editor";
import * as HostProcess from "@exodus/shared/HostProcess";
import { isCommandAvailable, resolveSpawnCommand } from "@exodus/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeStaleWhileRevalidate } from "../clock/staleWhileRevalidate.ts";
import {
  buildBrowserLaunch,
  type EditorLaunch,
  escapePowerShellStringLiteral,
  fileManagerRevealKindForPlatform,
  normalizeWindowsFileManagerPath,
  powerShellFileManagerLaunch,
  type ProcessLaunch,
  readBrowserLaunchEnv,
  readCommandLookupEnv,
  readEditorEnv,
  readGraphicalSessionEnv,
  resolveCommandEditorArgs,
  resolveFileManagerRevealLaunch,
  resolvePowerShellPath,
  resolveUsableFileManagerCommand,
  resolveWindowsRoot,
  resolveWslFileManagerPath,
  WINDOWS_POWERSHELL_DETACHED,
  WINDOWS_SHIM_UNSAFE_ARG_PATTERN,
} from "./externalLauncherCommands.ts";
import { WindowsVerbatimSpawn } from "./windowsVerbatimSpawn.ts";

export {
  ExternalLauncherError,
  ExternalLauncherBrowserSpawnError,
  ExternalLauncherCommandNotFoundError,
  ExternalLauncherEditorSpawnError,
  ExternalLauncherRevealTargetMissingError,
  ExternalLauncherUnknownEditorError,
  ExternalLauncherUnsupportedEditorError,
  ExternalLauncherUnsupportedTargetError,
} from "@exodus/contracts/workspace";
export { resolveWslFileManagerPath, resolveWslPowerShellPath } from "./externalLauncherCommands.ts";
export type { LaunchEditorInput };

const buildAvailableEditors = Effect.fn("externalLauncher.buildAvailableEditors")(function* (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Effect.fn.Return<
  ReadonlyArray<EditorId>,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const available: EditorId[] = [];

  for (const editor of EDITORS) {
    if (editor.commands === null) {
      if ((yield* resolveUsableFileManagerCommand(platform, env)) !== undefined) {
        available.push(editor.id);
      }
      continue;
    }

    const command = yield* resolveEditorCommand(editor, env);
    if (Option.isSome(command)) {
      available.push(editor.id);
    }
  }

  return available;
});

const resolveBrowserLaunch = Effect.fn("externalLauncher.resolveBrowserLaunch")(function* (
  target: string,
) {
  const platform = yield* HostProcess.Platform;
  const env = yield* readBrowserLaunchEnv;
  return buildBrowserLaunch(target, platform, env);
});

const resolveAvailableEditors = Effect.fn("externalLauncher.resolveAvailableEditors")(function* () {
  const platform = yield* HostProcess.Platform;
  const env = yield* readEditorEnv();
  return yield* buildAvailableEditors(platform, env);
});

const resolveFileManagerRevealKind = Effect.fn("externalLauncher.resolveFileManagerRevealKind")(
  function* () {
    const platform = yield* HostProcess.Platform;
    const env = yield* readEditorEnv();
    return yield* fileManagerRevealKindForPlatform(platform, env);
  },
);

const EDITOR_DISCOVERY_CACHE_TTL = "60 seconds";

export class ExternalLauncher extends Context.Service<
  ExternalLauncher,
  {
    readonly resolveAvailableEditors: () => Effect.Effect<ReadonlyArray<EditorId>>;
    /** Requires file-manager in resolveAvailableEditors; Linux relies on its directory-handler probe. */
    readonly resolveFileManagerRevealKind: () => Effect.Effect<FileManagerRevealKind | undefined>;
    readonly launchBrowser: (target: string) => Effect.Effect<void, ExternalLauncherError>;
    readonly launchEditor: (input: LaunchEditorInput) => Effect.Effect<void, ExternalLauncherError>;
  }
>()("@exodus/server/platform/process/externalLauncher") {}

const resolveEditorLaunch = Effect.fn("resolveEditorLaunch")(function* (
  input: LaunchEditorInput,
): Effect.fn.Return<
  EditorLaunch,
  ExternalLauncherError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const platform = yield* HostProcess.Platform;
  const env = yield* readEditorEnv();
  yield* Effect.annotateCurrentSpan({
    "externalLauncher.editor": input.editor,
    "externalLauncher.cwd": input.cwd,
    "externalLauncher.platform": platform,
  });
  const editorDef = EDITORS.find((editor) => editor.id === input.editor);
  if (!editorDef) {
    return yield* new ExternalLauncherUnknownEditorError({ editor: input.editor });
  }

  const target = input.cwd;
  let position = input.position;
  if (editorDef.id === "zed" && position?.line !== undefined) {
    // Zed resolves existing paths before positions, so ambiguous spellings must stay literal.
    const collision =
      /:\d+(?=:|$)/.test(target) ||
      (yield* (yield* FileSystem.FileSystem)
        .exists(`${target}:${position.line}${position.column ? `:${position.column}` : ""}`)
        .pipe(Effect.orElseSucceed(() => true)));
    if (collision) position = {};
  }

  if (editorDef.commands) {
    const resolved = yield* resolveEditorCommand(editorDef, env);
    if (Option.isNone(resolved)) {
      return yield* new ExternalLauncherCommandNotFoundError({
        editor: editorDef.id,
        command: editorDef.commands[0],
      });
    }
    const { command, baseArgs } = resolved.value;
    const isDirectory =
      editorDef.launchStyle === "goto" &&
      (yield* (yield* FileSystem.FileSystem).stat(target).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      ));
    return {
      editor: editorDef.id,
      target: input.cwd,
      command,
      args: [
        ...baseArgs,
        ...resolveCommandEditorArgs(editorDef, target, isDirectory, input.projectRoot, position),
      ],
    };
  }

  if (editorDef.id !== "file-manager") {
    return yield* new ExternalLauncherUnsupportedEditorError({ editor: input.editor });
  }

  const command = yield* resolveUsableFileManagerCommand(platform, env);
  if (command === undefined) {
    return yield* new ExternalLauncherUnsupportedEditorError({ editor: input.editor });
  }

  if (input.reveal === true) {
    // Explorer answers /select of a missing path by opening its default folder, not the parent.
    const exists = yield* (yield* FileSystem.FileSystem)
      .exists(target)
      .pipe(Effect.orElseSucceed(() => true));
    if (!exists) {
      return yield* new ExternalLauncherRevealTargetMissingError({ editor: editorDef.id, target });
    }
    return yield* resolveFileManagerRevealLaunch(target, platform, env, command);
  }

  if (platform === "win32") {
    // ShellExecute honours replacement folder handlers that explorer.exe bypasses.
    return {
      ...powerShellFileManagerLaunch(
        target,
        `Invoke-Item -LiteralPath ${escapePowerShellStringLiteral(normalizeWindowsFileManagerPath(target))}`,
        resolvePowerShellPath(env),
      ),
      detached: WINDOWS_POWERSHELL_DETACHED,
    };
  }

  return {
    editor: editorDef.id,
    target,
    command,
    args:
      command === "explorer.exe" && env.WSL_DISTRO_NAME !== undefined
        ? [yield* resolveWslFileManagerPath(target, env.WSL_DISTRO_NAME)]
        : [target],
  };
});

const tryRevealLinuxItem = Effect.fn("externalLauncher.tryRevealLinuxItem")(
  function* (target: string) {
    const env = yield* readCommandLookupEnv;
    if (!(yield* isCommandAvailable("gdbus", { env }))) return false;

    const path = yield* Path.Path;
    const uri = yield* path.toFileUrl(target);
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const exitCode = yield* spawner.exitCode(
      ChildProcess.make(
        "gdbus",
        [
          "call",
          "--session",
          "--dest",
          "org.freedesktop.FileManager1",
          "--object-path",
          "/org/freedesktop/FileManager1",
          "--method",
          "org.freedesktop.FileManager1.ShowItems",
          // File URLs percent-encode the double quotes and backslashes GVariant would interpret.
          `["${uri.href}"]`,
          "",
        ],
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          // Timeout waits for scoped cleanup, even if the helper ignores SIGTERM.
          forceKillAfter: "1 second",
        },
      ),
    );
    return exitCode === 0;
  },
  Effect.timeout("2 seconds"),
  Effect.catchTags({
    BadArgument: () => Effect.succeed(false),
    PlatformError: () => Effect.succeed(false),
    TimeoutError: () => Effect.succeed(false),
  }),
);

// Stock Windows answers "none"; any other verb may be a replacement file manager, which only
// the PowerShell reveal honors. Reading stdout is about 600 ms faster than spawner.string here.
const hasStockWindowsFolderVerb = Effect.fn("externalLauncher.hasStockWindowsFolderVerb")(
  function* () {
    const env = yield* readBrowserLaunchEnv;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(
        `${resolveWindowsRoot(env)}\\System32\\reg.exe`,
        ["query", "HKCR\\Directory\\shell", "/ve"],
        { stdin: "ignore", stderr: "ignore" },
      ),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: "unbounded" },
    );
    return exitCode === 0 && /REG_SZ\s+none\s*$/im.test(stdout);
  },
  Effect.scoped,
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => false),
);

// Explorer parses /select itself, so it needs the argument verbatim rather than Node's quoting.
const revealWindowsItem = Effect.fn("externalLauncher.revealWindowsItem")(function* (
  target: string,
) {
  const command = `${resolveWindowsRoot(yield* readBrowserLaunchEnv)}\\explorer.exe`;
  const args = [`/select,"${normalizeWindowsFileManagerPath(target)}"`];
  yield* (yield* WindowsVerbatimSpawn)(command, args).pipe(
    Effect.mapError(
      (cause) =>
        new ExternalLauncherEditorSpawnError({
          editor: "file-manager",
          target,
          command,
          args,
          cause,
        }),
    ),
  );
});

const launchEditor = Effect.fn("externalLauncher.launchEditor")(function* (
  input: LaunchEditorInput,
  hasStockFolderVerb: Effect.Effect<boolean>,
) {
  // Clients send `~/` host paths as written, and launches run without a shell to expand them.
  const home = yield* HostProcess.HomeDirectory;
  const cwd = expandHomePath(input.cwd, home);
  const projectRoot =
    input.projectRoot === undefined ? undefined : expandHomePath(input.projectRoot, home);
  const launch = yield* resolveEditorLaunch({ ...input, cwd, projectRoot });
  if (input.editor === "file-manager" && input.reveal === true) {
    const platform = yield* HostProcess.Platform;
    if (
      platform === "linux" &&
      launch.command === "xdg-open" &&
      (yield* tryRevealLinuxItem(launch.target))
    ) {
      return;
    }
    if (platform === "win32" && (yield* hasStockFolderVerb)) {
      return yield* revealWindowsItem(launch.target);
    }
  }
  yield* launchEditorProcess(launch);
});

const launchAndUnref = Effect.fn("externalLauncher.launchAndUnref")(function* (
  launch: ProcessLaunch,
  onError: (cause: unknown) => ExternalLauncherError,
): Effect.fn.Return<void, ExternalLauncherError, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // Inherited ELECTRON_RUN_AS_NODE would make Electron apps opened by this launcher run as Node and exit.
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = yield* HostProcess.Environment;
  const command = ChildProcess.make(launch.command, launch.args, {
    ...launch.options,
    env: { ...env, ...launch.options.env },
    extendEnv: false,
  });

  yield* spawner.spawn(command).pipe(
    Effect.flatMap((handle) => handle.unref),
    Effect.asVoid,
    Effect.scoped,
    Effect.mapError(onError),
  );
});

const launchBrowser = Effect.fn("externalLauncher.launchBrowser")(function* (
  target: string,
): Effect.fn.Return<void, ExternalLauncherError, ChildProcessSpawner.ChildProcessSpawner> {
  const launch = yield* resolveBrowserLaunch(target);
  return yield* launchAndUnref(
    launch,
    (cause) =>
      new ExternalLauncherBrowserSpawnError({
        target,
        command: launch.command,
        args: launch.args,
        cause,
      }),
  );
});

const launchEditorProcess = Effect.fn("externalLauncher.launchEditorProcess")(function* (
  launch: EditorLaunch,
): Effect.fn.Return<
  void,
  ExternalLauncherError,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const env = yield* readCommandLookupEnv;
  if (!(yield* isCommandAvailable(launch.command, { env }))) {
    return yield* new ExternalLauncherCommandNotFoundError({
      editor: launch.editor,
      command: launch.command,
    });
  }

  const spawnCommand = yield* resolveSpawnCommand(launch.command, launch.args, { env });
  if (spawnCommand.shell && launch.args.some((arg) => WINDOWS_SHIM_UNSAFE_ARG_PATTERN.test(arg))) {
    return yield* new ExternalLauncherUnsupportedTargetError({ editor: launch.editor });
  }
  yield* launchAndUnref(
    {
      command: spawnCommand.command,
      args: spawnCommand.args,
      options: {
        detached: launch.detached ?? true,
        shell: spawnCommand.shell,
        env: yield* readGraphicalSessionEnv(),
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    },
    (cause) =>
      new ExternalLauncherEditorSpawnError({
        editor: launch.editor,
        target: launch.target,
        command: spawnCommand.command,
        args: spawnCommand.args,
        cause,
      }),
  );
});

/** @public */
export const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const provideCommandResolutionServices = <A, E, R>(
    effect: Effect.Effect<A, E, R | FileSystem.FileSystem | Path.Path>,
  ) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const cachedAvailableEditors = yield* makeStaleWhileRevalidate(
    provideCommandResolutionServices(resolveAvailableEditors()).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
    EDITOR_DISCOVERY_CACHE_TTL,
  );
  const cachedFileManagerRevealKind = yield* makeStaleWhileRevalidate(
    provideCommandResolutionServices(resolveFileManagerRevealKind()).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
    EDITOR_DISCOVERY_CACHE_TTL,
  );
  const cachedStockWindowsFolderVerb = yield* makeStaleWhileRevalidate(
    hasStockWindowsFolderVerb().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
    EDITOR_DISCOVERY_CACHE_TTL,
  );

  // Forwarders retain the underlying launcher and discovery spans.
  return ExternalLauncher.of({
    resolveAvailableEditors: Effect.fnUntraced(function* () {
      return yield* cachedAvailableEditors;
    }),
    resolveFileManagerRevealKind: Effect.fnUntraced(function* () {
      return yield* cachedFileManagerRevealKind;
    }),
    launchBrowser: Effect.fnUntraced(
      function* (target) {
        return yield* launchBrowser(target);
      },
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
    launchEditor: Effect.fnUntraced(
      function* (input) {
        return yield* provideCommandResolutionServices(
          launchEditor(input, cachedStockWindowsFolderVerb),
        );
      },
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  });
});

export const layer = Layer.effect(ExternalLauncher, make);
