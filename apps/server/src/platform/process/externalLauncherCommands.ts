// Platform-specific command, environment, and reveal resolution for ExternalLauncher.
import * as NodePath from "@effect/platform-node/NodePath";
import {
  type EDITORS,
  type EditorId,
  type FileManagerRevealKind,
  type LaunchEditorInput,
} from "@exodus/contracts/workspace";
import { isCommandAvailable } from "@exodus/shared/shell";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@exodus/shared/HostProcess";

export interface EditorLaunch {
  readonly editor: EditorId;
  readonly target: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly detached?: boolean;
}

export interface ProcessLaunch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly options: ChildProcess.CommandOptions;
}

interface TargetPathAndPosition {
  readonly path: string;
  readonly line: string;
  readonly column: Option.Option<string>;
}

// cmd shims reparse %* after escaping is gone; newlines and quotes can expose shell operators.
export const WINDOWS_SHIM_UNSAFE_ARG_PATTERN = /[\u0000-\u001f\u007f"]/;
const TARGET_WITH_POSITION_PATTERN = /^(.*?):(\d+)(?::(\d+))?$/;
const POWERSHELL_ARGUMENTS_PREFIX = [
  "-NoProfile",
  "-NonInteractive",
  "-ExecutionPolicy",
  "Bypass",
  "-EncodedCommand",
] as const;

// Detached Windows PowerShell exits 0 without executing; only WSL interop keeps detached launches.
export const WINDOWS_POWERSHELL_DETACHED = false;

const DETACHED_IGNORE_STDIO_OPTIONS = {
  detached: true,
  stdin: "ignore",
  stdout: "ignore",
  stderr: "ignore",
} as const satisfies ChildProcess.CommandOptions;

// WSL automount roots vary; resolve PowerShell via PATH to match launchEditor's availability check.
const WSL_POWERSHELL_COMMAND = "powershell.exe";
// xdg-open needs an inode/directory handler or detached launches silently fail.
// Bound xdg-mime below discovery's timeout so a hung probe drops only the file manager.
const LINUX_DIRECTORY_HANDLER_PROBE_TIMEOUT = "2 seconds";

const GRAPHICAL_SESSION_ENV_KEYS: ReadonlySet<string> = new Set([
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
]);

const compactEnv = (input: Record<string, Option.Option<string>>): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(input).flatMap(([key, value]) =>
      Option.match(value, {
        onNone: () => [],
        onSome: (resolved) => [[key, resolved]],
      }),
    ),
  );

const BrowserLaunchEnvConfig = Config.all({
  SYSTEMROOT: Config.String("SYSTEMROOT").pipe(Config.option),
  windir: Config.String("windir").pipe(Config.option),
  WSL_DISTRO_NAME: Config.String("WSL_DISTRO_NAME").pipe(Config.option),
  WSL_INTEROP: Config.String("WSL_INTEROP").pipe(Config.option),
  SSH_CONNECTION: Config.String("SSH_CONNECTION").pipe(Config.option),
  SSH_TTY: Config.String("SSH_TTY").pipe(Config.option),
  container: Config.String("container").pipe(Config.option),
  DISPLAY: Config.String("DISPLAY").pipe(Config.option),
  WAYLAND_DISPLAY: Config.String("WAYLAND_DISPLAY").pipe(Config.option),
}).pipe(Config.map(compactEnv));

const CommandLookupEnvConfig = Config.all({
  PATH: Config.String("PATH").pipe(Config.option),
  Path: Config.String("Path").pipe(Config.option),
  path: Config.String("path").pipe(Config.option),
  PATHEXT: Config.String("PATHEXT").pipe(Config.option),
  HOME: Config.String("HOME").pipe(Config.option),
  LOCALAPPDATA: Config.String("LOCALAPPDATA").pipe(Config.option),
  ProgramFiles: Config.String("ProgramFiles").pipe(Config.option),
  ProgramW6432: Config.String("ProgramW6432").pipe(Config.option),
  XDG_DATA_HOME: Config.String("XDG_DATA_HOME").pipe(Config.option),
  "ProgramFiles(x86)": Config.String("ProgramFiles(x86)").pipe(Config.option),
}).pipe(Config.map(compactEnv));

export const readBrowserLaunchEnv = BrowserLaunchEnvConfig.pipe(Effect.orElseSucceed(() => ({})));
export const readCommandLookupEnv = CommandLookupEnvConfig.pipe(Effect.orElseSucceed(() => ({})));

function parseTargetPathAndPosition(target: string): Option.Option<TargetPathAndPosition> {
  const match = TARGET_WITH_POSITION_PATTERN.exec(target);
  if (!match?.[1] || !match[2]) {
    return Option.none();
  }

  return Option.some({
    path: match[1],
    line: match[2],
    column: Option.fromUndefinedOr(match[3]),
  });
}

export function resolveCommandEditorArgs(
  editor: (typeof EDITORS)[number],
  target: string,
  isDirectory: boolean,
  projectRoot: string | undefined,
  position: LaunchEditorInput["position"],
): ReadonlyArray<string> {
  const parsedTarget =
    position === undefined
      ? parseTargetPathAndPosition(target)
      : Option.fromUndefinedOr(position.line).pipe(
          Option.map((line) => ({
            path: target,
            line: String(line),
            column: Option.fromUndefinedOr(position.column).pipe(Option.map(String)),
          })),
        );
  const positionedTarget = Option.match(parsedTarget, {
    onNone: () => target,
    onSome: ({ path, line, column }) => [path, line, ...Option.toArray(column)].join(":"),
  });

  switch (editor.launchStyle) {
    case "direct-path":
      return [positionedTarget];
    case "goto":
      // An existing folder wins over a position: `build:2026` is a legal folder name.
      // Without a window flag, VS Code's window settings may replace the user's last active window.
      if (isDirectory) return ["--new-window", target];
      // VS Code splits every numeric colon segment, including ones inside the filename.
      if (
        position !== undefined &&
        target.split(":").some((segment) => !Number.isNaN(Number(segment)))
      )
        return [target];
      return Option.isSome(parsedTarget) ? ["--goto", positionedTarget] : [target];
    case "line-column":
      return Option.match(parsedTarget, {
        onNone: () => [target],
        onSome: ({ path, line, column }) => [
          // Only positioned targets get the root: a folder target would open as a second project.
          ...(projectRoot === undefined ? [] : [projectRoot]),
          "--line",
          line,
          // JetBrains IDEs count `--column` from 0; targets count columns from 1.
          ...Option.match(column, {
            onNone: () => [],
            onSome: (value) => ["--column", String(Math.max(0, Number(value) - 1))],
          }),
          path,
        ],
      });
  }
}

function encodeUtf16LeBase64(input: string): string {
  const bytes = new Uint8Array(input.length * 2);
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    bytes[index * 2] = code & 0xff;
    bytes[index * 2 + 1] = code >>> 8;
  }
  return Base64.encode(bytes);
}

export function escapePowerShellStringLiteral(input: string): string {
  // PowerShell also recognises typographic apostrophes as single-quote delimiters.
  return `'${input.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
}

export function resolveWindowsRoot(env: NodeJS.ProcessEnv): string {
  return env.SYSTEMROOT || env.windir || String.raw`C:\Windows`;
}

export function resolvePowerShellPath(env: NodeJS.ProcessEnv = {}): string {
  return `${resolveWindowsRoot(env)}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

export function resolveWslPowerShellPath(): string {
  return "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
}

function shouldUseWindowsHostFromWsl(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = {},
): boolean {
  return (
    platform === "linux" &&
    (env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined) &&
    env.SSH_CONNECTION === undefined &&
    env.SSH_TTY === undefined &&
    env.container === undefined
  );
}

function resolveWindowsBrowserLaunch(
  target: string,
  command: string,
  detached: boolean,
): ProcessLaunch {
  const encodedCommand = encodeUtf16LeBase64(
    `$ProgressPreference = 'SilentlyContinue'; Start ${escapePowerShellStringLiteral(target)}`,
  );
  return {
    command,
    args: [...POWERSHELL_ARGUMENTS_PREFIX, encodedCommand],
    options: {
      detached,
      shell: false,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    },
  };
}

function hasGraphicalLinuxSession(env: NodeJS.ProcessEnv): boolean {
  return [env.DISPLAY, env.WAYLAND_DISPLAY].some(
    (value) => value !== undefined && value.trim().length > 0,
  );
}

function fileManagerCommandForPlatform(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string | undefined {
  switch (platform) {
    case "darwin":
      return "open";
    case "win32":
      return "explorer";
    default:
      if (shouldUseWindowsHostFromWsl(platform, env)) {
        return env.WSL_DISTRO_NAME?.trim() ? "explorer.exe" : undefined;
      }
      return hasGraphicalLinuxSession(env) ? "xdg-open" : undefined;
  }
}

const hasUsableLinuxDirectoryHandler = Effect.fn("externalLauncher.hasUsableLinuxDirectoryHandler")(
  function* (
    env: NodeJS.ProcessEnv,
  ): Effect.fn.Return<
    boolean,
    never,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > {
    if (!(yield* isCommandAvailable("xdg-mime", { env }))) {
      return false;
    }

    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* spawner
      .spawn(
        ChildProcess.make("xdg-mime", ["query", "default", "inode/directory"], {
          stdin: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.flatMap((handle) =>
          Effect.all([handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode], {
            concurrency: "unbounded",
          }),
        ),
        Effect.map(([stdout, exitCode]) => exitCode === 0 && stdout.trim().length > 0),
        Effect.scoped,
        Effect.timeout(LINUX_DIRECTORY_HANDLER_PROBE_TIMEOUT),
        Effect.orElseSucceed(() => false),
      );
  },
);

const isUsableFileManagerCommand = Effect.fn("externalLauncher.isUsableFileManagerCommand")(
  function* (
    command: string,
    env: NodeJS.ProcessEnv,
  ): Effect.fn.Return<
    boolean,
    never,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > {
    if (!(yield* isCommandAvailable(command, { env }))) {
      return false;
    }
    return command !== "xdg-open" || (yield* hasUsableLinuxDirectoryHandler(env));
  },
);

// WSL may lack Explorer on PATH or a distro name while WSLg still offers a Linux file manager.
export const resolveUsableFileManagerCommand = Effect.fn(
  "externalLauncher.resolveUsableFileManagerCommand",
)(function* (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Effect.fn.Return<
  string | undefined,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const command = fileManagerCommandForPlatform(platform, env);
  if (command !== undefined && (yield* isUsableFileManagerCommand(command, env))) {
    return command;
  }
  if (
    shouldUseWindowsHostFromWsl(platform, env) &&
    hasGraphicalLinuxSession(env) &&
    (yield* isUsableFileManagerCommand("xdg-open", env))
  ) {
    return "xdg-open";
  }
  return undefined;
});

// Reveal uses PowerShell on Windows/WSL, so probe it separately from Explorer availability.
// Linux relies on the file-manager gate's handler probe; WSL re-probes because the gate may use Explorer.
export const fileManagerRevealKindForPlatform = Effect.fn(
  "externalLauncher.fileManagerRevealKindForPlatform",
)(function* (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Effect.fn.Return<
  FileManagerRevealKind | undefined,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  if (platform === "darwin") return "finder";
  if (platform === "win32") {
    return (yield* isCommandAvailable(resolvePowerShellPath(env), { env }))
      ? "file-explorer"
      : undefined;
  }
  if (shouldUseWindowsHostFromWsl(platform, env)) {
    if (
      env.WSL_DISTRO_NAME?.trim() &&
      (yield* isCommandAvailable("explorer.exe", { env })) &&
      (yield* isCommandAvailable(WSL_POWERSHELL_COMMAND, { env }))
    ) {
      return "file-explorer";
    }
    return hasGraphicalLinuxSession(env) && (yield* isUsableFileManagerCommand("xdg-open", env))
      ? "files"
      : undefined;
  }
  return hasGraphicalLinuxSession(env) ? "files" : undefined;
});

function wslUncFallbackPath(target: string, distroName: string): string {
  const relativePath = target.replace(/^\/+/, "").replaceAll("/", "\\");
  return `\\\\wsl.localhost\\${distroName}${relativePath.length > 0 ? `\\${relativePath}` : ""}`;
}

// wslpath -w is mount-aware, so a drive remapped in /etc/wsl.conf resolves to the
// real letter and a Linux path resolves to the \\wsl.localhost UNC path. Fall back
// to the UNC form by hand when wslpath is missing or fails.
export const resolveWslFileManagerPath = Effect.fn("externalLauncher.resolveWslFileManagerPath")(
  function* (
    target: string,
    distroName: string,
  ): Effect.fn.Return<string, never, ChildProcessSpawner.ChildProcessSpawner> {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* spawner
      .spawn(ChildProcess.make("wslpath", ["-w", target], { stdin: "ignore", stderr: "ignore" }))
      .pipe(
        Effect.flatMap((handle) =>
          Effect.all([handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode], {
            concurrency: "unbounded",
          }),
        ),
        Effect.map(([stdout, exitCode]) => {
          const translated = stdout.trim();
          return exitCode === 0 && translated.length > 0
            ? translated
            : wslUncFallbackPath(target, distroName);
        }),
        Effect.scoped,
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => wslUncFallbackPath(target, distroName)),
      );
  },
);

export function buildBrowserLaunch(
  target: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = {},
): ProcessLaunch {
  if (platform === "darwin") {
    return {
      command: "open",
      args: [target],
      options: DETACHED_IGNORE_STDIO_OPTIONS,
    };
  }

  if (platform === "win32") {
    return resolveWindowsBrowserLaunch(
      target,
      resolvePowerShellPath(env),
      WINDOWS_POWERSHELL_DETACHED,
    );
  }

  if (shouldUseWindowsHostFromWsl(platform, env)) {
    return resolveWindowsBrowserLaunch(target, resolveWslPowerShellPath(), true);
  }

  return {
    command: "xdg-open",
    args: [target],
    options: DETACHED_IGNORE_STDIO_OPTIONS,
  };
}

// The user manager's environment over D-Bus. `systemctl show-environment` would
// shell-quote values with spaces as $'...', while this JSON carries them raw.
const decodeManagerEnvironment = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ data: Schema.Array(Schema.String) })),
);

// Boot services miss the desktop environment imported later into the systemd user manager.
export const readGraphicalSessionEnv = Effect.fn("externalLauncher.readGraphicalSessionEnv")(
  function* () {
    const hostEnv = yield* HostProcess.Environment;
    if ((yield* HostProcess.Platform) !== "linux" || hasGraphicalLinuxSession(hostEnv)) {
      return {};
    }
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* spawner.string(
      ChildProcess.make(
        "busctl",
        [
          "--user",
          "--json=short",
          "get-property",
          "org.freedesktop.systemd1",
          "/org/freedesktop/systemd1",
          "org.freedesktop.systemd1.Manager",
          "Environment",
        ],
        { stdin: "ignore", stderr: "ignore" },
      ),
    );
    const { data } = yield* decodeManagerEnvironment(output);
    return Object.fromEntries(
      data.flatMap((line) => {
        const separator = line.indexOf("=");
        const key = line.slice(0, separator);
        return separator > 0 && GRAPHICAL_SESSION_ENV_KEYS.has(key)
          ? [[key, line.slice(separator + 1)]]
          : [];
      }),
    );
  },
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed((): NodeJS.ProcessEnv => ({})),
);

// Editors and the file manager open on the desktop session, so a boot-started
// server discovers and launches them with that session's display.
export const readEditorEnv = Effect.fn("externalLauncher.readEditorEnv")(function* () {
  const env = { ...(yield* readBrowserLaunchEnv), ...(yield* readCommandLookupEnv) };
  return hasGraphicalLinuxSession(env) ? env : { ...env, ...(yield* readGraphicalSessionEnv()) };
});

// Replacement managers can register under Directory, Drive, or Folder. Explorer
// needs its /select argument passed verbatim through PowerShell because Node's
// argument quoting changes how Explorer parses it.
function buildFileManagerRevealPowerShellSource(target: string, parent: string): string {
  const literal = escapePowerShellStringLiteral(target);
  const folderClass = /^[a-z]:\\$/i.test(parent) ? "Drive" : "Directory";
  // Explorer's ordinary open/explore handlers may also be explicit defaults.
  return String.raw`$ProgressPreference = 'SilentlyContinue'; $folderVerb = '${folderClass}', 'Folder' | ForEach-Object { $key = "Registry::HKEY_CLASSES_ROOT\$_\shell"; $verb = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).'(default)'; if ($verb -and $verb -ne 'none') { $handler = Get-ItemProperty -LiteralPath "$key\$verb\command" -ErrorAction SilentlyContinue; if ($handler.DelegateExecute -ne '{11dbb47c-a525-400b-9e80-a54615a090c0}' -and $handler.'(default)' -notmatch '^\s*"?(?:[^"]*[\\/])?explorer\.exe(?:["\s]|$)') { $verb } } }; if ($folderVerb) { Invoke-Item -LiteralPath ${escapePowerShellStringLiteral(parent)} } else { Start-Process 'explorer.exe' -ArgumentList ('/select,"' + ${literal} + '"') }`;
}

export function powerShellFileManagerLaunch(
  target: string,
  source: string,
  powershellCommand: string,
): EditorLaunch {
  return {
    editor: "file-manager",
    target,
    command: powershellCommand,
    args: [...POWERSHELL_ARGUMENTS_PREFIX, encodeUtf16LeBase64(source)],
  };
}

export function normalizeWindowsFileManagerPath(target: string): string {
  return target.replaceAll("/", "\\");
}

export const resolveFileManagerRevealLaunch = Effect.fn("resolveFileManagerRevealLaunch")(
  function* (
    target: string,
    platform: NodeJS.Platform,
    env: NodeJS.ProcessEnv,
    command: string,
  ): Effect.fn.Return<
    EditorLaunch,
    never,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > {
    if (platform === "darwin") {
      return { editor: "file-manager", target, command: "open", args: ["-R", target] };
    }

    if (platform === "win32") {
      const path = yield* Path.Path.pipe(Effect.provide(NodePath.layerWin32));
      const windowsTarget = normalizeWindowsFileManagerPath(target);
      return {
        ...powerShellFileManagerLaunch(
          target,
          buildFileManagerRevealPowerShellSource(windowsTarget, path.dirname(windowsTarget)),
          resolvePowerShellPath(env),
        ),
        detached: WINDOWS_POWERSHELL_DETACHED,
      };
    }

    if (
      command === "explorer.exe" &&
      shouldUseWindowsHostFromWsl(platform, env) &&
      env.WSL_DISTRO_NAME !== undefined
    ) {
      if (yield* isCommandAvailable(WSL_POWERSHELL_COMMAND, { env })) {
        // WSL names may contain quotes that Explorer's /select cannot encode.
        // Open the parent through the shell so replacement managers still apply.
        const path = yield* Path.Path;
        // .NET path parsing rejects characters that are legal in WSL filenames.
        const [explorerTarget, parent] = yield* Effect.all(
          [
            resolveWslFileManagerPath(target, env.WSL_DISTRO_NAME),
            resolveWslFileManagerPath(path.dirname(target), env.WSL_DISTRO_NAME),
          ],
          { concurrency: "unbounded" },
        );
        const source = explorerTarget.includes('"')
          ? `Invoke-Item -LiteralPath ${escapePowerShellStringLiteral(parent)}`
          : buildFileManagerRevealPowerShellSource(explorerTarget, parent);
        return powerShellFileManagerLaunch(target, source, WSL_POWERSHELL_COMMAND);
      }
      if (hasGraphicalLinuxSession(env) && (yield* isUsableFileManagerCommand("xdg-open", env))) {
        const path = yield* Path.Path;
        return {
          editor: "file-manager",
          target,
          command: "xdg-open",
          args: [path.dirname(target)],
        };
      }
      const path = yield* Path.Path;
      return {
        editor: "file-manager",
        target,
        command: "explorer.exe",
        args: [yield* resolveWslFileManagerPath(path.dirname(target), env.WSL_DISTRO_NAME)],
      };
    }

    const path = yield* Path.Path;
    return { editor: "file-manager", target, command, args: [path.dirname(target)] };
  },
);
