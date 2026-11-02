import { createServer, type Server } from "node:http";
import { ErrorCode } from "@exodus/contracts";
import { startRuntime, type RuntimeHandle } from "./lifecycle.js";
import { writeGlobalStop } from "./stop-state/global-stop.js";
import { profilePaths } from "./profile/paths.js";

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return undefined;
}

const profileArg = argValue("--profile");
const port = Number(process.env.EXODUS_RUNTIME_PORT ?? "0");
const stopOnShutdown = process.argv.includes("--stop-service");

const started = startRuntime(profileArg);
if (!started.ok) {
  process.stderr.write(
    `exodus-runtime start failed [${started.code}]: ${started.detail}\n`,
  );
  // Lock failure or storage failure: never open writable HTTP paths.
  process.exit(started.lockFailed ? 75 : 1);
}

const runtime: RuntimeHandle = started.runtime;
let releasing = false;

function healthBody(): Record<string, unknown> {
  return {
    ok: true,
    service: "exodus-runtime",
    writable: runtime.writable,
    stopped: runtime.stopped,
    profileDir: runtime.profileDir,
    holderPid: runtime.holder.pid,
    ...(runtime.stopDoc
      ? { stopAt: runtime.stopDoc.at, stopReason: runtime.stopDoc.reason }
      : {}),
  };
}

const server: Server = createServer((req, res) => {
  if (req.url === "/health" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(healthBody()));
    return;
  }

  // Writable probe: only when not globally stopped.
  if (req.url === "/write-probe" && req.method === "POST") {
    if (!runtime.writable) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: ErrorCode.FORBIDDEN,
          detail: runtime.stopped ? "global stop active; writable paths closed" : "not writable",
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, written: true }));
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: ErrorCode.NOT_FOUND }));
});

function releaseAndExit(code: number): void {
  if (releasing) return;
  releasing = true;
  try {
    runtime.release();
  } catch {
    // ignore
  }
  server.close(() => process.exit(code));
  // Fallback if close hangs.
  setTimeout(() => process.exit(code), 2000).unref();
}

function normalShutdown(): void {
  // Normal signal path: release lock, do not persist emergency/global stop.
  releaseAndExit(0);
}

function controlledStopShutdown(): void {
  const paths = profilePaths(runtime.profileDir);
  const written = writeGlobalStop(paths.globalStop, "controlled-stop-service");
  if (!written.ok) {
    process.stderr.write(`exodus-runtime stop-state write failed: ${written.detail}\n`);
  } else {
    runtime.stopped = true;
    runtime.writable = false;
    runtime.stopDoc = written.doc;
    process.stdout.write("exodus-runtime wrote global stop\n");
  }
  releaseAndExit(0);
}

server.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  const bound =
    addr && typeof addr === "object" ? `127.0.0.1:${addr.port}` : String(addr);
  const mode = runtime.writable ? "writable" : "stopped-read-only";
  process.stdout.write(
    `exodus-runtime ready on http://${bound} (${mode}) profile=${runtime.profileDir}\n`,
  );
});

process.on("SIGINT", normalShutdown);
process.on("SIGTERM", () => {
  if (stopOnShutdown) controlledStopShutdown();
  else normalShutdown();
});
