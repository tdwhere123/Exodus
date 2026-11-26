/** Managed bash tool registration and cgroup bootstrap snippet injected into the Pi MCP extension. */
export const MANAGED_BASH_EXTENSION_SOURCE = String.raw`  if (requiresGuard) {
    pi.on("user_bash", () => ({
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
              const script = 'printf "%s" "$$" > "$1/cgroup.procs" || exit 125; ' +
                'printf R >&3; exec 3>&-; IFS= read -r gate && [ "$gate" = go ] || exit 125; ' +
                'exec /usr/bin/bwrap --die-with-parent --unshare-user --disable-userns --unshare-pid ' +
                '--unshare-cgroup --cap-drop ALL --bind / / --dev-bind /dev /dev --proc /proc ' +
                '--ro-bind /sys /sys --ro-bind /sys/fs/cgroup /sys/fs/cgroup -- /bin/bash -c "$2" </dev/null';
              const env = { ...(options.env ?? process.env) };
              delete env.BASH_ENV;
              delete env.ENV;
              child = NodeChild.spawn("/bin/sh", ["-c", script, "exodus-bash", launch.directory, command], {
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
