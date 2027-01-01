// @effect-diagnostics nodeBuiltinImport:off - Manages local cloudflared child process.
// @effect-diagnostics globalTimers:off - Manages health check interval and restart backoff timers.
// @effect-diagnostics globalDate:off - Records ISO timestamps for tunnel health probes.
import * as NodeChildProcess from "node:child_process";
import * as NodeProcess from "node:process";
import type {
  RemoteAccessMode,
  RemoteAccessProtocol,
  RemoteAccessStatus,
  UpdateRemoteAccessInput,
} from "@exodus/contracts/host";
import { RemoteAccessError } from "@exodus/contracts/host";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import {
  guardOutboundUrl,
  guardedOutboundFetch,
  nodeOutboundLookup,
  type GuardedHttpRequest,
  type OutboundLookup,
} from "../../../platform/http/outboundUrlGuard.ts";
import * as ServerSecretStore from "../../../platform/secrets/ServerSecretStoreTag.ts";
import * as ServerEnvironment from "../endpoints/ServerEnvironment.ts";

const TUNNEL_CONFIG_SECRET_KEY = "cloudflare-tunnel-config";
const NAMED_TUNNEL_TOKEN_SECRET_KEY = "cloudflare-named-tunnel-token";

const HEALTH_CHECK_INTERVAL_MS = 30_000;
const HEALTH_FAILURE_THRESHOLD = 2;
const BACKOFF_STEPS_MS = [2_000, 5_000, 15_000, 30_000] as const;

const CLOUDFLARED_INSTALL_HINT =
  "未检测到本机 cloudflared。请先安装：macOS 运行 brew install cloudflared，Windows 运行 winget install Cloudflare.cloudflared，Linux 请参考 Cloudflare 官方安装包。";

interface PersistedTunnelConfig {
  readonly mode: RemoteAccessMode;
  readonly namedHostname: string | null;
}

export interface ManagedCloudflaredProcess {
  readonly kill: () => void;
  readonly onOutput: (cb: (chunk: string) => void) => void;
  readonly onExit: (cb: (code: number | null, signal: string | null) => void) => void;
}

export interface CloudflaredRuntime {
  readonly lookup: OutboundLookup;
  readonly isBinaryAvailable: () => Promise<boolean>;
  readonly spawn: (
    args: readonly string[],
    environment?: Readonly<Record<string, string>>,
  ) => ManagedCloudflaredProcess;
  readonly probeEnvironment: (
    baseUrl: string,
    expectedEnvironmentId: string,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
  readonly nowIso?: () => string;
  readonly healthIntervalMs?: number;
  readonly backoffStepsMs?: readonly number[];
}

export function extractTryCloudflareUrl(text: string): string | null {
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  return match ? match[0].toLowerCase() : null;
}

export function isQuicFailureLog(text: string): boolean {
  return (
    /failed to accept quic/i.test(text) ||
    /quic:.*timeout/i.test(text) ||
    /failed to dial to edge with quic/i.test(text) ||
    /unable to establish connection.*quic/i.test(text) ||
    /udp.*buffer.*quic/i.test(text)
  );
}

export function normalizeNamedHostname(raw: string | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    if (!parsed.hostname || parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

const validateNamedTunnelHost = Effect.fn("CloudflaredTunnelManager.validateNamedHost")(function* (
  host: string | null,
  lookup: OutboundLookup,
) {
  const normalized = normalizeNamedHostname(host ?? undefined);
  if (normalized === null) {
    return yield* new RemoteAccessError({
      message: "请输入有效的公开 HTTPS 域名（例如 https://exodus.example.com）。",
    });
  }
  yield* guardOutboundUrl(normalized, (hostname) =>
    // URL.hostname contains brackets for IPv6 literals. Check the literal itself
    // via the same address guard, rather than mistaking it for unresolved DNS.
    hostname.startsWith("[") && hostname.endsWith("]")
      ? Effect.succeed([hostname.slice(1, -1)])
      : lookup(hostname),
  ).pipe(
    Effect.asVoid,
    Effect.catch((error) =>
      // Offline DNS is not proof of a private address or proof of public reachability.
      // Keep a candidate in starting; every actual probe repeats the pinned guard.
      error.reason === "dns"
        ? Effect.void
        : Effect.fail(
            new RemoteAccessError({ message: "公网域名必须使用公开可访问的 HTTPS 地址。" }),
          ),
    ),
    Effect.timeoutOrElse({ duration: "8 seconds", orElse: () => Effect.void }),
  );
  return normalized;
});

function encodeConfig(cfg: PersistedTunnelConfig): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(cfg));
}

function decodeConfig(bytes: Uint8Array): PersistedTunnelConfig | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<PersistedTunnelConfig>;
    if (parsed.mode !== "disabled" && parsed.mode !== "quick" && parsed.mode !== "named") {
      return null;
    }
    return {
      mode: parsed.mode,
      namedHostname: typeof parsed.namedHostname === "string" ? parsed.namedHostname : null,
    };
  } catch {
    return null;
  }
}

export function makeNodeCloudflaredRuntime(
  outbound: Pick<GuardedHttpRequest, "lookup" | "fetchImpl"> = { lookup: nodeOutboundLookup },
): CloudflaredRuntime {
  return {
    lookup: outbound.lookup,
    isBinaryAvailable: () =>
      new Promise<boolean>((resolve) => {
        const proc = NodeChildProcess.spawn("cloudflared", ["--version"], {
          stdio: "ignore",
        });
        proc.once("error", () => resolve(false));
        proc.once("exit", (code) => resolve(code === 0));
      }),
    spawn: (args, environment) => {
      const child = NodeChildProcess.spawn("cloudflared", [...args], {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...NodeProcess.env, TUNNEL_TOKEN: undefined, ...environment },
      });
      const outputListeners = new Set<(chunk: string) => void>();
      const exitListeners = new Set<(code: number | null, signal: string | null) => void>();
      const emit = (buf: Buffer | string) => {
        const text = typeof buf === "string" ? buf : buf.toString("utf8");
        for (const cb of outputListeners) cb(text);
      };
      child.stdout?.on("data", emit);
      child.stderr?.on("data", emit);
      child.once("error", () => {
        for (const cb of exitListeners) cb(1, null);
      });
      child.once("exit", (code, signal) => {
        for (const cb of exitListeners) cb(code, signal);
      });
      return {
        kill: () => {
          try {
            child.kill("SIGTERM");
          } catch {
            // Process already exited.
          }
        },
        onOutput: (cb) => {
          outputListeners.add(cb);
        },
        onExit: (cb) => {
          exitListeners.add(cb);
        },
      };
    },
    probeEnvironment: async (baseUrl, expectedEnvironmentId) => {
      try {
        const target = `${baseUrl.replace(/\/+$/u, "")}/.well-known/t3/environment`;
        if (new URL(target).protocol !== "https:") {
          return { ok: false, reason: "公网测通仅支持 HTTPS。" };
        }
        const res = await Effect.runPromise(
          guardedOutboundFetch({
            ...outbound,
            url: target,
            method: "GET",
            headers: { accept: "application/json" },
            maxRedirects: 0,
            maxBytes: 65_536,
            deadlineMs: 8_000,
          }),
        );
        if (res.status < 200 || res.status >= 300) {
          return { ok: false, reason: `公网测通失败（HTTP ${res.status}）` };
        }
        const json = JSON.parse(new TextDecoder().decode(res.body)) as { environmentId?: unknown };
        if (json.environmentId !== expectedEnvironmentId) {
          return { ok: false, reason: "公网域名指向的不是当前本机实例，请检查隧道配置。" };
        }
        return { ok: true };
      } catch {
        return { ok: false, reason: "公网 HTTPS 测通失败，请检查公开域名与网络连接。" };
      }
    },
  };
}

export interface CloudflaredTunnelManagerShape {
  readonly getStatus: Effect.Effect<RemoteAccessStatus>;
  readonly getVerifiedPublicUrl: Effect.Effect<string | null>;
  readonly configure: (
    input: UpdateRemoteAccessInput,
  ) => Effect.Effect<RemoteAccessStatus, RemoteAccessError>;
  readonly runHealthCheckNow: Effect.Effect<RemoteAccessStatus>;
  readonly shutdown: Effect.Effect<void>;
}

export class CloudflaredTunnelManager extends Context.Service<
  CloudflaredTunnelManager,
  CloudflaredTunnelManagerShape
>()("@exodus/server/host/connection/tunnel/CloudflaredTunnelManager") {}

export const makeWithRuntime = Effect.fn("CloudflaredTunnelManager.make")(function* (
  runtime: CloudflaredRuntime,
) {
  const config = yield* ServerConfig.ServerConfig;
  const serverEnv = yield* ServerEnvironment.ServerEnvironment;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const descriptor = yield* serverEnv.getDescriptor;
  const localEnvironmentId = descriptor.environmentId;
  const localPort = config.port;
  const nowIso = runtime.nowIso ?? (() => new Date().toISOString());
  const healthIntervalMs = runtime.healthIntervalMs ?? HEALTH_CHECK_INTERVAL_MS;
  const backoffSteps = runtime.backoffStepsMs ?? BACKOFF_STEPS_MS;

  const storedCfgBytes = yield* secretStore
    .get(TUNNEL_CONFIG_SECRET_KEY)
    .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));
  const storedCfg = Option.isSome(storedCfgBytes) ? decodeConfig(storedCfgBytes.value) : null;

  const storedTokenBytes = yield* secretStore
    .get(NAMED_TUNNEL_TOKEN_SECRET_KEY)
    .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));
  let cachedNamedToken: string | null = Option.isSome(storedTokenBytes)
    ? new TextDecoder().decode(storedTokenBytes.value).trim() || null
    : null;

  let cloudflaredInstalled = yield* Effect.promise(() => runtime.isBinaryAvailable());

  let state: RemoteAccessStatus = {
    mode: storedCfg?.mode ?? "disabled",
    state: "disabled",
    cloudflaredInstalled,
    publicUrl: null,
    namedHostname: storedCfg?.namedHostname ?? null,
    hasNamedToken: cachedNamedToken !== null,
    protocol: null,
    lastCheckedAt: null,
    error: null,
    installHint: cloudflaredInstalled ? null : CLOUDFLARED_INSTALL_HINT,
  };

  let activeProcess: ManagedCloudflaredProcess | null = null;
  let activeGeneration = 0;
  let candidateUrl: string | null = null;
  let activeProtocol: RemoteAccessProtocol = "quic";
  let consecutiveFailures = 0;
  let restartAttempts = 0;
  let healthTimer: ReturnType<typeof setInterval> | null = null;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearTimers = () => {
    if (healthTimer !== null) {
      clearInterval(healthTimer);
      healthTimer = null;
    }
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  };

  const stopCurrentProcess = () => {
    activeGeneration += 1;
    clearTimers();
    candidateUrl = null;
    consecutiveFailures = 0;
    if (activeProcess) {
      const proc = activeProcess;
      activeProcess = null;
      proc.kill();
    }
  };

  const verifyCandidateUrl = async (gen: number, url: string) => {
    const result = await runtime.probeEnvironment(url, localEnvironmentId);
    if (disposed || gen !== activeGeneration) return;
    const checkedAt = nowIso();
    if (result.ok) {
      consecutiveFailures = 0;
      restartAttempts = 0;
      state = {
        ...state,
        state: "connected",
        publicUrl: url,
        protocol: activeProtocol,
        lastCheckedAt: checkedAt,
        error: null,
      };
    } else {
      consecutiveFailures += 1;
      state = {
        ...state,
        state: consecutiveFailures >= HEALTH_FAILURE_THRESHOLD ? "starting" : state.state,
        publicUrl:
          state.state === "connected" && consecutiveFailures < HEALTH_FAILURE_THRESHOLD
            ? state.publicUrl
            : null,
        lastCheckedAt: checkedAt,
        error: result.reason,
      };
      if (consecutiveFailures >= HEALTH_FAILURE_THRESHOLD) {
        scheduleSelfHeal(gen, activeProtocol === "quic" ? "http2" : "http2", result.reason);
      }
    }
  };

  const scheduleSelfHeal = (gen: number, nextProtocol: RemoteAccessProtocol, reason: string) => {
    if (disposed || gen !== activeGeneration || state.mode === "disabled") return;
    // Invalidate callbacks before terminating: kill can synchronously emit exit.
    stopCurrentProcess();
    const restartGeneration = activeGeneration;
    const delay = backoffSteps[Math.min(restartAttempts, backoffSteps.length - 1)] ?? 30_000;
    restartAttempts += 1;
    activeProtocol = nextProtocol;
    state = {
      ...state,
      state: "starting",
      publicUrl: null,
      protocol: nextProtocol,
      error: reason,
    };
    const modeToRestart = state.mode;
    if (modeToRestart === "disabled") return;
    const hostToRestart = state.namedHostname;
    if (delay <= 0) {
      queueMicrotask(() => {
        if (disposed || restartGeneration !== activeGeneration || state.mode !== modeToRestart)
          return;
        startTunnelSync(modeToRestart, hostToRestart, nextProtocol);
      });
    } else {
      restartTimer = setTimeout(() => {
        if (disposed || restartGeneration !== activeGeneration || state.mode !== modeToRestart)
          return;
        startTunnelSync(modeToRestart, hostToRestart, nextProtocol);
      }, delay);
    }
  };

  const startTunnelSync = (
    mode: "quick" | "named",
    namedHostname: string | null,
    protocol: RemoteAccessProtocol,
  ) => {
    stopCurrentProcess();
    const gen = activeGeneration;
    activeProtocol = protocol;
    consecutiveFailures = 0;

    const args =
      mode === "quick"
        ? [
            "tunnel",
            "--no-autoupdate",
            "--protocol",
            protocol,
            "--url",
            `http://127.0.0.1:${localPort}`,
          ]
        : ["tunnel", "--no-autoupdate", "--protocol", protocol, "run"];

    candidateUrl = mode === "named" ? namedHostname : null;
    state = {
      ...state,
      mode,
      state: "starting",
      publicUrl: null,
      namedHostname,
      hasNamedToken: cachedNamedToken !== null,
      protocol,
      error: null,
      installHint: null,
    };

    const proc = runtime.spawn(
      args,
      mode === "named" ? { TUNNEL_TOKEN: cachedNamedToken ?? "" } : undefined,
    );
    activeProcess = proc;

    proc.onOutput((chunk) => {
      if (disposed || gen !== activeGeneration) return;
      if (mode === "quick" && candidateUrl === null) {
        const detected = extractTryCloudflareUrl(chunk);
        if (detected) {
          candidateUrl = detected;
          void verifyCandidateUrl(gen, detected);
        }
      }
      if (protocol === "quic" && isQuicFailureLog(chunk)) {
        scheduleSelfHeal(gen, "http2", "检测到 QUIC 连接受限，已自动切换为 HTTP/2 重连。");
      }
    });

    proc.onExit((code) => {
      if (disposed || gen !== activeGeneration) return;
      const nextProto: RemoteAccessProtocol = protocol === "quic" ? "http2" : "http2";
      scheduleSelfHeal(
        gen,
        nextProto,
        `隧道进程异常退出（code=${code ?? "unknown"}），正在自动恢复连接。`,
      );
    });

    if (mode === "named" && candidateUrl !== null) {
      void verifyCandidateUrl(gen, candidateUrl);
    }

    healthTimer = setInterval(() => {
      if (disposed || gen !== activeGeneration || candidateUrl === null) return;
      void verifyCandidateUrl(gen, candidateUrl);
    }, healthIntervalMs);
  };

  const persistConfig = (next: PersistedTunnelConfig) =>
    secretStore.set(TUNNEL_CONFIG_SECRET_KEY, encodeConfig(next)).pipe(Effect.ignore);

  const configure = Effect.fn("CloudflaredTunnelManager.configure")(function* (
    input: UpdateRemoteAccessInput,
  ) {
    const candidateHost =
      input.namedHostname !== undefined
        ? normalizeNamedHostname(input.namedHostname)
        : state.namedHostname;
    // Reject a confirmed nonpublic destination before rotating a secret,
    // persisting the configuration, or disrupting the current tunnel.
    const normalizedHost =
      input.mode === "named"
        ? yield* validateNamedTunnelHost(candidateHost, runtime.lookup)
        : candidateHost;
    cloudflaredInstalled = yield* Effect.promise(() => runtime.isBinaryAvailable());

    if (input.namedToken !== undefined && input.namedToken.trim().length > 0) {
      const cleanToken = input.namedToken.trim();
      yield* secretStore
        .set(NAMED_TUNNEL_TOKEN_SECRET_KEY, new TextEncoder().encode(cleanToken))
        .pipe(
          Effect.mapError(
            () => new RemoteAccessError({ message: "无法加密保存 Cloudflare Tunnel Token。" }),
          ),
        );
      cachedNamedToken = cleanToken;
    }

    if (input.mode === "disabled") {
      stopCurrentProcess();
      restartAttempts = 0;
      state = {
        mode: "disabled",
        state: "disabled",
        cloudflaredInstalled,
        publicUrl: null,
        namedHostname: normalizedHost,
        hasNamedToken: cachedNamedToken !== null,
        protocol: null,
        lastCheckedAt: nowIso(),
        error: null,
        installHint: cloudflaredInstalled ? null : CLOUDFLARED_INSTALL_HINT,
      };
      yield* persistConfig({ mode: "disabled", namedHostname: normalizedHost });
      return state;
    }

    if (!cloudflaredInstalled) {
      stopCurrentProcess();
      state = {
        mode: input.mode,
        state: "error",
        cloudflaredInstalled: false,
        publicUrl: null,
        namedHostname: normalizedHost,
        hasNamedToken: cachedNamedToken !== null,
        protocol: null,
        lastCheckedAt: nowIso(),
        error: "本机尚未安装 cloudflared，无法开启公网隧道。",
        installHint: CLOUDFLARED_INSTALL_HINT,
      };
      return state;
    }

    if (input.mode === "named" && !cachedNamedToken) {
      return yield* new RemoteAccessError({
        message: "请填写 Cloudflare Tunnel Token。",
      });
    }

    restartAttempts = 0;
    yield* persistConfig({ mode: input.mode, namedHostname: normalizedHost });
    startTunnelSync(input.mode, normalizedHost, "quic");
    return state;
  });

  const runHealthCheckNow = Effect.fn("CloudflaredTunnelManager.runHealthCheckNow")(function* () {
    if (candidateUrl !== null) {
      yield* Effect.promise(() => verifyCandidateUrl(activeGeneration, candidateUrl!));
    }
    return state;
  });

  const shutdown = Effect.sync(() => {
    disposed = true;
    stopCurrentProcess();
  });

  yield* Effect.addFinalizer(() => shutdown);

  return CloudflaredTunnelManager.of({
    getStatus: Effect.sync(() => state),
    getVerifiedPublicUrl: Effect.sync(() => (state.state === "connected" ? state.publicUrl : null)),
    configure,
    runHealthCheckNow: runHealthCheckNow(),
    shutdown,
  });
});

export const layer = Layer.effect(
  CloudflaredTunnelManager,
  Effect.suspend(() => makeWithRuntime(makeNodeCloudflaredRuntime())),
);
