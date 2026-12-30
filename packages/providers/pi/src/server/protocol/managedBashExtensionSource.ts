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
    type ManagedShellToolName = "bash" | "powershell";
    type CommandLocation = { readonly host: string; readonly cwd: string };
    const shellToolsToRegister: ManagedShellToolName[] =
      guard && !guard.isMaintenanceSession?.()
        ? bridgeOnly
          ? (["bash", "powershell"] as const).filter((name) => allows(name))
          : allows("bash")
            ? ["bash"]
            : []
        : [];
    if (shellToolsToRegister.length > 0) {
      type ManagedShellLaunch = {
        readonly directory: string;
        readonly command: string;
        readonly cwd: string;
        readonly env: Record<string, string>;
        readonly signal: AbortSignal;
        readonly onData: (chunk: Buffer) => void;
      };
      type ManagedShellProcess = {
        readonly waitExit: () => Promise<number | null>;
        readonly abort: () => void;
        readonly detachOutput: () => void;
        readonly waitClosed: () => Promise<void>;
        readonly exitSignal: () => "SIGKILL" | undefined;
      };
      type LinuxManagedShellProcess = ManagedShellProcess & {
        readonly waitReady: () => Promise<number>;
        readonly observeLaunch: () => Promise<string | null>;
        readonly release: () => void;
      };
      const wrapSpawnedProcess = (
        running: ReturnType<typeof NodeChild.spawn>,
        signal: AbortSignal,
        onData: (chunk: Buffer) => void,
      ) => {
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
        running.stdout?.on("data", onData);
        running.stderr?.on("data", onData);
        return {
          done,
          getSpawnError: () => spawnError,
          setSpawnError: (error: Error) => { spawnError ??= error; },
          hasExited: () => exited,
          isAlive: () =>
            !spawnError && !exited && running.exitCode == null && running.signalCode == null && !running.killed,
          process: {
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
          } satisfies ManagedShellProcess,
        };
      };
      // Platform-specific Linux bootstrap: attach the child to the cgroup scope, wait for fd 3
      // readiness, and keep the payload blocked behind stdin until host confirmation passes.
      const startLinuxManagedBash = ({
        directory, command, cwd, env, signal, onData,
      }: ManagedShellLaunch): LinuxManagedShellProcess => {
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
        const state = wrapSpawnedProcess(running, signal, onData);
        running.stdin?.on("error", (error) => { state.setSpawnError(error); });
        const assertAlive = () => {
          if (!state.isAlive()) {
            throw state.getSpawnError() ?? new Error("Bash scope bootstrap exited");
          }
        };
        return {
          ...state.process,
          async waitReady() {
            const ready = running.stdio[3];
            if (!ready || !("read" in ready)) throw new Error("Missing operation handshake");
            ready.on("error", (error) => { state.setSpawnError(error); });
            await new Promise<void>((resolve, reject) => {
              if (signal.aborted) {
                reject(signal.reason);
                return;
              }
              if (state.hasExited()) {
                reject(state.getSpawnError() ?? new Error("Bash scope bootstrap exited"));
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
              void state.done.then(() => settle(() =>
                reject(state.getSpawnError() ?? new Error("Bash scope bootstrap exited")),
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
        };
      };
      const CONTAINER_ID_PATTERN = /^[0-9a-f]{64}$/;
      const ISOLATED_CLI_ENV_KEYS = process.platform === "win32"
        ? new Set([
            "SYSTEMROOT",
            "SYSTEMDRIVE",
            "WINDIR",
            "USERPROFILE",
            "HOME",
            "LOCALAPPDATA",
            "APPDATA",
            "TEMP",
            "TMP",
          ])
        : new Set(["HOME", "TMPDIR", "USER", "LOGNAME"]);
      // Never forward host environment into the container or let options.env reconfigure Docker.
      const buildIsolatedCliEnv = () => {
        const next: Record<string, string> = {};
        for (const [key, value] of Object.entries(process.env)) {
          if (value === undefined) continue;
          if (ISOLATED_CLI_ENV_KEYS.has(key.toUpperCase())) next[key] = value;
        }
        return next;
      };
      const isolatedInterpreterArgs = (toolName: ManagedShellToolName, command: string) =>
        toolName === "powershell"
          ? ["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]
          : ["/bin/bash", "-c", command];
      const validateIsolatedExec = (
        expectedContainerId: string,
        expectedDirectory: string,
        confirmed: {
          readonly directory?: unknown;
          readonly containerId?: unknown;
          readonly isolatedExec?: unknown;
        },
      ) => {
        if (confirmed.directory !== undefined && confirmed.directory !== expectedDirectory) {
          throw new Error("Mismatched operation scope");
        }
        if (confirmed.containerId !== undefined && confirmed.containerId !== expectedContainerId) {
          throw new Error("Mismatched isolated container identity");
        }
        const exec = confirmed.isolatedExec as {
          readonly command?: unknown;
          readonly args?: unknown;
          readonly cwd?: unknown;
        } | undefined;
        if (!exec || typeof exec !== "object" || Array.isArray(exec)) {
          throw new Error("Missing isolated exec configuration");
        }
        if (typeof exec.command !== "string" || exec.command.trim().length === 0) {
          throw new Error("Invalid isolated exec command");
        }
        if (
          !Array.isArray(exec.args) ||
          exec.args.length === 0 ||
          exec.args.some((arg) => typeof arg !== "string" || arg.length === 0)
        ) {
          throw new Error("Invalid isolated exec arguments");
        }
        const args = exec.args as readonly string[];
        const execIndex = args.indexOf("exec");
        if (
          execIndex < 0 ||
          args.at(-1) !== expectedContainerId ||
          !args.slice(execIndex + 1, -1).includes("-i")
        ) {
          throw new Error("Mismatched or invalid isolated container exec prefix");
        }
        return { command: exec.command, args, cwd: typeof exec.cwd === "string" ? exec.cwd : "/workspace" };
      };
      const startDesktopIsolatedShell = (
        toolName: ManagedShellToolName,
        isolatedExec: { readonly command: string; readonly args: readonly string[] },
        command: string,
        cwd: string,
        signal: AbortSignal,
        onData: (chunk: Buffer) => void,
      ): ManagedShellProcess => {
        const running = NodeChild.spawn(
          isolatedExec.command,
          [...isolatedExec.args, ...isolatedInterpreterArgs(toolName, command)],
          {
            cwd,
            env: buildIsolatedCliEnv(),
            stdio: ["ignore", "pipe", "pipe"],
            signal,
            killSignal: "SIGKILL",
            ...(process.platform === "win32" ? { windowsHide: true } : {}),
          },
        );
        return wrapSpawnedProcess(running, signal, onData).process;
      };
      // Shared admission lease lifecycle: reserve, launch, confirm, renew heartbeat, and finish.
      const runManagedShellLease = async (
        toolName: ManagedShellToolName,
        command: string,
        cwd: string,
        options: {
          signal?: AbortSignal;
          timeout?: number;
          env?: Record<string, string | undefined>;
          onData: (chunk: Buffer) => void;
        },
        toolCallId: string | undefined,
        onLaunch: ((location: CommandLocation) => void) | undefined,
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
          Buffer.byteLength(JSON.stringify([toolName, command])) <= 16384
          ? { tool: toolName, toolCallId, command } : undefined;
        const send = async (action: string, extra: Record<string, unknown> = {}) => {
          const finishing = action === "finish";
          const response = await guard.resource({
            action,
            operationId,
            cwd,
            epoch,
            operation: projectScope?.getStore()?.operation,
            ...(finishing ? {} : shell !== undefined ? { shell } : { shellTool: toolName }),
            ...extra,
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
          if (bridgeOnly) {
            if (typeof launch.containerId !== "string" || !CONTAINER_ID_PATTERN.test(launch.containerId)) {
              throw new Error("Missing or invalid isolated container identity");
            }
            const confirmed = await send("confirm");
            signal.throwIfAborted();
            const isolatedExec = validateIsolatedExec(launch.containerId, launch.directory, confirmed);
            signal.throwIfAborted();
            proc = startDesktopIsolatedShell(toolName, isolatedExec, command, cwd, signal, options.onData);
            onLaunch?.({ host: "Linux container", cwd: isolatedExec.cwd });
          } else {
            const env = scrubManagedBashEnv(options.env ?? process.env);
            const linuxProc = startLinuxManagedBash({
              directory: launch.directory, command, cwd, env, signal, onData: options.onData,
            });
            proc = linuxProc;
            const pid = await linuxProc.waitReady();
            signal.throwIfAborted();
            await send("confirm", { pid });
            signal.throwIfAborted();
            // Observe the launcher's directory while this child is still waiting.
            // A later cd inside the command is not evidence about its launch.
            const launchDirectory = onLaunch ? await linuxProc.observeLaunch() : null;
            signal.throwIfAborted();
            linuxProc.release();
            if (launchDirectory) onLaunch?.({ host: NodeOS.hostname(), cwd: launchDirectory });
          }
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
      const createShellTool = (
        toolName: ManagedShellToolName,
        toolCallId?: string,
        onLaunch?: (location: CommandLocation) => void,
      ) => {
        const factory = toolName === "powershell" ? createPowerShellToolDefinition : createBashToolDefinition;
        return factory(process.cwd(), {
          exposeSessionEnvironment: false,
          operations: {
            exec(command, cwd, options) {
              return runManagedShellLease(toolName, command, cwd, options, toolCallId, onLaunch);
            },
          },
        });
      };
      for (const toolName of shellToolsToRegister) {
        const definition = createShellTool(toolName);
        registeredManagedShellTools.add(toolName);
        registerNative(pi, {
          ...definition,
          async execute(...args: Parameters<typeof definition.execute>) {
            let location: CommandLocation | undefined;
            const result = await createShellTool(toolName, args[0], (next) => {
              location = next;
            }).execute(...args);
            if (!location) return result;
            return {
              ...result,
              details: {
                ...result.details,
                exodusCommandLocation: location,
              },
            };
          },
        });
      }
    }
  }`;
