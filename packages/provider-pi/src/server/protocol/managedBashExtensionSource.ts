import { PROTECTED_STATE_DIR_NAMES } from "@exodus/shared/devHome";
import {
  SUBPROCESS_HOST_ENV_PREFIXES,
  SUBPROCESS_LEGACY_EXACT_KEYS,
  SUBPROCESS_MODEL_ENV_KEYS,
} from "@exodus/shared/host/env";

/** Managed bash tool registration and cgroup bootstrap snippet injected into the Pi MCP extension. */
export const MANAGED_BASH_EXTENSION_SOURCE =
  `  if (requiresGuard) {
    const MANAGED_BASH_SCRUB_PREFIXES = ${JSON.stringify(SUBPROCESS_HOST_ENV_PREFIXES)};
    const MANAGED_BASH_SCRUB_EXACT = new Set(${JSON.stringify(SUBPROCESS_LEGACY_EXACT_KEYS)});
    const MANAGED_BASH_MODEL_KEYS = new Set(${JSON.stringify([...SUBPROCESS_MODEL_ENV_KEYS])});
    const MANAGED_BASH_PROTECTED_HOMES = ${JSON.stringify(PROTECTED_STATE_DIR_NAMES)};
    const scrubManagedBashEnv = (sourceEnv: Record<string, string | undefined>) => {
      const next: Record<string, string> = {};
      for (const [key, value] of Object.entries(sourceEnv)) {
        if (value === undefined) continue;
        const upper = key.toUpperCase();
        if (
          upper === "BASH_ENV" ||
          upper === "ENV" ||
          MANAGED_BASH_SCRUB_EXACT.has(upper) ||
          MANAGED_BASH_MODEL_KEYS.has(upper) ||
          MANAGED_BASH_SCRUB_PREFIXES.some((prefix) => upper.startsWith(prefix + "_"))
        ) {
          continue;
        }
        next[key] = value;
      }
      return next;
    };
    const buildProtectedHomeMaskArgs = (childHome: string | undefined) => {
      const roots = new Set<string>();
      for (const raw of [NodeOS.homedir(), process.env.HOME, childHome]) {
        if (typeof raw === "string" && raw.trim().length > 0 && NodePath.isAbsolute(raw)) {
          roots.add(NodePath.resolve(raw));
        }
      }
      const masked = new Set<string>();
      const args: string[] = [];
      const addDirMask = (target: string) => {
        if (target === "/" || masked.has(target)) return;
        masked.add(target);
        args.push("--perms", "0000", "--tmpfs", target);
      };
      const addFileMask = (target: string) => {
        if (target === "/" || masked.has(target)) return;
        masked.add(target);
        args.push("--ro-bind", "/dev/null", target);
      };
      for (const homeRoot of roots) {
        let homeExists = false;
        try {
          homeExists = NodeFS.statSync(homeRoot).isDirectory();
        } catch {
          homeExists = false;
        }
        if (!homeExists) continue;
        for (const dirName of MANAGED_BASH_PROTECTED_HOMES) {
          const candidate = NodePath.resolve(homeRoot, dirName);
          let stat: ReturnType<typeof NodeFS.lstatSync> | undefined;
          try {
            stat = NodeFS.lstatSync(candidate);
          } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
              throw new Error("Could not inspect protected host path: " + candidate);
            }
          }
          if (stat === undefined) {
            addDirMask(candidate);
            continue;
          }
          if (stat.isSymbolicLink()) {
            let realTarget: string | undefined;
            try {
              realTarget = NodeFS.realpathSync(candidate);
            } catch {
              realTarget = undefined;
            }
            if (realTarget !== undefined) {
              const targetStat = NodeFS.statSync(realTarget);
              if (targetStat.isDirectory()) addDirMask(realTarget);
              else addFileMask(realTarget);
            }
            continue;
          }
          if (stat.isDirectory()) {
            addDirMask(candidate);
            try {
              const realTarget = NodeFS.realpathSync(candidate);
              if (realTarget !== candidate) addDirMask(realTarget);
            } catch {
              // Candidate itself is already masked above.
            }
          } else {
            addFileMask(candidate);
          }
        }
      }
      return args;
    };
` +
  String.raw`    pi.on("user_bash", () => ({
      result: { output: "Unmanaged RPC bash is disabled for protected executions.",
        exitCode: 1, cancelled: false, truncated: false },
    }));
    if (allows("bash") && guard && !guard.isMaintenanceSession?.()) {
      pi.registerTool(createBashToolDefinition(process.cwd(), {
        operations: {
          async exec(command, cwd, options) {
            let operationId: string = NodeCrypto.randomUUID();
            const controller = new AbortController();
            const signals = [controller.signal];
            if (options.signal) signals.push(options.signal);
            const timeout = options.timeout && options.timeout > 0
              ? AbortSignal.timeout(Math.min(2147483647, Math.round(options.timeout * 1000))) : undefined;
            if (timeout) signals.push(timeout);
            const signal = AbortSignal.any(signals);
            let epoch: string | undefined;
            const send = (action: string, extra: Record<string, unknown> = {}) =>
              guard.resource({ action, operationId, cwd, epoch, ...extra }, action === "finish" ? undefined : signal);
            let child: ReturnType<typeof NodeChild.spawn> | undefined;
            let heartbeat: Promise<void> | undefined;
            let closed: Promise<void> | undefined;
            let exitSignal: "SIGKILL" | undefined;
            try {
              let permit = await send("reserve");
              if (!permit.operationId) throw new Error("Missing operation identity");
              operationId = permit.operationId;
              epoch = permit.epoch;
              while (permit.status === 202) {
                await NodeTimers.setTimeout(500, undefined, { signal });
                permit = await send("reserve");
              }
              const launch = await send("launch");
              if (!launch.directory) throw new Error("Missing operation scope");
              signal.throwIfAborted();
              // The bootstrap receives only fixed shell code. No payload starts until the host
              // verifies kernel membership and the effective memory.max for this exact PID.
              const script = 'dir="$1"; cmd="$2"; shift 2; ' +
                'printf "%s" "$$" > "$dir/cgroup.procs" || exit 125; ' +
                'printf R >&3; exec 3>&-; IFS= read -r gate && [ "$gate" = go ] || exit 125; ' +
                'exec /usr/bin/bwrap --die-with-parent --unshare-user --disable-userns --unshare-pid ' +
                '--unshare-cgroup --cap-drop ALL --bind / / --dev-bind /dev /dev --proc /proc ' +
                '--ro-bind /sys /sys --ro-bind /sys/fs/cgroup /sys/fs/cgroup "$@" -- /bin/bash -c "$cmd" </dev/null';
              const env = scrubManagedBashEnv(options.env ?? process.env);
              const maskArgs = buildProtectedHomeMaskArgs(env.HOME);
              child = NodeChild.spawn("/bin/sh", ["-c", script, "exodus-bash", launch.directory, command, ...maskArgs], {
                cwd, env, stdio: ["pipe", "pipe", "pipe", "pipe"], signal, killSignal: "SIGKILL",
              });
              const running = child;
              closed = new Promise((resolve) => running.once("close", () => resolve()));
              const done = new Promise<number | null>((resolve, reject) => {
                running.once("exit", (code, sig) => {
                  exitSignal = sig === "SIGKILL" ? sig : undefined;
                  resolve(code ?? (sig ? 128 + NodeOS.constants.signals[sig] : null));
                });
                running.once("error", reject);
              });
              // Observe failures immediately while the bootstrap handshake is pending.
              void done.catch(() => {});
              running.stdin?.on("error", () => {});
              running.stdout?.on("data", options.onData);
              running.stderr?.on("data", options.onData);
              const ready = running.stdio[3];
              if (!ready || !("read" in ready)) throw new Error("Missing operation handshake");
              await Promise.race([
                new Promise<void>((resolve, reject) => {
                  ready.once("data", (data) => data.toString() === "R" ? resolve() : reject(new Error("Invalid scope handshake")));
                  ready.once("error", reject);
                }),
                done.then(() => { throw new Error("Bash scope bootstrap exited"); }),
              ]);
              await send("confirm", { pid: running.pid });
              signal.throwIfAborted();
              running.stdin?.end("go\n");
              heartbeat = (async () => {
                while (!signal.aborted) {
                  await NodeTimers.setTimeout(5000, undefined, { signal });
                  await send("renew");
                }
              })().catch((error) => controller.abort(error));
              const exitCode = await done;
              signal.throwIfAborted();
              return { exitCode };
            } catch (error) {
              if (options.signal?.aborted) throw new Error("aborted");
              if (timeout?.aborted) throw new Error("timeout:" + options.timeout);
              throw error;
            } finally {
              controller.abort();
              child?.stdin?.destroy();
              await heartbeat;
              if (epoch !== undefined) await send("finish", { exitSignal });
              // After verified descendant drain, read all remaining bytes from the shell pipes.
              await closed;
            }
          },
        },
      }));
    }
  }`;
