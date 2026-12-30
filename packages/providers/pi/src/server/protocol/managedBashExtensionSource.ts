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
      type ManagedShellLaunch = {
        readonly directory: string;
        readonly command: string;
        readonly cwd: string;
        readonly env: Record<string, string>;
        readonly signal: AbortSignal;
        readonly onData: (chunk: Buffer) => void;
      };
      type ManagedShellProcess = {
        readonly waitReady: () => Promise<number>;
        readonly observeLaunch?: () => Promise<string | null>;
        readonly release: () => void;
        readonly waitExit: () => Promise<number | null>;
        readonly abort: () => void;
        readonly detachOutput: () => void;
        readonly waitClosed: () => Promise<void>;
        readonly exitSignal: () => "SIGKILL" | undefined;
      };
      // Platform-specific Linux bootstrap: attach the child to the cgroup scope, wait for fd 3
      // readiness, and keep the payload blocked behind stdin until host confirmation passes.
      const startLinuxManagedBash = ({
        directory, command, cwd, env, signal, onData,
      }: ManagedShellLaunch): ManagedShellProcess => {
        // The bootstrap receives only fixed shell code. No payload starts until the host
        // verifies kernel membership and the effective memory.max for this exact PID.
        const script = 'dir="$1"; cmd="$2"; shift 2; ' +
          'printf "%s" "$$" > "$dir/cgroup.procs" || exit 125; ' +
          'printf R >&3; exec 3>&-; IFS= read -r gate && [ "$gate" = go ] || exit 125; ' +
          'exec /usr/bin/bwrap ${managedBwrapArgs.join(" ")} "$@" -- /bin/bash -c "$cmd" </dev/null';
        const maskArgs = buildProtectedHomeMaskArgs(env.HOME);
        const running = NodeChild.spawn("/bin/sh", ["-c", script, "exodus-bash", directory, command, ...maskArgs], {
          cwd, env, stdio: ["pipe", "pipe", "pipe", "pipe"], signal, killSignal: "SIGKILL",
        });
        let exitSignal: "SIGKILL" | undefined;
        let exited = false;
        let spawnError: Error | undefined;
        const closed = new Promise<void>((resolve) => {
          running.once("close", () => resolve());
          running.once("error", () => {
            if (running.pid === undefined) resolve();
          });
        });
        const done = new Promise<number | null>((resolve) => {
          running.once("exit", (code, sig) => {
            exited = true;
            exitSignal = sig === "SIGKILL" && !signal.aborted ? sig : undefined;
            const signalNumber = sig ? NodeOS.constants?.signals?.[sig] : undefined;
            resolve(code ?? (signalNumber !== undefined ? 128 + signalNumber : null));
          });
          // Aborting a failed spawn can emit another error before the pipes close.
          running.on("error", (error) => {
            exited = true;
            spawnError ??= error;
            resolve(null);
          });
        });
        running.stdin?.on("error", (error) => { spawnError ??= error; });
        running.stdout?.on("data", onData);
        running.stderr?.on("data", onData);
        const isAlive = () =>
          !spawnError && !exited && running.exitCode == null && running.signalCode == null && !running.killed;
        const assertAlive = () => {
          if (!isAlive()) {
            throw spawnError ?? new Error("Bash scope bootstrap exited");
          }
        };
        return {
          async waitReady() {
            const ready = running.stdio[3];
            if (!ready || !("read" in ready)) throw new Error("Missing operation handshake");
            ready.on("error", (error) => { spawnError ??= error; });
            await new Promise<void>((resolve, reject) => {
              if (signal.aborted) {
                reject(signal.reason);
                return;
              }
              if (exited) {
                reject(spawnError ?? new Error("Bash scope bootstrap exited"));
                return;
              }
              let settled = false;
              const settle = (cb: () => void) => {
                if (settled) return;
                settled = true;
                ready.off("data", onReadyData);
                ready.off("end", onReadyClose);
                ready.off("close", onReadyClose);
                ready.off("error", onReadyError);
                signal.removeEventListener("abort", onAbort);
                cb();
              };
              const onReadyData = (data: Buffer | string) => {
                settle(() =>
                  data.toString() === "R"
                    ? resolve()
                    : reject(new Error("Invalid scope handshake")),
                );
              };
              const onReadyClose = () => settle(() => reject(new Error("Bash scope bootstrap exited")));
              const onReadyError = (error: unknown) => settle(() => reject(error));
              const onAbort = () => settle(() => reject(signal.reason));
              ready.on("data", onReadyData);
              ready.on("end", onReadyClose);
              ready.on("close", onReadyClose);
              ready.on("error", onReadyError);
              signal.addEventListener("abort", onAbort, { once: true });
              void done.then(() => settle(() =>
                reject(spawnError ?? new Error("Bash scope bootstrap exited")),
              ));
            });
            signal.throwIfAborted();
            assertAlive();
            if (typeof running.pid !== "number" || !Number.isSafeInteger(running.pid) || running.pid <= 0) {
              throw new Error("Missing operation process");
            }
            return running.pid;
          },
          async observeLaunch() {
            assertAlive();
            if (running.pid === undefined) return null;
            return NodeFSP.realpath("/proc/" + running.pid + "/cwd").catch(() => null);
          },
          release() {
            signal.throwIfAborted();
            assertAlive();
            if (!running.stdin || running.stdin.destroyed) throw new Error("Missing operation gate");
            running.stdin.end("go\n");
          },
          async waitExit() {
            const code = await done;
            if (spawnError) throw spawnError;
            return code;
          },
          abort() {
            running.stdin?.destroy();
            if (!exited && !running.killed) running.kill?.("SIGKILL");
          },
          detachOutput() {
            running.stdout?.off("data", onData);
            running.stderr?.off("data", onData);
          },
          waitClosed: () => closed,
          exitSignal: () => exitSignal,
        };
      };
      // Shared admission lease lifecycle: reserve, launch, confirm, renew heartbeat, and finish.
      const runManagedShellLease = async (
        command: string,
        cwd: string,
        options: {
          signal?: AbortSignal;
          timeout?: number;
          env?: Record<string, string | undefined>;
          onData: (chunk: Buffer) => void;
        },
        toolCallId: string | undefined,
        onLaunch: ((cwd: string) => void) | undefined,
        startProcess: (launch: ManagedShellLaunch) => ManagedShellProcess,
      ) => {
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
        const send = async (action: string, extra: Record<string, unknown> = {}) => {
          const finishing = action === "finish";
          const response = await guard.resource({
            action, operationId, cwd, epoch, operation: projectScope?.getStore()?.operation,
            shell: finishing ? undefined : shell, ...extra,
          }, finishing ? undefined : signal);
          // A pending reservation never authorizes a launch or confirms a running process.
          if (response.status !== 200 && !(action === "reserve" && response.status === 202)) {
            throw new Error("Resource admission failed: " + (response.reason || action));
          }
          return response;
        };
        let proc: ManagedShellProcess | undefined;
        let heartbeat: Promise<void> | undefined;
        let renewError: unknown;
        let failed = false;
        try {
          // The host checks the conversation location lock on reserve, launch and
          // confirm. cwd is a launch location, never a bound on shell effects.
          let permit = await send("reserve");
          if (!permit.operationId || !permit.epoch) throw new Error("Missing operation identity");
          operationId = permit.operationId;
          epoch = permit.epoch;
          while (permit.status === 202) {
            await NodeTimers.setTimeout(500, undefined, { signal });
            permit = await send("reserve");
          }
          signal.throwIfAborted();
          const launch = await send("launch");
          if (!launch.directory) throw new Error("Missing operation scope");
          signal.throwIfAborted();
          const env = scrubManagedBashEnv(options.env ?? process.env);
          proc = startProcess({ directory: launch.directory, command, cwd, env, signal, onData: options.onData });
          const pid = await proc.waitReady();
          signal.throwIfAborted();
          await send("confirm", { pid });
          signal.throwIfAborted();
          // Observe the launcher's directory while this child is still waiting.
          // A later cd inside the command is not evidence about its launch.
          const launchDirectory = onLaunch && proc.observeLaunch ? await proc.observeLaunch() : null;
          signal.throwIfAborted();
          proc.release();
          if (launchDirectory) onLaunch?.(launchDirectory);
          heartbeat = (async () => {
            while (!signal.aborted) {
              await NodeTimers.setTimeout(5000, undefined, { signal });
              if (signal.aborted) return;
              await send("renew");
            }
          })().catch((error) => {
            if (!signal.aborted) {
              renewError = error;
              controller.abort(error);
            }
          });
          const exitCode = await proc.waitExit();
          signal.throwIfAborted();
          return { exitCode };
        } catch (error) {
          failed = true;
          if (options.signal?.aborted) throw new Error("aborted");
          if (timeout?.aborted) throw new Error("timeout:" + options.timeout);
          throw renewError ?? error;
        } finally {
          controller.abort();
          proc?.abort();
          await heartbeat;
          try {
            if (epoch !== undefined) await send("finish", { exitSignal: proc?.exitSignal() });
            // Only a confirmed drain lets us wait for the last bytes on inherited pipes.
            await proc?.waitClosed();
          } catch (error) {
            // Host rejection can already have drained the operation, making finish stale.
            if (!failed) throw error;
          } finally {
            proc?.detachOutput();
          }
        }
      };
      const managedBash = (toolCallId?: string, onLaunch?: (cwd: string) => void) => createBashToolDefinition(process.cwd(), {
        exposeSessionEnvironment: false,
        operations: {
          exec(command, cwd, options) {
            return runManagedShellLease(command, cwd, options, toolCallId, onLaunch, startLinuxManagedBash);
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
