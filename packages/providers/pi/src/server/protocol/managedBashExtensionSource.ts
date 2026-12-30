import {
  SUBPROCESS_HOST_ENV_PREFIXES,
  SUBPROCESS_LEGACY_EXACT_KEYS,
  SUBPROCESS_MODEL_ENV_KEYS,
} from "@exodus/shared/host/env";
import { managedBwrapArgs } from "@exodus/shared/host/managedBwrap";

/** Managed bash tool registration and cgroup bootstrap snippet injected into the Pi MCP extension. */
export const MANAGED_BASH_EXTENSION_SOURCE =
  `  if (requiresGuard) {
    const MANAGED_BASH_SCRUB_PREFIXES = ${JSON.stringify(SUBPROCESS_HOST_ENV_PREFIXES)};
    const MANAGED_BASH_SCRUB_EXACT = new Set(${JSON.stringify(SUBPROCESS_LEGACY_EXACT_KEYS)});
    const MANAGED_BASH_MODEL_KEYS = new Set(${JSON.stringify([...SUBPROCESS_MODEL_ENV_KEYS])});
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
` +
  String.raw`    pi.on("user_bash", () => ({
      result: { output: "Unmanaged RPC bash is disabled for protected executions.",
        exitCode: 1, cancelled: false, truncated: false },
    }));
    if (allows("bash") && guard && !guard.isMaintenanceSession?.()) {
      const managedBash = (toolCallId?: string, onLaunch?: (cwd: string) => void) => createBashToolDefinition(process.cwd(), {
        exposeSessionEnvironment: false,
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
            // Only bounded commands can match an exact location confirmation. Larger
            // operations remain usable unlocked without expanding the permit body limit.
            const shell = toolCallId && toolCallId.length <= 512 && command &&
              Buffer.byteLength(JSON.stringify(["bash", command])) <= 16384 ? { toolCallId, command } : undefined;
            const send = (action: string, extra: Record<string, unknown> = {}) =>
              guard.resource({ action, operationId, cwd, epoch, operation:projectScope?.getStore()?.operation, shell: action === "finish" ? undefined : shell,
                ...extra }, action === "finish" ? undefined : signal);
            let child: ReturnType<typeof NodeChild.spawn> | undefined;
            let heartbeat: Promise<void> | undefined;
            let closed: Promise<void> | undefined;
            let exitSignal: "SIGKILL" | undefined;
            try {
              // The host checks the conversation location lock on reserve, launch and
              // confirm. cwd is a launch location, never a bound on shell effects.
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
                'exec /usr/bin/bwrap ${managedBwrapArgs.join(" ")} "$@" -- /bin/bash -c "$cmd" </dev/null';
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
              // Observe the launcher's directory while this child is still waiting.
              // A later cd inside the command is not evidence about its launch.
              if (onLaunch && running.pid !== undefined) {
                const directory = await NodeFSP.realpath("/proc/" + running.pid + "/cwd").catch(() => null);
                if (directory) onLaunch(directory);
              }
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
      });
      const definition = managedBash();
      registerNative(pi, {
        ...definition,
        async execute(...args: Parameters<typeof definition.execute>) {
          let directory: string | undefined;
          const result = await managedBash(args[0], (cwd) => { directory = cwd; }).execute(...args);
          if (!directory) return result;
          return { ...result, details: {
            ...result.details,
            exodusCommandLocation: { host: NodeOS.hostname(), cwd: directory },
          } };
        },
      });
    }
  }`;
