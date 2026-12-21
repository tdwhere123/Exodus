import { ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SynchronizedRef from "effect/SynchronizedRef";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";

import * as ServerEnvironment from "../../../host/connection/endpoints/ServerEnvironment.ts";
import { settlePreparedContextEvidence } from "../../../execution/context/contextEvidence.ts";
import * as McpInvocationContext from "../../../protocol/command/McpInvocationContext.ts";
import * as McpProviderSession from "@exodus/provider-core/server/mcpSession";

export interface McpIssuedCredential {
  readonly config: McpProviderSession.McpProviderSessionConfig;
}

type CredentialPort = ProviderMcpCredentialPort.ProviderMcpCredentialPort["Service"];

export interface McpSessionRegistryShape extends Pick<
  CredentialPort,
  "touch" | "revokeProviderSession" | "revokeThread" | "armMaintenance" | "revokeMaintenance"
> {
  readonly issue: (
    request: ProviderMcpCredentialPort.McpCredentialRequest,
  ) => Effect.Effect<McpIssuedCredential>;
  readonly resolve: (
    rawToken: string,
  ) => Effect.Effect<McpInvocationContext.McpThreadInvocationScope | undefined>;
  readonly resolveBarrier?: (
    rawToken: string,
  ) => Effect.Effect<McpInvocationContext.McpThreadInvocationScope | undefined>;
  /** Undefined steer IDs mean authorization only. An empty list still submits the active turn. */
  readonly authorizeExecutionSend?: <E>(
    caller: McpInvocationContext.McpThreadCaller,
    requestedSteerAssemblyIds: readonly string[] | undefined,
    authorize: (assemblyIds: readonly string[]) => Effect.Effect<boolean, E>,
  ) => Effect.Effect<boolean, E>;
  readonly authorizeMaintenance?: <E>(
    caller: McpInvocationContext.McpThreadCaller,
    operationId: string,
    authorize: Effect.Effect<boolean, E>,
  ) => Effect.Effect<boolean, E>;
  readonly getExecutionContext?: (
    caller: McpInvocationContext.McpThreadCaller,
  ) => Effect.Effect<RunContext | undefined>;
  readonly acknowledgeExecutionContext?: (
    caller: McpInvocationContext.McpThreadCaller,
    deliveryId: string,
  ) => Effect.Effect<boolean>;
  readonly revokeAll: Effect.Effect<void>;
}

export class McpSessionRegistry extends Context.Service<
  McpSessionRegistry,
  McpSessionRegistryShape
>()("@exodus/server/transport/mcp/server/McpSessionRegistry") {}

interface AliveMark {
  readonly wallMs: number;
  readonly monotonicMs: number;
}

interface RunContext {
  readonly deliveryId: string;
  readonly assemblyId: string;
  readonly steerAssemblyIds: ReadonlySet<string>;
  readonly active: boolean;
  readonly stablePrefix: string | null;
  readonly acked: boolean;
}

interface CredentialRecord {
  readonly tokenHash: string;
  readonly purpose: "mcp" | "barrier";
  readonly scope: McpInvocationContext.McpThreadInvocationScope;
  readonly lastAlive: AliveMark;
  /** Set when a request finds the token idle; only `touch` clears it, whatever the clocks do. */
  readonly expired: boolean;
  readonly context?: RunContext;
  readonly maintenanceOperationId?: string | undefined;
}

interface RegistryState {
  readonly records: ReadonlyMap<string, CredentialRecord>;
}

export interface McpSessionRegistryOptions {
  readonly livenessWindowMs?: number;
  /** Drives both the wall and monotonic readings. */
  readonly now?: () => number;
}

/**
 * `/mcp` is outside environment auth, so idle tokens stop authenticating.
 * Keep expired records until explicit revocation: a trusted provider turn can
 * refresh the token its subprocess still holds; MCP requests cannot.
 */
const DEFAULT_LIVENESS_WINDOW_MS = 24 * 60 * 60 * 1_000;

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const tokenFromBytes = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

// The larger elapsed reading wins: stepping the wall clock back cannot extend a token,
// and wall time that passes while the host sleeps still counts.
const idleMs = (since: AliveMark, now: AliveMark): number =>
  Math.max(now.wallMs - since.wallMs, now.monotonicMs - since.monotonicMs);

const getHttpMcpEndpointHost = (address: NetAddress.IpAddress): string =>
  NetAddress.isUnspecified(address)
    ? "127.0.0.1"
    : NetAddress.formatUrlHostString(NetAddress.formatIp(address));

const matching = (record: CredentialRecord, caller: McpInvocationContext.McpThreadCaller) =>
  record.scope.thread.providerSessionId === caller.providerSessionId &&
  caller.execution !== undefined &&
  record.scope.thread.execution?.runId === caller.execution.runId &&
  record.scope.thread.execution.bindingId === caller.execution.bindingId &&
  record.scope.thread.execution.bindingGeneration === caller.execution.bindingGeneration;

function makeMaintenancePermits(
  state: SynchronizedRef.SynchronizedRef<RegistryState>,
): Pick<McpSessionRegistryShape, "armMaintenance" | "revokeMaintenance" | "authorizeMaintenance"> {
  return {
    armMaintenance: Effect.fn("McpSessionRegistry.armMaintenance")(
      (providerSessionId, settledRunId, operationId) =>
        SynchronizedRef.modify(state, (current) => {
          const record = Array.from(current.records.values()).find(
            (value) =>
              value.purpose === "barrier" &&
              !value.expired &&
              value.scope.thread.providerSessionId === providerSessionId &&
              value.scope.thread.execution?.runId === settledRunId,
          );
          if (
            record === undefined ||
            record.maintenanceOperationId !== undefined ||
            record.context?.active === true
          )
            return [false, current] as const;
          return [
            true,
            {
              records: new Map(current.records).set(record.tokenHash, {
                ...record,
                maintenanceOperationId: operationId,
              }),
            },
          ] as const;
        }),
    ),
    revokeMaintenance: Effect.fn("McpSessionRegistry.revokeMaintenance")(
      (providerSessionId, operationId) =>
        SynchronizedRef.update(state, (current) => {
          const record = Array.from(current.records.values()).find(
            (value) =>
              value.purpose === "barrier" &&
              value.scope.thread.providerSessionId === providerSessionId &&
              value.maintenanceOperationId === operationId,
          );
          if (record === undefined) return current;
          return {
            records: new Map(current.records).set(record.tokenHash, {
              ...record,
              maintenanceOperationId: undefined,
            }),
          };
        }),
    ),
    authorizeMaintenance: Effect.fn("McpSessionRegistry.authorizeMaintenance")(
      (caller, operationId, authorize) =>
        SynchronizedRef.modifyEffect(state, (current) => {
          const armed = Array.from(current.records.values()).some(
            (record) =>
              record.purpose === "barrier" &&
              !record.expired &&
              record.maintenanceOperationId === operationId &&
              matching(record, caller),
          );
          return (armed ? authorize : Effect.succeed(false)).pipe(
            Effect.map((allowed) => [allowed, current] as const),
          );
        }),
    ),
  };
}

const aliveMark = (now: McpSessionRegistryOptions["now"]): Effect.Effect<AliveMark> =>
  now
    ? Effect.sync(() => {
        const timestamp = now();
        return { wallMs: timestamp, monotonicMs: timestamp };
      })
    : Effect.all({
        wallMs: Clock.currentTimeMillis,
        monotonicMs: Clock.monotonicTimeNanos.pipe(
          Effect.map((nanos) => Number(nanos / 1_000_000n)),
        ),
      });

const makeExecutionContextStore = (
  state: SynchronizedRef.SynchronizedRef<RegistryState>,
  sql: SqlClient.SqlClient | undefined,
) => {
  const setContext = Effect.fn("McpSessionRegistry.setExecutionContext")(function* (
    caller: McpInvocationContext.McpThreadCaller,
    update: (context: RunContext | undefined) => RunContext | undefined,
  ) {
    return yield* SynchronizedRef.modify(state, ({ records }) => {
      const next = new Map(records);
      let changed: RunContext | undefined;
      for (const [key, record] of records) {
        if (!matching(record, caller)) continue;
        const context = update(record.context);
        if (context === undefined) continue;
        next.set(key, { ...record, context });
        changed = context;
      }
      return [changed, { records: next }] as const;
    });
  });

  const getExecutionContext = Effect.fn("McpSessionRegistry.getExecutionContext")(function* (
    caller: McpInvocationContext.McpThreadCaller,
  ) {
    const { records } = yield* SynchronizedRef.get(state);
    return Array.from(records.values()).find(
      (record) => record.purpose === "mcp" && !record.expired && matching(record, caller),
    )?.context;
  });

  const settleUnknown = Effect.fn("McpSessionRegistry.settleUnknown")(function* (
    caller: McpInvocationContext.McpThreadCaller,
    assemblyId: string,
  ) {
    if (sql === undefined || caller.execution === undefined) return;
    yield* settlePreparedContextEvidence(caller.execution.runId, "unknown", [assemblyId]).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catch((cause) => Effect.logError("Failed to settle Exodus context evidence", cause)),
    );
  });

  const finishContext = Effect.fn("McpSessionRegistry.finishExecutionContext")(function* (
    caller: McpInvocationContext.McpThreadCaller,
    deliveryId: string,
  ) {
    const finished = yield* setContext(caller, (context) =>
      context?.active === true && context.deliveryId === deliveryId
        ? { ...context, active: false, stablePrefix: null, acked: false }
        : undefined,
    );
    if (finished !== undefined) yield* settleUnknown(caller, finished.assemblyId);
  });

  const finishSteerContext = Effect.fn("McpSessionRegistry.finishSteerContext")(function* (
    caller: McpInvocationContext.McpThreadCaller,
    deliveryId: string,
    assemblyId: string,
  ) {
    const finished = yield* setContext(caller, (context) => {
      if (context?.deliveryId !== deliveryId || !context.steerAssemblyIds.has(assemblyId)) return;
      const steerAssemblyIds = new Set(context.steerAssemblyIds);
      steerAssemblyIds.delete(assemblyId);
      return { ...context, steerAssemblyIds };
    });
    if (finished !== undefined) yield* settleUnknown(caller, assemblyId);
  });

  return { setContext, getExecutionContext, finishContext, finishSteerContext };
};

const buildCredentialScope = (
  environmentId: McpInvocationContext.McpThreadInvocationScope["environmentId"],
  providerSessionId: string,
  request: ProviderMcpCredentialPort.McpCredentialRequest,
  issuedAt: number,
): McpInvocationContext.McpThreadInvocationScope => {
  const browserToolsAvailable = request.browserToolsAvailable ?? true;
  return {
    environmentId,
    requestNamespace: providerSessionId,
    thread: {
      threadId: ThreadId.make(request.threadId),
      providerSessionId,
      providerInstanceId: ProviderInstanceId.make(request.providerInstanceId),
      ...(request.execution === undefined
        ? {}
        : { execution: Object.freeze({ ...request.execution }) }),
      subagent: request.subagent === true,
    },
    client: undefined,
    capabilities: new Set<McpInvocationContext.McpCapability>([
      "orchestration",
      "worktree",
      "pull-requests",
      "issues",
      ...(request.capabilities ?? (browserToolsAvailable ? (["preview"] as const) : [])),
    ]),
    issuedAt,
  };
};

const buildExecutionHandle = (deps: {
  readonly execution: NonNullable<ProviderMcpCredentialPort.McpCredentialRequest["execution"]>;
  readonly barrierEndpoint: string;
  readonly barrierToken: string;
  readonly caller: McpInvocationContext.McpThreadCaller;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly contextStore: ReturnType<typeof makeExecutionContextStore>;
}) => ({
  ...deps.execution,
  barrierEndpoint: deps.barrierEndpoint,
  barrierToken: deps.barrierToken,
  armContext: Effect.fn("McpSessionRegistry.armExecutionContext")(function* (
    stablePrefix: string,
    assemblyId: string,
  ) {
    const deliveryId = yield* deps.random.uuidV4();
    const armed = yield* deps.contextStore.setContext(deps.caller, () => ({
      deliveryId,
      assemblyId,
      steerAssemblyIds: new Set(),
      stablePrefix,
      active: true,
      acked: false,
    }));
    return armed === undefined ? undefined : deliveryId;
  }),
  finishContext: (deliveryId: string) => deps.contextStore.finishContext(deps.caller, deliveryId),
  registerSteerContext: Effect.fn("McpSessionRegistry.registerSteerContext")(
    (deliveryId: string, assemblyId: string) =>
      deps.contextStore
        .setContext(deps.caller, (context) =>
          context?.active === true && context.deliveryId === deliveryId
            ? {
                ...context,
                steerAssemblyIds: new Set([...context.steerAssemblyIds, assemblyId]),
              }
            : undefined,
        )
        .pipe(Effect.map((registered) => registered !== undefined)),
  ),
  finishSteerContext: (deliveryId: string, assemblyId: string) =>
    deps.contextStore.finishSteerContext(deps.caller, deliveryId, assemblyId),
});

const makeCredentialIssuer = (deps: {
  readonly environmentId: McpInvocationContext.McpThreadInvocationScope["environmentId"];
  readonly endpoint: string;
  readonly barrierEndpoint: string;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly hashToken: (token: string) => Effect.Effect<string>;
  readonly currentAliveMark: Effect.Effect<AliveMark>;
  readonly state: SynchronizedRef.SynchronizedRef<RegistryState>;
  readonly contextStore: ReturnType<typeof makeExecutionContextStore>;
}): McpSessionRegistryShape["issue"] =>
  Effect.fn("McpSessionRegistry.issue")(function* (request) {
    const issuedAlive = yield* deps.currentAliveMark;
    const providerSessionId = yield* deps.random.uuidV4();
    const rawToken = yield* deps.random
      .randomBytes(32)
      .pipe(Effect.map(tokenFromBytes), Effect.orDie);
    const tokenHash = yield* deps.hashToken(rawToken);
    const execution = request.execution;
    const barrier =
      execution === undefined
        ? undefined
        : yield* deps.random.randomBytes(32).pipe(
            Effect.map(tokenFromBytes),
            Effect.orDie,
            Effect.flatMap((token) =>
              deps.hashToken(token).pipe(Effect.map((hash) => ({ token, hash }))),
            ),
          );
    const scope = buildCredentialScope(
      deps.environmentId,
      providerSessionId,
      request,
      issuedAlive.wallMs,
    );
    yield* SynchronizedRef.update(deps.state, ({ records }) => {
      const next = new Map(records);
      const record = { scope, lastAlive: issuedAlive, expired: false };
      if (request.maintenanceOperationId === undefined) {
        next.set(tokenHash, { ...record, tokenHash, purpose: "mcp" });
      }
      if (barrier !== undefined) {
        next.set(barrier.hash, {
          ...record,
          tokenHash: barrier.hash,
          purpose: "barrier",
          maintenanceOperationId: request.maintenanceOperationId,
        });
      }
      return { records: next };
    });
    return {
      config: {
        environmentId: deps.environmentId,
        threadId: scope.thread.threadId,
        providerSessionId,
        providerInstanceId: scope.thread.providerInstanceId,
        endpoint: deps.endpoint,
        authorizationHeader: `Bearer ${rawToken}`,
        ...(execution === undefined || barrier === undefined
          ? {}
          : {
              execution: buildExecutionHandle({
                execution,
                barrierEndpoint: deps.barrierEndpoint,
                barrierToken: barrier.token,
                caller: scope.thread,
                random: deps.random,
                contextStore: deps.contextStore,
              }),
            }),
        browserToolsAvailable: scope.capabilities.has("preview"),
        capabilities: scope.capabilities,
      },
    };
  });

const makeTokenResolver = (deps: {
  readonly state: SynchronizedRef.SynchronizedRef<RegistryState>;
  readonly hashToken: (token: string) => Effect.Effect<string>;
  readonly currentAliveMark: Effect.Effect<AliveMark>;
  readonly livenessWindowMs: number;
}) =>
  Effect.fn("McpSessionRegistry.resolve")(function* (
    rawToken: string,
    purpose: CredentialRecord["purpose"],
  ) {
    if (rawToken.length === 0) return undefined;
    const tokenHash = yield* deps.hashToken(rawToken);
    const alive = yield* deps.currentAliveMark;
    return yield* SynchronizedRef.modify(deps.state, ({ records }) => {
      const record = records.get(tokenHash);
      if (!record || record.expired || record.purpose !== purpose) {
        return [undefined, { records }] as const;
      }
      if (idleMs(record.lastAlive, alive) > deps.livenessWindowMs) {
        const next = new Map(records);
        next.set(tokenHash, { ...record, expired: true });
        return [undefined, { records: next }] as const;
      }
      const next = new Map(records);
      next.set(tokenHash, { ...record, lastAlive: alive });
      return [record.scope, { records: next }] as const;
    });
  });

const makeWithOptions = Effect.fn("McpSessionRegistry.make")(function* (
  options: McpSessionRegistryOptions = {},
) {
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const httpServer = yield* HttpServer.HttpServer;
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const state = yield* SynchronizedRef.make<RegistryState>({ records: new Map() });
  const currentAliveMark = aliveMark(options.now);
  const livenessWindowMs = options.livenessWindowMs ?? DEFAULT_LIVENESS_WINDOW_MS;
  const endpoint = NetAddress.isInetAddress(httpServer.address)
    ? `http://${getHttpMcpEndpointHost(httpServer.address.address)}:${httpServer.address.port}/mcp`
    : "http://127.0.0.1/mcp";
  const barrierEndpoint = new URL(McpProviderSession.EXECUTION_BARRIER_PATH, endpoint);
  if (barrierEndpoint.hostname !== "[::1]") barrierEndpoint.hostname = "127.0.0.1";

  const hashToken = (token: string) =>
    digest
      .digest(Digest.sha256, new TextEncoder().encode(token))
      .pipe(Effect.map(bytesToHex), Effect.orDie);
  const contextStore = makeExecutionContextStore(state, sql);
  const issue = makeCredentialIssuer({
    environmentId,
    endpoint,
    barrierEndpoint: barrierEndpoint.href,
    random,
    hashToken,
    currentAliveMark,
    state,
    contextStore,
  });
  const resolve = makeTokenResolver({ state, hashToken, currentAliveMark, livenessWindowMs });
  const touch: McpSessionRegistryShape["touch"] = Effect.fn("McpSessionRegistry.touch")(
    function* (threadId) {
      const alive = yield* currentAliveMark;
      yield* SynchronizedRef.update(state, ({ records }) => {
        const next = new Map(records);
        for (const [tokenHash, record] of records) {
          if (record.scope.thread.threadId === threadId) {
            next.set(tokenHash, { ...record, lastAlive: alive, expired: false });
          }
        }
        return { records: next };
      });
    },
  );
  const revokeWhere = (predicate: (record: CredentialRecord) => boolean) =>
    SynchronizedRef.update(state, ({ records }) => ({
      records: new Map(Array.from(records).filter(([, record]) => !predicate(record))),
    }));

  return McpSessionRegistry.of({
    issue,
    resolve: Effect.fn("McpSessionRegistry.resolve")((rawToken) => resolve(rawToken, "mcp")),
    resolveBarrier: Effect.fn("McpSessionRegistry.resolveBarrier")((rawToken) =>
      resolve(rawToken, "barrier"),
    ),
    authorizeExecutionSend: Effect.fn("McpSessionRegistry.authorizeExecutionSend")(
      (caller, requestedSteerAssemblyIds, authorize) =>
        SynchronizedRef.modifyEffect(state, (current) => {
          const record = Array.from(current.records.values()).find(
            (record) => record.purpose === "barrier" && !record.expired && matching(record, caller),
          );
          const context = record?.context;
          if (
            record?.maintenanceOperationId !== undefined ||
            context?.active !== true ||
            !context.acked
          )
            return Effect.succeed([false, current]);
          const assemblyIds =
            requestedSteerAssemblyIds === undefined
              ? []
              : [
                  context.assemblyId,
                  ...requestedSteerAssemblyIds.filter((id) => context.steerAssemblyIds.has(id)),
                ];
          return authorize(assemblyIds).pipe(Effect.map((allowed) => [allowed, current] as const));
        }),
    ),
    ...makeMaintenancePermits(state),
    getExecutionContext: contextStore.getExecutionContext,
    acknowledgeExecutionContext: Effect.fn("McpSessionRegistry.acknowledgeExecutionContext")(
      (caller, deliveryId) =>
        contextStore
          .setContext(caller, (context) =>
            context?.active === true && context.deliveryId === deliveryId
              ? { ...context, acked: true }
              : undefined,
          )
          .pipe(Effect.map((acknowledged) => acknowledged !== undefined)),
    ),
    touch,
    revokeProviderSession: Effect.fn("McpSessionRegistry.revokeProviderSession")(
      function* (providerSessionId) {
        yield* revokeWhere((record) => record.scope.thread.providerSessionId === providerSessionId);
      },
    ),
    revokeThread: Effect.fn("McpSessionRegistry.revokeThread")(function* (threadId) {
      yield* revokeWhere((record) => record.scope.thread.threadId === threadId);
    }),
    revokeAll: SynchronizedRef.set(state, { records: new Map() }),
  });
});

export const layer = Layer.effect(McpSessionRegistry, makeWithOptions());

export const layerProviderMcpCredentialPort = Layer.effect(
  ProviderMcpCredentialPort.ProviderMcpCredentialPort,
  Effect.gen(function* () {
    const registry = yield* McpSessionRegistry;
    const canReuse: CredentialPort["canReuse"] = Effect.fn("ProviderMcpCredentialPort.canReuse")(
      function* (request) {
        const rawToken = request.credential.authorizationHeader.replace(/^Bearer\s+/, "");
        const resolved = yield* registry.resolve(rawToken);
        if (resolved === undefined) return false;
        const { thread, capabilities } = resolved;
        const execution = request.execution;
        return (
          thread.providerSessionId === request.credential.providerSessionId &&
          thread.threadId === request.threadId &&
          thread.providerInstanceId === request.providerInstanceId &&
          thread.execution?.runId === execution?.runId &&
          thread.execution?.bindingId === execution?.bindingId &&
          thread.execution?.bindingGeneration === execution?.bindingGeneration &&
          (thread.subagent === true) === request.subagent &&
          Array.from(request.expectedCapabilities).every(
            ([capability, allowed]) => capabilities.has(capability) === allowed,
          )
        );
      },
    );

    const issue: ProviderMcpCredentialPort.ProviderMcpCredentialPort["Service"]["issue"] =
      Effect.fn("ProviderMcpCredentialPort.issue")(function* (request) {
        const issued = yield* registry.issue(request);
        return issued.config;
      });

    return ProviderMcpCredentialPort.ProviderMcpCredentialPort.of({
      issue,
      canReuse,
      touch: registry.touch,
      revokeProviderSession: registry.revokeProviderSession,
      revokeThread: registry.revokeThread,
      ...(registry.armMaintenance === undefined ? {} : { armMaintenance: registry.armMaintenance }),
      ...(registry.revokeMaintenance === undefined
        ? {}
        : { revokeMaintenance: registry.revokeMaintenance }),
    });
  }),
);

export const __testing = {
  make: makeWithOptions,
};
