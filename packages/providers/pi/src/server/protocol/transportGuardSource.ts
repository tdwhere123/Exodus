import {
  EXECUTION_BARRIER_PATH,
  EXECUTION_BOOTSTRAP_PATH,
  EXECUTION_CONTEXT_PATH,
  EXECUTION_CONTEXT_ACK_PATH,
} from "@exodus/provider-core/server/mcpSession";
import { EXODUS_MCP_BEARER_ENV, PI_EXODUS_MCP_EXTENSION_SOURCE } from "./mcpExtensionSource.ts";
import { PI_CONTEXT_PAYLOAD_SOURCE } from "../execution/contextPayloadSource.ts";
import { PI_TRANSPORT_MODEL_ROUTE_SOURCE } from "./transportModelRouteSource.ts";

export const PI_EXECUTION_GUARD_ENV = "EXODUS_PI_EXECUTION_GUARD";

export const PI_TRANSPORT_GUARD_SOURCE = String.raw`
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { hostname } from "node:os";
import { fileURLToPath, pathToFileURL, urlToHttpOptions } from "node:url";
import { once } from "node:events";
import { Readable, pipeline } from "node:stream";

const localRequest = http.request;

function takeProcessEnv(name) {
  let value;
  for (const key of Object.keys(process.env)) {
    if (key.toUpperCase() !== name) continue;
    if (value === undefined) value = process.env[key];
    delete process.env[key];
  }
  return value;
}
const context = JSON.parse(takeProcessEnv("${PI_EXECUTION_GUARD_ENV}") ?? "null");
if (!context?.runId || !context.bindingId || !Number.isSafeInteger(context.bindingGeneration) ||
    context.bindingGeneration < 1 || !context.token || !context.mcpToken || !context.model ||
    !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(context.effort)) {
  throw new Error("Pi execution guard is missing Run authorization.");
}
const entry = pathToFileURL(realpathSync(context.entry));
const hashes = new Map(Object.entries(context.hashes).map(([path, hash]) => [new URL(path, entry).href, hash]));
function verifiedSource(url, expected) {
  const buffer = readFileSync(fileURLToPath(url));
  if (createHash("sha256").update(buffer).digest("hex") !== expected) {
    throw new Error("Pi execution guard input does not match the pinned artifact.");
  }
  return buffer.toString("utf8");
}
verifiedSource(entry, context.entryHash);
for (const [url, hash] of hashes) verifiedSource(url, hash);
if (readFileSync(context.bridge, "utf8") !== ${JSON.stringify(PI_EXODUS_MCP_EXTENSION_SOURCE)}) {
  throw new Error("Pi execution guard requires the intact Run MCP bridge.");
}

const endpoint = new URL(context.endpoint);
const mcp = new URL(context.mcp);
if (endpoint.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(endpoint.hostname) ||
    !endpoint.port || endpoint.pathname !== ${JSON.stringify(EXECUTION_BARRIER_PATH)} || endpoint.search ||
    endpoint.username || endpoint.password || endpoint.hash) {
  throw new Error("Pi execution guard requires the local permit endpoint.");
}
if (mcp.origin !== endpoint.origin || mcp.pathname !== "/mcp" ||
    mcp.search || mcp.username || mcp.password || mcp.hash) {
  throw new Error("Pi execution guard requires the Run's local MCP endpoint.");
}

let transportFetch = globalThis.fetch.bind(globalThis);
let TransportWebSocket = globalThis.WebSocket;
let TransportRequest = globalThis.Request;
const LoopbackResponse = globalThis.Response;
let installingTransport = false;
let installedTransport = false;
const signalTimeout = AbortSignal.timeout.bind(AbortSignal);
const combineSignals = AbortSignal.any.bind(AbortSignal);
const permitHeaders = Object.freeze({ authorization: "Bearer " + context.token });
const mcpAuthorization = "Bearer " + context.mcpToken;
const mcpAgent = new http.Agent({ keepAlive: false });
const mcpOptions = urlToHttpOptions(mcp);
const loopbackOptions = new Map([mcp.href,
  new URL(${JSON.stringify(EXECUTION_CONTEXT_PATH)}, mcp).href,
  new URL(${JSON.stringify(EXECUTION_CONTEXT_ACK_PATH)}, mcp).href,
].map((url) => [url, urlToHttpOptions(new URL(url))]));
let bridgeReady = false;
let promptCache;
let privatePrompt;
const idleCompaction = new AsyncLocalStorage();
const maintenanceAtStartup = takeProcessEnv("EXODUS_PI_MAINTENANCE_OPERATION_ID");

async function permit(url, signal, body) {
  const timeout = signalTimeout(5_000);
  const headers = body === undefined ? permitHeaders : {
    ...permitHeaders, "content-type": "application/json", "content-length": Buffer.byteLength(body),
  };
  const status = await new Promise((resolve, reject) => {
    const request = localRequest(url, {
      method: "POST", headers, agent: false,
      signal: signal ? combineSignals([timeout, signal]) : timeout,
    }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.once("error", reject);
    request.end(body);
  });
  if (status === 403) throw new Error("Exodus denied this Pi execution send.");
  if (status !== 204) throw new Error("Exodus execution permit service failed (HTTP " + status + ").");
}

async function guardedFetch(input, init) {
  const request = new TransportRequest(input, { ...init, redirect: "error" });
  // The bridge still authenticates its own Run on every request. Do not send its
  // credential to a redirect or use it to exempt other localhost endpoints.
  if (request.headers.get("authorization") === mcpAuthorization) {
    const options = loopbackOptions.get(request.url);
    if (options === undefined || request.method !== "POST" ||
        init?.dispatcher !== undefined || init?.agent !== undefined ||
        (request.headers.has("host") && request.headers.get("host") !== mcp.host)) {
      throw new Error("Pi MCP requests require the local bridge route.");
    }
    return fetchMcpLoopback(request, options);
  }
  const assemblies = assembliesForRequest(request.method, request.url);
  await guard.permit(request.signal, assemblies);
  const observation = assemblies === undefined ? undefined : modelAssemblies.getStore()?.observation;
  const sequence = observation ? ++observation.sequence : 0;
  if (observation) observation.estimatedTokens = undefined;
  const response = await transportFetch(request, init?.dispatcher === undefined ? undefined : { dispatcher: init.dispatcher });
  if (observation) captureHttpInput(observation, sequence, init?.body, response);
  return response;
}

async function withManualCompactionContext(instructions, signal) {
  if (idleCompaction.getStore() !== undefined) return instructions;
  const request = (path, deliveryId) => guardedFetch(new URL(path, mcp), {
    method: "POST",
    headers: { authorization: mcpAuthorization, "content-type": "application/json" },
    ...(deliveryId === undefined ? {} : { body: JSON.stringify({ deliveryId }) }),
    signal: signal ? combineSignals([signalTimeout(5_000), signal]) : signalTimeout(5_000),
  });
  const response = await request(${JSON.stringify(EXECUTION_CONTEXT_PATH)});
  if (response.status !== 200) throw new Error("Exodus Run context delivery failed during compaction.");
  const body = await response.json();
  if (typeof body?.stablePrefix !== "string" || typeof body.deliveryId !== "string") {
    throw new Error("Exodus Run context is invalid.");
  }
  const assembled = [body.stablePrefix, instructions].filter(Boolean).join("\n\n");
  const ack = await request(${JSON.stringify(EXECUTION_CONTEXT_ACK_PATH)}, body.deliveryId);
  if (ack.status !== 204) throw new Error("Exodus Run context acknowledgement failed during compaction.");
  return assembled;
}

function fetchMcpLoopback(request, options) {
  request.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const outgoing = localRequest({
      ...options,
      method: "POST",
      headers: Object.fromEntries(request.headers),
      agent: mcpAgent,
      signal: request.signal,
    }, (incoming) => {
      const status = incoming.statusCode;
      if ([301, 302, 303, 307, 308].includes(status)) {
        incoming.destroy();
        reject(new TypeError("Pi MCP requests cannot follow redirects."));
        return;
      }
      const headers = [];
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
        headers.push(incoming.rawHeaders.slice(i, i + 2));
      }
      const bodyless = status === 204 || status === 205 || status === 304;
      if (bodyless) incoming.resume();
      try {
        resolve(new LoopbackResponse(bodyless ? null : Readable.toWeb(incoming), {
          status, statusText: incoming.statusMessage, headers,
        }));
      } catch (error) {
        incoming.destroy();
        reject(error);
      }
    });
    outgoing.once("error", (error) => reject(request.signal.reason ?? error));
    if (request.body === null) outgoing.end();
    else pipeline(Readable.fromWeb(request.body), outgoing, (error) => {
      if (error) reject(request.signal.reason ?? error);
    });
  });
}

// Node invokes the writable implementation for both individual and corked
// writes. Wait for the connection first, then hold the first request bytes
// in the stream until the live permit settles.
function gateSocketWrites(socket, secure, signal, assemblies) {
  const write = socket._write;
  const writev = socket._writev;
  function gate(send) {
    return function (...args) {
      const done = args.at(-1);
      void (async () => {
        if (secure ? socket.secureConnecting : socket.connecting) {
          const closed = new AbortController();
          const onClose = () => closed.abort(new Error("The Pi request socket closed."));
          socket.once("close", onClose);
          try {
            await once(socket, secure ? "secureConnect" : "connect", {
              signal: signal ? combineSignals([signal, closed.signal]) : closed.signal,
            });
          } finally {
            socket.removeListener("close", onClose);
          }
        }
        await guard.permit(signal, assemblies);
        signal?.throwIfAborted();
        if (socket.destroyed) throw new Error("The Pi request socket closed.");
        socket._write = write;
        socket._writev = writev;
        send.apply(socket, args);
      })().catch((error) => {
        done(error);
        socket.destroy(error);
      });
    };
  }
  socket._write = gate(write);
  if (writev !== undefined) socket._writev = gate(writev);
}

function guardNodeTransport(transport) {
  const request = transport.request;
  transport.request = function guardedRequest(input, options, callback) {
    const config = typeof input === "string" || input instanceof URL
      ? { ...urlToHttpOptions(new URL(input)), ...(typeof options === "function" ? {} : options) }
      : { ...input };
    const onResponse = typeof options === "function" ? options : callback;
    const headers = new Headers(Array.isArray(config.headers)
      ? Array.from({ length: config.headers.length / 2 }, (_, index) =>
          config.headers.slice(index * 2, index * 2 + 2))
      : config.headers);
    if (headers.get("authorization") === mcpAuthorization) {
      if (transport !== http || (config.method ?? "GET").toUpperCase() !== "POST" ||
          config.path !== mcpOptions.path || String(config.port) !== mcp.port ||
          (config.protocol != null && config.protocol !== mcp.protocol) ||
          (config.hostname ?? config.host) !== mcpOptions.hostname ||
          (config.host != null && config.host !== mcpOptions.hostname) ||
          (headers.has("host") && headers.get("host") !== mcp.host) ||
          ["agent", "createConnection", "lookup", "socketPath", "localAddress"]
            .some((key) => config[key] !== undefined)) {
        throw new Error("Pi MCP requests require the local bridge route.");
      }
      return request({ ...config, hostname: mcpOptions.hostname, agent: mcpAgent }, onResponse);
    }
    if (config.socketPath != null) throw new Error("Pi execution does not permit HTTP socket paths.");
    const agent = new transport.Agent({ keepAlive: false });
    const call = request({ ...config, agent }, onResponse);
    const assemblies = assembliesForNodeRequest(call, config.port || config.defaultPort || agent.defaultPort);
    call.prependOnceListener("socket", (socket) => {
      gateSocketWrites(socket, transport === https, config.signal, assemblies);
    });
    return call;
  };
  transport.get = function guardedGet(...args) {
    const request = transport.request(...args);
    request.end();
    return request;
  };
}

const skillPaths = new Set(Array.isArray(context.skillPaths) ? context.skillPaths : []);
const promptContext = new AsyncLocalStorage();
const compactionAssembly = new AsyncLocalStorage();
const modelAssemblies = new AsyncLocalStorage();
${PI_TRANSPORT_MODEL_ROUTE_SOURCE}
${PI_CONTEXT_PAYLOAD_SOURCE}
// Native message copies share a record so a permit can retire the ID from every copy.
const messageAssemblies = new WeakMap();
const assembliesIn = (messages, observation) => messages.flatMap((message) => {
  if (observation) noteInputSource(message, observation);
  return messageAssemblies.get(message) ?? [];
});

function inheritMessageAssemblies(message, sources) {
  const assemblies = assembliesIn(sources);
  if (assemblies.length > 0) messageAssemblies.set(message, assemblies);
  return message;
}

function framePrompt(text) {
  const current = promptContext.getStore()?.framing;
  if (current === undefined) return text;
  return text === current.original ? current.frame : current.frame + "Pi command expansion:\n" + text;
}

function frameCustomMessage(content) {
  if (promptContext.getStore()?.framing === undefined) return content;
  return typeof content === "string"
    ? framePrompt(content)
    : [{ type: "text", text: framePrompt("") }, ...content];
}

const guard = Object.freeze({
  documentWorker: context.documentWorker ? Object.freeze(context.documentWorker) : undefined,
  executionLocation: Object.freeze({ host: hostname(), cwd: process.cwd() }),
  installTransport(undici) {
    if (installedTransport) return;
    installingTransport = true;
    try {
      undici.install();
      TransportRequest = globalThis.Request;
      installedTransport = true;
    } finally {
      installingTransport = false;
    }
  },
  async resource(body, signal) {
    if (!bridgeReady || maintenanceAtStartup !== undefined) throw new Error("Managed tools are unavailable.");
    const data = JSON.stringify({ ...body, phase: "resource" });
    const documentRead = body.action === "filesystem" && body.tool === "read" && !!body.document;
    const timeout = signalTimeout(documentRead ? 20_000 : body.action === "launch" || body.action === "finish" ? 30_000 : 5_000);
    return new Promise((resolve, reject) => {
      const req = localRequest(endpoint, {
        method: "POST", agent: false, headers: {
          ...permitHeaders, "content-type": "application/json", "content-length": Buffer.byteLength(data),
        },
        signal: signal ? combineSignals([timeout, signal]) : timeout,
      }, async (res) => {
        try {
          let text = "";
          for await (const chunk of res) {
            text += chunk;
            if (text.length > (documentRead ? 80 * 1024 : 8192)) throw new Error("Invalid resource response");
          }
          if (res.statusCode === 403) throw new Error(
            body.action === "filesystem" || body.action === "project"
              ? "Exodus denied access to the requested path."
              : "Exodus refused the shell operation."
          );
          if (res.statusCode >= 500 && !text) throw new Error("Resource admission service failed (HTTP " + res.statusCode + ").");
          const result = JSON.parse(text);
          if (![200, 202].includes(res.statusCode)) throw new Error("Resource admission failed: " + result.reason);
          resolve(result);
        } catch (error) { reject(error); }
      });
      req.once("error", reject);
      req.end(data);
    });
  },
  async permit(signal, assemblies) {
    if (!bridgeReady) throw new Error("The authorized Pi MCP bridge is unavailable.");
    const maintenance = idleCompaction.getStore();
    if (maintenance !== undefined) {
      if (Date.now() >= maintenance.startDeadlineMs) throw new Error("The Pi maintenance start window closed.");
      return permit(endpoint, signal, JSON.stringify({
        phase: "maintenance", operationId: maintenance.operationId,
      }));
    }
    if (privatePrompt && assemblies !== undefined) {
      // A provider SDK may internally replay a POST without preparing a new model request.
      if (privatePrompt.sent) throw new Error("The editor disclosure was already submitted.");
      privatePrompt.sent = true;
    }
    const pending = assemblies?.filter(({ id }) => id !== undefined);
    const body = pending === undefined
      ? { phase: "authorize" }
      : { phase: "send", assemblyIds: pending.map(({ id }) => id),
          ...(privatePrompt ? { editorMaterialId: privatePrompt.materialId } : {}) };
    await permit(endpoint, signal, JSON.stringify(body));
    for (const assembly of pending ?? []) assembly.id = undefined;
  },
  async openWebSocket(url, options, signal) {
    await guard.permit(signal);
    signal?.throwIfAborted();
    const socket = new TransportWebSocket(url, options);
    const send = socket.send.bind(socket);
    Object.defineProperty(socket, "send", {
      async value(data, sendSignal) {
        await guard.permit(sendSignal, modelAssemblies.getStore()?.assemblies);
        sendSignal?.throwIfAborted();
        send(data);
      },
    });
    return socket;
  },
  enableBridge(token) {
    if (token !== context.mcpToken) throw new Error("Unexpected Pi execution bridge credential.");
    bridgeReady = true;
  },
  bridgeToken: () => context.mcpToken,
  isMaintenanceSession: () => maintenanceAtStartup !== undefined,
  // This guard and its credentials are scoped to one protected Run. Never let
  // Pi retain a one-shot disclosure as an idle refresh request.
  beginEditorDisclosure(materialId) {
    if (privatePrompt) throw new Error("The editor disclosure requires a new Run.");
    privatePrompt = { materialId, ready: false, sent: false };
    promptCache = undefined;
  },
  editorMaterialAttached() {
    privatePrompt.ready = true;
  },
  notePromptCache(sessionId, model, ttlMs) {
    if (privatePrompt) return false;
    promptCache = { sessionId, provider: model.provider, modelId: model.id, ttlMs, startedAtMs: Date.now(), winner: undefined };
    return true;
  },
  promptCacheFor(session) {
    const { sessionId, model } = session;
    if (promptCache?.sessionId !== sessionId ||
        promptCache.provider !== model?.provider || promptCache.modelId !== model?.id) return undefined;
    const { ttlMs, startedAtMs } = promptCache;
    return { ttlMs, startedAtMs };
  },
  compactionReserveFor(session) {
    try {
      return session.settingsManager.getCompactionReserveTokens(session.model);
    } catch {
      return undefined;
    }
  },
  async claimIdleCacheWarm(sessionId) {
    const cache = promptCache;
    if (cache?.sessionId !== sessionId || cache.winner === "maintenance") return false;
    try {
      await permit(endpoint, undefined, '{"phase":"authorize"}');
    } catch {
      return false;
    }
    if (cache !== promptCache || cache.winner === "maintenance") return false;
    cache.winner = "warming";
    return true;
  },
  isIdleCompaction: () => idleCompaction.getStore() !== undefined,
  withRpcCompaction(command, session, compact) {
    const claim = command.exodusMaintenance;
    if (claim === undefined) {
      return guard.withCompactionAssembly(command.assemblyId, compact);
    }
    const manager = session.sessionManager;
    const cache = promptCache?.sessionId === manager.getSessionId() ? promptCache : undefined;
    if (typeof claim.operationId !== "string" || !claim.operationId ||
        !Number.isSafeInteger(claim.startDeadlineMs) || Date.now() >= claim.startDeadlineMs ||
        (maintenanceAtStartup !== undefined && claim.operationId !== maintenanceAtStartup) ||
        manager.getLeafId() !== claim.previousLeafId ||
        session.isStreaming || session.isCompacting || session.pendingMessageCount !== 0 ||
        cache?.winner !== undefined ||
        manager.getEntries().some((entry) => entry.type === "custom" &&
          entry.customType === "exodus_idle_compaction" && entry.data === context.runId)) {
      return { exodusSkipped: true };
    }
    if (cache !== undefined) cache.winner = "maintenance";
    manager.appendCustomEntry("exodus_idle_compaction", context.runId);
    return idleCompaction.run({
      operationId: claim.operationId,
      startDeadlineMs: claim.startDeadlineMs,
      modelRequestStarted: false,
    }, compact);
  },
  withPromptContext(framing, assemblyId, send) {
    const assembly = assemblyId === undefined ? undefined : { id: assemblyId };
    return promptContext.run({ framing, assembly }, send);
  },
  deferPrompt(send) {
    const current = promptContext.getStore();
    return () => promptContext.run(current, send);
  },
  tagPromptMessage(message) {
    const assembly = promptContext.getStore()?.assembly;
    if (assembly !== undefined) messageAssemblies.set(message, [assembly]);
    return message;
  },
  inheritMessageAssemblies,
  cloneContextMessages(messages) {
    const cloned = structuredClone(messages);
    nativeSummaries.clear();
    for (const [index, message] of messages.entries()) {
      rememberSummary(message);
      const assemblies = messageAssemblies.get(message);
      if (assemblies !== undefined) messageAssemblies.set(cloned[index], assemblies);
    }
    return cloned;
  },
  inheritSummaryAssemblies(summary, sources) {
    inheritMessageAssemblies(summary.messages.at(-1), sources);
    return summary;
  },
  withCompactionAssembly: (assemblyId, compact) =>
    compactionAssembly.run(assemblyId === undefined ? undefined : { id: assemblyId }, compact),
  withModelAssemblies(prepared, transcript, send) {
    const observation = beginObservation(prepared);
    const assemblies = new Set(assembliesIn(transcript.messages, observation));
    const manualAssembly = compactionAssembly.getStore();
    if (manualAssembly !== undefined) assemblies.add(manualAssembly);
    const stream = modelAssemblies.run({ route: modelRoute(prepared), assemblies: [...assemblies], observation }, send);
    return associateResult(observation, stream);
  },
  observedRequestFor,
  framePrompt,
  frameCustomMessage,
  withManualCompactionContext,
  modelOptions(model, options) {
    if (!bridgeReady || !Object.hasOwn(modelApiPaths, model.api) || model.provider + "/" + model.id !== context.model) {
      throw new Error("Pi execution does not permit this model or transport.");
    }
    // Pi can continue directly after a transient error or overflow, without
    // before_agent_start. That continuation has no authorized material.
    if (privatePrompt && !privatePrompt.ready) {
      throw new Error("The editor disclosure requires a fresh request.");
    }
    if (privatePrompt) privatePrompt.ready = false;
    const maintenance = idleCompaction.getStore();
    if (maintenance !== undefined) {
      if (maintenance.modelRequestStarted) throw new Error("Pi idle compaction already requested a summary.");
      maintenance.modelRequestStarted = true;
    }
    return {
      ...options,
      ...(maintenance === undefined && !privatePrompt ? {} : { maxRetries: 0 }),
      reasoning: context.effort === "off" ? undefined : context.effort,
      fetch: guardedFetch,
    };
  },
  skillPath(path) {
    if (typeof path !== "string" || !skillPaths.has(path)) return false;
    try {
      const real = realpathSync(path);
      const normalized = process.platform === "win32" && /^\\\\\?\\[a-zA-Z]:\\/.test(real)
        ? real.slice(4)
        : real;
      return normalized === path && lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
    } catch {
      return false;
    }
  },
});
Object.defineProperty(globalThis, "fetch", {
  configurable: false,
  get: () => guardedFetch,
  set: (fetch) => {
    if (!installingTransport) throw new Error("Replacing the Pi model transport is blocked.");
    transportFetch = fetch;
  },
});
class BlockedWebSocket {
  constructor() {
    throw new Error("Pi execution requires the guarded WebSocket transport.");
  }
}
Object.defineProperty(globalThis, "WebSocket", {
  configurable: false,
  get: () => BlockedWebSocket,
  set: (WebSocket) => {
    if (!installingTransport) throw new Error("Replacing the Pi WebSocket transport is blocked.");
    TransportWebSocket = WebSocket;
  },
});
guardNodeTransport(http);
guardNodeTransport(https);
syncBuiltinESMExports();
Object.defineProperty(globalThis, "__exodusTransportGuard", { value: guard });
takeProcessEnv("${EXODUS_MCP_BEARER_ENV}");

function replaceOnce(source, before, after) {
  const index = source.indexOf(before);
  if (index < 0 || index !== source.lastIndexOf(before)) {
    throw new Error("Pi execution guard patch site does not match the pinned artifact.");
  }
  return source.slice(0, index) + after + source.slice(index + before.length);
}

const modelRuntime = (source) => {
  let patched = replaceOnce(source,
    "async prepareRequest(model,options){let provider=",
    "async prepareRequest(model,options){options=globalThis.__exodusTransportGuard.modelOptions(model,options);let provider=");
  patched = replaceOnce(patched,
    "registerNativeProvider(provider){if(!provider.id.trim())",
    'registerNativeProvider(provider){if(globalThis.__exodusTransportGuard)throw new Error("Native extension providers are disabled for protected Pi executions.");if(!provider.id.trim())');
  for (const method of ["stream", "streamSimple"]) {
    const call = "prepared.provider." + method + "(prepared.model,transcript,prepared.options)";
    patched = replaceOnce(patched, "return " + call,
      "return globalThis.__exodusTransportGuard.withModelAssemblies(prepared,transcript,()=>" + call + ")");
  }
  return patched;
};
const codingAgent = (source) => {
  let patched = replaceOnce(source, "undici.install?.()", "globalThis.__exodusTransportGuard.installTransport(undici)");
  patched = replaceOnce(patched,
    "updateSkillsFromPaths(skillPaths,metadataByPath){let skillsResult;",
    "updateSkillsFromPaths(skillPaths,metadataByPath){skillPaths=skillPaths.filter(globalThis.__exodusTransportGuard.skillPath);let skillsResult;");
  // The raw RPC command runs before model-tool authorization, even with another user_bash hook.
  patched = replaceOnce(patched,
    'case"bash":{let eventResult=await session.extensionRunner.emitUserBash(',
    'case"bash":{if(globalThis.__exodusTransportGuard)throw new Error("Unmanaged RPC bash is disabled for protected executions.");let eventResult=await session.extensionRunner.emitUserBash(');
  patched = patchPromptFraming(patched);
  patched = patchAssemblyTracking(patched);
  // Observe the exact request options that Pi passes to its own cache warmer.
  patched = replaceOnce(patched,
    "options2?.sessionId===sessionManager.getSessionId()&&cacheWarmer.start({model:model2,context,options:requestOptions},cacheContextIsCurrent(model2))",
    "options2?.sessionId===sessionManager.getSessionId()&&globalThis.__exodusTransportGuard.notePromptCache(sessionManager.getSessionId(),model2,getPromptCacheTtlMs(model2,requestOptions))&&cacheWarmer.start({model:model2,context,options:requestOptions},cacheContextIsCurrent(model2))");
  patched = replaceOnce(patched,
    'case"get_state":{let state2={model:session.model,',
    'case"get_state":{let state2={model:session.model,exodusExecutionLocation:globalThis.__exodusTransportGuard.executionLocation,exodusSessionLeafId:session.sessionManager.getLeafId(),exodusPromptCache:globalThis.__exodusTransportGuard.promptCacheFor(session),exodusLastRequest:globalThis.__exodusTransportGuard.observedRequestFor(session),exodusCompactionReserveTokens:globalThis.__exodusTransportGuard.compactionReserveFor(session),');
  // A standalone native /compact starts without before_agent_start. Assemble its
  // instructions before acknowledging this Run; automatic compaction uses the agent turn's ack.
  return replaceOnce(patched,
    "async _runDefaultCompaction(preparation,model,customInstructions,signal,reason){let request=",
    'async _runDefaultCompaction(preparation,model,customInstructions,signal,reason){if(reason==="manual")customInstructions=await globalThis.__exodusTransportGuard.withManualCompactionContext(customInstructions,signal);let request=');
};
function patchPromptFraming(source) {
  let patched = replaceOnce(source,
    'activeCommands++,session.prompt(command.message,{images:command.images,streamingBehavior:command.streamingBehavior,source:"rpc",preflightResult:disposition=>{preflightSucceeded=!0,output(success(id,"prompt",{disposition}))}}).catch',
    'activeCommands++,globalThis.__exodusTransportGuard.withPromptContext(command.exodusContext,command.assemblyId,()=>session.prompt(command.message,{images:command.images,streamingBehavior:command.streamingBehavior,source:"rpc",preflightResult:disposition=>{preflightSucceeded=!0,output(success(id,"prompt",{disposition}))}})).catch');
  patched = replaceOnce(patched,
    "expandPromptTemplate(expandedText,[...this.promptTemplates])),{text:expandedText,images:currentImages}",
    "expandPromptTemplate(expandedText,[...this.promptTemplates])),{text:globalThis.__exodusTransportGuard.framePrompt(expandedText),images:currentImages}");
  return replaceOnce(patched,
    'this._deferredSettledActions.push(async()=>await this.prompt(text,options))',
    'this._deferredSettledActions.push(globalThis.__exodusTransportGuard.deferPrompt(()=>this.prompt(text,options)))');
}
function patchAssemblyTracking(source) {
  let patched = replaceOnce(source,
    'async emitContext(messages){let ctx=this.createContext(),currentMessages=structuredClone(messages)',
    'async emitContext(messages){let ctx=this.createContext(),currentMessages=globalThis.__exodusTransportGuard.cloneContextMessages(messages)');
  patched = replaceOnce(patched,
    'messages.push({role:"user",content:[{type:"text",text},...normalized.images],timestamp:Date.now()})',
    'messages.push(globalThis.__exodusTransportGuard.tagPromptMessage({role:"user",content:[{type:"text",text},...normalized.images],timestamp:Date.now()}))');
  patched = replaceOnce(patched,
    'let message={role:"user",content,timestamp:Date.now()};images?.length&&this._queuedMessagesWithImages.add(message),this.agent.steer(message)',
    'let message=globalThis.__exodusTransportGuard.tagPromptMessage({role:"user",content,timestamp:Date.now()});images?.length&&this._queuedMessagesWithImages.add(message),this.agent.steer(message)');
  patched = replaceOnce(patched,
    'let appMessage={role:"custom",customType:message.customType,content:message.content??[],display:message.display,details:message.details,timestamp:Date.now()}',
    'let appMessage=globalThis.__exodusTransportGuard.tagPromptMessage({role:"custom",customType:message.customType,content:globalThis.__exodusTransportGuard.frameCustomMessage(message.content??[]),display:message.display,details:message.details,timestamp:Date.now()})');
  patched = replaceOnce(patched,
    'case"custom":return{role:"user",content:typeof m.content=="string"?[{type:"text",text:m.content}]:m.content,timestamp:m.timestamp}',
    'case"custom":return globalThis.__exodusTransportGuard.inheritMessageAssemblies({role:"user",content:typeof m.content=="string"?[{type:"text",text:m.content}]:m.content,timestamp:m.timestamp},[m])');
  patched = replaceOnce(patched,
    'return{...msg,content:filteredContent}}}return msg}):converted}',
    'return globalThis.__exodusTransportGuard.inheritMessageAssemblies({...msg,content:filteredContent},[msg])}}return msg}):converted}');
  patched = replaceOnce(patched,
    'buildSummarizationContext(promptText),completionOptions,streamFn,retry,callbacks)',
    'globalThis.__exodusTransportGuard.inheritSummaryAssemblies(buildSummarizationContext(promptText),llmMessages),completionOptions,streamFn,retry,callbacks)');
  return replaceOnce(patched,
    'await session.compact(command.customInstructions)',
    'await globalThis.__exodusTransportGuard.withRpcCompaction(command,session,()=>session.compact(command.customInstructions))');
}
const codex = (source) => replaceOnce(
  replaceOnce(source,
    'return delete wsHeaders["OpenAI-Beta"],new Promise((resolve,reject)=>{let settled=!1,timeout,socket;try{socket=new WebSocketCtor(url,{headers:wsHeaders})}catch(error){reject(error instanceof Error?error:new Error(String(error)));return}',
    'delete wsHeaders["OpenAI-Beta"];const socket=await globalThis.__exodusTransportGuard.openWebSocket(url,{headers:wsHeaders},signal);return new Promise((resolve,reject)=>{let settled=!1,timeout;'),
  'socket.send(JSON.stringify({type:"response.create",...requestBody}))',
  'await socket.send(JSON.stringify({type:"response.create",...requestBody}),options?.signal)',
);

registerHooks({
  load(url, options, nextLoad) {
    const expected = hashes.get(url);
    if (expected === undefined) return nextLoad(url, options);
    let source = verifiedSource(url, expected);
    if (url.endsWith("/chunk-CFLQIQSB.js")) source = modelRuntime(source);
    if (url.endsWith("/chunk-I52WLI6L.js")) source = codingAgent(source);
    if (url.endsWith("/openai-codex-responses-Q5PFL2F6.js")) source = codex(source);
    return { format: "module", source, shortCircuit: true };
  },
});

// Refuse to initialize Pi or its extensions until the Run credential works.
await permit(new URL(${JSON.stringify(EXECUTION_BOOTSTRAP_PATH)}, endpoint), undefined,
  maintenanceAtStartup === undefined ? undefined :
    JSON.stringify({ phase: "maintenance", operationId: maintenanceAtStartup }));
`;
