// @effect-diagnostics nodeBuiltinImport:off - The standalone launcher runs before the server runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

const BUILT_ENTRYPOINT = NodePath.resolve(import.meta.dirname, "../../apps/server/dist/bin.mjs");
const DEFAULT_PORT = "3783";
const RESERVED_PORT = "3773";
const STANDALONE_UNSET_ENV = [
  "VITE_DEV_SERVER_URL",
  "EXODUS_BOOTSTRAP_FD",
  "EXODUS_MODE",
  "EXODUS_NO_BROWSER",
] as const;

export const protectedHomeNames = [".t3", ".pi", ".codex", ".claude"] as const;

export function isMissingPath(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function canonicalPath(path: string): string {
  try {
    return NodeFS.realpathSync.native(path);
  } catch (error) {
    const parent = NodePath.dirname(path);
    if (
      !isMissingPath(error) ||
      parent === path ||
      NodeFS.lstatSync(path, { throwIfNoEntry: false }) !== undefined
    ) {
      throw error;
    }
    return NodePath.join(canonicalPath(parent), NodePath.basename(path));
  }
}

function isWithin(directory: string, path: string): boolean {
  const relative = NodePath.relative(directory, path);
  return relative !== ".." && !relative.startsWith("../") && !NodePath.isAbsolute(relative);
}

function expandPath(path: string, home: string, cwd: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return NodePath.resolve(home, path.slice(2));
  return NodePath.resolve(cwd, path);
}

function resolvePort(value: string | undefined, allowNonstandardPort: boolean): string {
  const raw = value?.trim() || DEFAULT_PORT;
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1 || port > 65_535) {
    throw new Error("EXODUS_PORT must be a decimal port from 1 to 65535.");
  }
  if (String(port) === RESERVED_PORT && !allowNonstandardPort) {
    throw new Error("EXODUS_PORT=3773 requires --allow-nonstandard-port.");
  }
  return String(port);
}

export function resolveLauncherConfig(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly node: string;
  readonly allowNonstandardPort?: boolean;
  readonly canonicalize?: (path: string) => string;
}) {
  const { env, cwd, node, canonicalize = canonicalPath } = input;
  const rawHome = env.HOME?.trim();
  if (!rawHome || !NodePath.isAbsolute(rawHome)) throw new Error("HOME must be an absolute path.");
  const port = resolvePort(env.EXODUS_PORT, input.allowNonstandardPort ?? false);
  const host = env.EXODUS_HOST?.trim() || "127.0.0.1";
  const home = canonicalize(rawHome);
  const baseDir = expandPath(env.EXODUS_HOME?.trim() || "~/.exodus", home, cwd);
  const stateDir = NodePath.join(baseDir, "userdata");
  const [t3Name, ...otherNames] = protectedHomeNames;
  const t3Root = NodePath.join(home, t3Name);
  const otherRoots = otherNames.map((name) => NodePath.join(home, name));
  const rejectProtected = (path: string, roots: readonly string[], name: string) => {
    if (roots.some((root) => isWithin(root, path))) {
      throw new Error(`${name} resolves inside a protected home directory: ${path}`);
    }
  };

  rejectProtected(baseDir, [t3Root, ...otherRoots], "EXODUS_HOME");
  const exodusHome = canonicalize(baseDir);
  const canonicalStateDir = canonicalize(stateDir);
  const t3Roots = [t3Root, canonicalize(t3Root)];
  const allProtectedRoots = [...t3Roots, ...otherRoots, ...otherRoots.map(canonicalize)];
  rejectProtected(exodusHome, allProtectedRoots, "EXODUS_HOME");
  rejectProtected(canonicalStateDir, allProtectedRoots, "EXODUS_HOME/userdata");

  const piOverride = env.EXODUS_PI_AGENT_DIR?.trim() || env.PI_CODING_AGENT_DIR?.trim();
  const agentDir = canonicalize(
    expandPath(piOverride || NodePath.join(exodusHome, "pi", "agent"), home, cwd),
  );
  const sessionDir = canonicalize(NodePath.join(agentDir, "sessions"));
  rejectProtected(agentDir, t3Roots, "Pi agent directory");
  rejectProtected(sessionDir, t3Roots, "Pi session directory");
  if (!piOverride && (!isWithin(exodusHome, agentDir) || !isWithin(exodusHome, sessionDir))) {
    throw new Error("Default Pi directories must resolve inside EXODUS_HOME.");
  }

  return {
    command: [node, BUILT_ENTRYPOINT, "serve", "--mode", "web", "--no-browser"] as const,
    environment: {
      EXODUS_HOME: exodusHome,
      EXODUS_PORT: port,
      EXODUS_HOST: host,
      EXODUS_PI_AGENT_DIR: agentDir,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: sessionDir,
    },
    unsetEnvironment: STANDALONE_UNSET_ENV,
    paths: {
      stateDir: canonicalStateDir,
      database: NodePath.join(canonicalStateDir, "statev2.sqlite"),
      runtime: NodePath.join(canonicalStateDir, "server-runtime.json"),
      ownershipLock: NodePath.join(canonicalStateDir, "server-owner.sqlite"),
    },
  };
}

function main(args: readonly string[]): void {
  for (const arg of args) {
    if (!["--help", "--dry-run", "--print-env", "--allow-nonstandard-port"].includes(arg)) {
      throw new Error(`Unknown launcher option ${arg}. Run with --help for usage.`);
    }
  }
  if (args.includes("--help")) {
    NodeProcess.stdout.write(
      "Usage: start-exodus-wsl2.sh [--dry-run | --print-env] [--allow-nonstandard-port]\n",
    );
    return;
  }

  const config = resolveLauncherConfig({
    env: NodeProcess.env,
    cwd: NodeProcess.cwd(),
    node: NodeProcess.execPath,
    allowNonstandardPort: args.includes("--allow-nonstandard-port"),
  });
  if (args.includes("--print-env") || args.includes("--dry-run")) {
    const output = args.includes("--print-env") ? config.environment : config;
    NodeProcess.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    return;
  }
  if (!NodeFS.statSync(BUILT_ENTRYPOINT, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Server bundle missing at ${BUILT_ENTRYPOINT}. Build this checkout first.`);
  }
  if (!NodeProcess.execve) throw new Error("The launcher requires Node with POSIX execve support.");

  const environment: Record<string, string | undefined> = {
    ...NodeProcess.env,
    ...config.environment,
  };
  for (const name of config.unsetEnvironment) delete environment[name];
  NodeProcess.execve(NodeProcess.execPath, config.command, environment);
}

if (import.meta.main) {
  try {
    main(NodeProcess.argv.slice(2));
  } catch (error) {
    NodeProcess.stderr.write(
      `Exodus launcher: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
