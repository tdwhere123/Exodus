import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import { tokenizeCliArgs } from "@exodus/shared/cliArgs";
import { AGENT_THREAD_ENV, scrubSubprocessEnvironment } from "@exodus/shared/host/env";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import {
  requiresConversationBridge,
  resolveToolCeiling,
  type ToolCeiling,
} from "@exodus/provider-core/server/toolCeiling";
import { desktopToolPolicy, selectDesktopTools } from "./mcp/desktopToolPolicy.ts";
import {
  PI_EXODUS_MCP_EXTENSION_FILENAME,
  PI_EXODUS_MCP_EXTENSION_SOURCE,
  EXODUS_MCP_BEARER_ENV,
  EXODUS_MCP_URL_ENV,
  EXODUS_PI_REQUIRE_MCP_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
  EXODUS_PI_ALLOWED_SKILLS_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
} from "./mcpExtensionSource.ts";
import { buildPiToolFlags } from "../execution/toolCeiling.ts";
import { buildPiSkillArgs } from "../session/skillFilter.ts";

const RESERVED_PI_LAUNCH_ARGUMENTS = new Set([
  "--continue",
  "-c",
  "--export",
  "--fork",
  "--help",
  "-h",
  "--list-models",
  "--mode",
  "--no-session",
  "--print",
  "-p",
  "--resume",
  "-r",
  "--session",
  "--session-id",
  "--version",
  "-v",
]);

export const PI_ARGUMENTS_WITH_VALUES = new Set([
  "--api-key",
  "--append-system-prompt",
  "--exclude-tools",
  "-xt",
  "--extension",
  "-e",
  "--model",
  "--models",
  "--name",
  "-n",
  "--prompt-template",
  "--provider",
  "--session-dir",
  "--skill",
  "--system-prompt",
  "--theme",
  "--thinking",
  "--tools",
  "-t",
  "--tui-mode",
  "--use-theme",
]);

const PI_ARGUMENTS_WITHOUT_VALUES = new Set([
  "--approve",
  "-a",
  "--no-approve",
  "-na",
  "--no-builtin-tools",
  "-nbt",
  "--no-context-files",
  "-nc",
  "--no-extensions",
  "-ne",
  "--no-prompt-templates",
  "-np",
  "--no-skills",
  "-ns",
  "--no-themes",
  "--no-tools",
  "-nt",
  "--offline",
  "--verbose",
]);

export type PiLaunchArgsResolution =
  | { readonly ok: true; readonly args: ReadonlyArray<string> }
  | { readonly ok: false; readonly message: string };

function reservedPiArgument(arg: string): string | undefined {
  for (const reserved of RESERVED_PI_LAUNCH_ARGUMENTS) {
    if (arg === reserved || (reserved.startsWith("--") && arg.startsWith(`${reserved}=`))) {
      return reserved;
    }
  }
  return undefined;
}

function normalizePiBuiltInEqualsArguments(args: ReadonlyArray<string>): ReadonlyArray<string> {
  return args.flatMap((arg) => {
    const equalsIndex = arg.indexOf("=");
    if (equalsIndex <= 0) return [arg];
    const option = arg.slice(0, equalsIndex);
    return PI_ARGUMENTS_WITH_VALUES.has(option) ? [option, arg.slice(equalsIndex + 1)] : [arg];
  });
}

export function resolvePiLaunchArgs(launchArgs: string): PiLaunchArgsResolution {
  // Pi treats equals-form tokens as extension flags; split only known built-ins.
  const args = normalizePiBuiltInEqualsArguments(tokenizeCliArgs(launchArgs));
  // Pi scans for this option before parsing any other flags or their values.
  if (args.some((arg) => arg === "--agent-dir" || arg.startsWith("--agent-dir="))) {
    return {
      ok: false,
      message:
        "Pi launch argument '--agent-dir' is controlled by Exodus. Set PI_CODING_AGENT_DIR in the provider environment.",
    };
  }
  let hasProvider = false;
  let hasModel = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    const reserved = reservedPiArgument(arg);
    if (reserved !== undefined) {
      return {
        ok: false,
        message: `Pi launch argument '${reserved}' is controlled by Exodus and cannot be overridden.`,
      };
    }
    if (arg === "--") {
      return {
        ok: false,
        message: "Pi launch arguments cannot include positional prompts.",
      };
    }
    if (PI_ARGUMENTS_WITH_VALUES.has(arg)) {
      const value = args[index + 1];
      if (value === undefined) {
        return { ok: false, message: `Pi launch argument '${arg}' requires a value.` };
      }
      if (arg === "--provider") hasProvider = true;
      if (arg === "--model") hasModel = true;
      index += 1;
      continue;
    }
    if (PI_ARGUMENTS_WITHOUT_VALUES.has(arg) || (arg.startsWith("--") && arg.includes("="))) {
      continue;
    }
    if (arg.startsWith("--")) {
      // Arbitrary extension flags may consume one following non-flag token.
      if (
        args[index + 1] !== undefined &&
        !args[index + 1]!.startsWith("-") &&
        !args[index + 1]!.startsWith("@")
      ) {
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      return { ok: false, message: `Pi launch argument '${arg}' is not supported by Exodus.` };
    }
    return {
      ok: false,
      message: `Pi launch arguments cannot include positional prompt '${arg}'.`,
    };
  }
  if (hasProvider && !hasModel) {
    return { ok: false, message: "Pi launch argument '--provider' requires '--model'." };
  }
  return { ok: true, args };
}

function bearerTokenFromAuthorizationHeader(header: string): string {
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : header;
}

function normalizedPiPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "");
}

function hasExplicitExtension(args: ReadonlyArray<string>, extensionPath: string): boolean {
  const wanted = normalizedPiPath(extensionPath);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg !== "--extension" && arg !== "-e") continue;
    const configured = args[index + 1];
    if (configured !== undefined && normalizedPiPath(configured) === wanted) return true;
    index += 1;
  }
  return false;
}

function withoutExplicitExtensions(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--extension" || arg === "-e") {
      index += 1;
      continue;
    }
    if (arg.startsWith("--extension=") || arg.startsWith("-e=")) continue;
    filtered.push(arg);
  }
  return filtered;
}

function withoutToolSelectionArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--tools" || arg === "-t" || arg === "--exclude-tools" || arg === "-xt") {
      index += 1;
      continue;
    }
    if (
      arg === "--no-tools" ||
      arg === "-nt" ||
      arg === "--no-builtin-tools" ||
      arg === "-nbt" ||
      arg.startsWith("--tools=") ||
      arg.startsWith("-t=") ||
      arg.startsWith("--exclude-tools=") ||
      arg.startsWith("-xt=")
    ) {
      continue;
    }
    filtered.push(arg);
  }
  return filtered;
}

function withoutSkillArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--skill") index += 1;
    else if (!arg.startsWith("--skill=")) filtered.push(arg);
  }
  return filtered;
}

function piExodusMcpExtensionDestPath(cacheDir: string): string {
  return `${cacheDir.replace(/\\/g, "/")}/${PI_EXODUS_MCP_EXTENSION_FILENAME}`;
}

export const materializePiExodusMcpExtension = Effect.fn("materializePiExodusMcpExtension")(
  function* (cacheDir: string) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(cacheDir, { recursive: true });
    const dest = piExodusMcpExtensionDestPath(cacheDir);
    const existing = yield* fs.readFileString(dest).pipe(Effect.orElseSucceed(() => ""));
    if (existing !== PI_EXODUS_MCP_EXTENSION_SOURCE) {
      // Concurrent pi launches read this file: stage it in a per-call directory
      // and rename so readers and other writers never see a partial file.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const stagingDir = yield* fs.makeTempDirectoryScoped({ directory: cacheDir });
          const staging = `${stagingDir.replace(/\\/g, "/")}/${PI_EXODUS_MCP_EXTENSION_FILENAME}`;
          yield* fs.writeFileString(staging, PI_EXODUS_MCP_EXTENSION_SOURCE);
          yield* fs.rename(staging, dest).pipe(Effect.retry({ times: 3 }));
        }),
      );
    }
    return dest;
  },
);

interface PiRpcLaunchInput {
  readonly launchArgs: ReadonlyArray<string>;
  readonly environment: NodeJS.ProcessEnv;
  readonly threadId?: ThreadId;
  readonly mcpSession: McpProviderSessionConfig | undefined;
  readonly extensionPath: string | undefined;
  readonly sessionPath?: string | undefined;
  readonly ephemeral?: boolean;
  // Exodus stops these processes as soon as they answer. They run --offline because Pi's startup
  // catalog refresh renews expired OAuth tokens, and a stop mid-request loses the rotated one.
  readonly shortLived?: boolean;
  readonly disableExtensions?: boolean;
  readonly disableTools?: boolean;
  readonly runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  readonly toolCeiling?: ToolCeiling;
  readonly requireAuthorizedContext?: boolean;
  readonly requireTransportGuard?: boolean;
  readonly allowedSkills?: ReadonlyArray<
    Parameters<typeof buildPiSkillArgs>[0][number] & {
      readonly piPackage?: { readonly extension: string; readonly prompts: readonly string[] };
    }
  >;
}

function resolvePiExecutionBoundary(input: PiRpcLaunchInput) {
  const extensionPath =
    input.disableExtensions === true || !input.extensionPath?.trim()
      ? undefined
      : input.extensionPath;
  const endpoint = extensionPath === undefined ? undefined : input.mcpSession?.endpoint;
  const token =
    extensionPath !== undefined && input.mcpSession !== undefined
      ? bearerTokenFromAuthorizationHeader(input.mcpSession.authorizationHeader)
      : undefined;
  if (
    (input.requireAuthorizedContext || input.requireTransportGuard) &&
    (!endpoint?.trim() || !token?.trim())
  ) {
    throw new Error(
      "Authorized Pi execution requires the Exodus MCP bridge, endpoint and bearer token.",
    );
  }
  if (input.toolCeiling !== undefined && extensionPath === undefined) {
    throw new Error("Pi tool ceiling requires the Exodus MCP bridge.");
  }
  const allowedToolIds =
    input.toolCeiling === undefined
      ? undefined
      : input.disableTools === true
        ? new Set<string>()
        : resolveToolCeiling(input.toolCeiling);
  return { extensionPath, endpoint, token, allowedToolIds };
}

export function buildPiRpcLaunch(
  input: PiRpcLaunchInput,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): {
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
} {
  const {
    extensionPath,
    endpoint,
    token,
    allowedToolIds: runTools,
  } = resolvePiExecutionBoundary(input);
  const bridgeOnly = input.requireTransportGuard === true && requiresConversationBridge(platform);
  // Desktop file operations come from the managed extension. Never enable Pi builtins.
  if (bridgeOnly && input.launchArgs.length > 0)
    throw new Error(
      platform === "win32"
        ? "Protected Pi on Windows requires default launch arguments. Choose WSL2 to use custom Pi launch arguments."
        : "Protected Pi on macOS requires default launch arguments.",
    );
  const allowedToolIds = bridgeOnly
    ? selectDesktopTools(desktopToolPolicy, runTools, true)
    : runTools;
  // Pi's search tools otherwise try to install a missing rg/fd on first use.
  const managedSearch =
    input.requireTransportGuard === true &&
    (allowedToolIds?.has("grep") || allowedToolIds?.has("find"));
  const extensionSafeArgs =
    input.disableExtensions === true || input.requireTransportGuard === true
      ? withoutExplicitExtensions(input.launchArgs)
      : input.launchArgs;
  const skillSafeArgs =
    input.allowedSkills === undefined ? extensionSafeArgs : withoutSkillArgs(extensionSafeArgs);
  const launchArgs =
    input.disableTools === true || allowedToolIds !== undefined
      ? withoutToolSelectionArgs(skillSafeArgs)
      : skillSafeArgs;
  const args = [
    "--mode",
    "rpc",
    ...(input.ephemeral === true
      ? ["--no-session"]
      : input.sessionPath !== undefined
        ? ["--session", input.sessionPath]
        : []),
    ...launchArgs,
    ...((input.shortLived === true || managedSearch) && !launchArgs.includes("--offline")
      ? ["--offline"]
      : []),
    // Restrictions must follow launch args so user flags cannot re-enable unattended tools/extensions.
    ...(input.disableExtensions === true || input.requireTransportGuard === true
      ? ["--no-extensions"]
      : []),
    ...(input.requireTransportGuard ? ["--no-mcp"] : []),
    ...(bridgeOnly
      ? ["--no-builtin-tools", "--no-skills", "--no-context-files", "--no-prompt-templates"]
      : input.allowedSkills === undefined
        ? []
        : buildPiSkillArgs(input.allowedSkills)),
    ...(allowedToolIds !== undefined
      ? buildPiToolFlags(allowedToolIds)
      : input.disableTools === true
        ? ["--no-tools"]
        : []),
  ];
  if (extensionPath !== undefined && !hasExplicitExtension(args, extensionPath)) {
    args.push("--extension", extensionPath);
  }
  if (input.requireTransportGuard && !bridgeOnly && extensionPath) {
    for (const { piPackage } of input.allowedSkills ?? []) {
      if (!piPackage) continue;
      args.push("--extension", piPackage.extension, "--no-prompt-templates");
      for (const prompt of piPackage.prompts) args.push("--prompt-template", prompt);
    }
  }
  const env = scrubSubprocessEnvironment(input.environment);
  // RPC owns no terminal resume registration.
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "OSC7577_TOKEN") delete env[key];
    if (managedSearch && key.toUpperCase() === "RIPGREP_CONFIG_PATH") delete env[key];
  }
  return {
    args,
    env: {
      ...env,
      ...(input.threadId === undefined ? {} : { [AGENT_THREAD_ENV]: input.threadId }),
      ...(extensionPath !== undefined ? { [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: extensionPath } : {}),
      ...(extensionPath !== undefined && input.runtimeMode !== undefined
        ? {
            [EXODUS_PI_RUNTIME_MODE_ENV]:
              input.runtimeMode === "auto" ? "approval-required" : input.runtimeMode,
          }
        : {}),
      ...(endpoint !== undefined && token !== undefined
        ? { [EXODUS_MCP_URL_ENV]: endpoint, [EXODUS_MCP_BEARER_ENV]: token }
        : {}),
      ...(input.requireAuthorizedContext ? { [EXODUS_PI_REQUIRE_MCP_ENV]: "1" } : {}),
      ...(input.requireTransportGuard ? { [EXODUS_PI_REQUIRE_GUARD_ENV]: "1" } : {}),
      ...(input.allowedSkills === undefined
        ? {}
        : {
            [EXODUS_PI_ALLOWED_SKILLS_ENV]: JSON.stringify(bridgeOnly ? [] : input.allowedSkills),
          }),
      ...(allowedToolIds === undefined
        ? {}
        : { [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([...allowedToolIds]) }),
    },
  };
}
