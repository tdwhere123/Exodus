import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ErrorCode } from "@exodus/contracts";
import { attachPiWire, startRuntime, type RuntimeHandle } from "./lifecycle.js";
import { writeGlobalStop } from "./stop-state/global-stop.js";
import { profilePaths } from "./profile/paths.js";
import { authorizeLocalRequest } from "./local-auth/middleware.js";
import { handleSettingsRequest, type SettingsContext } from "./http/settings-routes.js";
import {
  DESKTOP_HOST_ACTOR,
  handleBizRequest,
  handleViewStream,
  type BizHttpContext,
} from "./http/biz-routes.js";
import { redactSecrets } from "./creds/vault.js";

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

/** In-memory log lines for tests; secrets must be redacted before push. */
const logBuffer: string[] = [];
const knownSecrets: string[] = [];

function safeLog(line: string): void {
  const redacted = redactSecrets(line, knownSecrets);
  logBuffer.push(redacted);
  // Avoid printing secrets to stdout/stderr — only operational status.
  if (!redacted.includes("[REDACTED]") && !/api[_-]?key|bearer\s+[a-z0-9_-]{8,}/i.test(redacted)) {
    // settings routes already redact; keep bootstrap quiet except ready line
  }
}

function healthBody(minimal: boolean): Record<string, unknown> {
  if (minimal) {
    return {
      ok: true,
      service: "exodus-runtime",
      writable: runtime.writable,
      stopped: runtime.stopped,
    };
  }
  return {
    ok: true,
    service: "exodus-runtime",
    writable: runtime.writable,
    stopped: runtime.stopped,
    profileDir: runtime.profileDir,
    holderPid: runtime.holder.pid,
    bizOpen: Boolean(runtime.biz),
    ...(runtime.stopDoc
      ? { stopAt: runtime.stopDoc.at, stopReason: runtime.stopDoc.reason }
      : {}),
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function rejectAuth(res: ServerResponse, auth: { status: number; code: string; detail: string }): void {
  sendJson(res, auth.status, { error: auth.code, detail: auth.detail });
}

const paths = profilePaths(runtime.profileDir);

const settingsCtx: SettingsContext = {
  paths: {
    providersConfig: paths.providersConfig,
    credentialsVault: paths.credentialsVault,
    localAuthToken: paths.localAuthToken,
  },
  knownSecrets,
  log: safeLog,
  writable: runtime.writable,
};

function bizCtx(): BizHttpContext {
  return {
    store: runtime.biz,
    hub: runtime.viewHub,
    writable: runtime.writable,
    hostActor: DESKTOP_HOST_ACTOR,
    generations: runtime.generations,
    deliveryDeps: runtime.deliveryDeps,
    ensureLogicalSession: runtime.ensureLogicalSession,
  };
}

async function dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const urlPath = req.url?.split("?")[0] ?? "/";

  // Host check on every route; health may skip bearer (design §19 minimal unauth health).
  const isHealth =
    (urlPath === "/health" || urlPath === "/v1/health") && req.method === "GET";
  const auth = authorizeLocalRequest(req, runtime.auth.token, {
    requireBearer: !isHealth,
  });
  if (!auth.ok) {
    rejectAuth(res, auth);
    return;
  }

  if (isHealth) {
    // Unauthenticated health: minimal fields only (no profile path / pid).
    const hasBearer = Boolean(req.headers.authorization);
    sendJson(res, 200, healthBody(!hasBearer));
    return;
  }

  if (urlPath === "/write-probe" && req.method === "POST") {
    if (!runtime.writable) {
      sendJson(res, 503, {
        error: ErrorCode.FORBIDDEN,
        detail: runtime.stopped ? "global stop active; writable paths closed" : "not writable",
      });
      return;
    }
    sendJson(res, 200, { ok: true, written: true });
    return;
  }

  settingsCtx.writable = runtime.writable;
  const handledSettings = await handleSettingsRequest(req, res, settingsCtx);
  if (handledSettings) return;

  const ctx = bizCtx();
  if (handleViewStream(req, res, ctx)) return;

  const handledBiz = await handleBizRequest(req, res, ctx);
  if (handledBiz) return;

  sendJson(res, 404, { error: ErrorCode.NOT_FOUND });
}

const server: Server = createServer((req, res) => {
  void dispatch(req, res).catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    safeLog(`request error: ${msg}`);
    if (!res.headersSent) {
      sendJson(res, 500, { error: ErrorCode.STORAGE_UNAVAILABLE, detail: "internal error" });
    }
  });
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
  const p = profilePaths(runtime.profileDir);
  const written = writeGlobalStop(p.globalStop, "controlled-stop-service");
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

async function main(): Promise<void> {
  const wired = await attachPiWire(runtime);
  if (!wired.ok) {
    process.stderr.write(`exodus-runtime pi-wire skipped: ${wired.detail}\n`);
  }

  // Bind loopback only — never 0.0.0.0 by default.
  await new Promise<void>((resolve, reject) => {
    server.listen(port, "127.0.0.1", () => resolve());
    server.on("error", reject);
  });
  const addr = server.address();
  const bound =
    addr && typeof addr === "object" ? `127.0.0.1:${addr.port}` : String(addr);
  const mode = runtime.writable ? "writable" : "stopped-read-only";
  const pi = runtime.deliveryDeps ? "pi-wired" : "pi-unwired";
  process.stdout.write(
    `exodus-runtime ready on http://${bound} (${mode}, ${pi}) profile=${runtime.profileDir}\n`,
  );

  process.on("SIGINT", normalShutdown);
  process.on("SIGTERM", () => {
    if (stopOnShutdown) controlledStopShutdown();
    else normalShutdown();
  });
}

void main().catch((err) => {
  process.stderr.write(
    `exodus-runtime boot failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  try {
    runtime.release();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
