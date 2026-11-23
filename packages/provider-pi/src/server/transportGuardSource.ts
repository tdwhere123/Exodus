import { PI_T3_MCP_EXTENSION_SOURCE } from "./mcpExtensionSource.ts";

export const PI_EXECUTION_GUARD_ENV = "T3_PI_EXECUTION_GUARD";

export const PI_TRANSPORT_GUARD_SOURCE = String.raw`
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { fileURLToPath, pathToFileURL, urlToHttpOptions } from "node:url";

const localRequest = http.request;

const context = JSON.parse(process.env.T3_PI_EXECUTION_GUARD ?? "null");
delete process.env.T3_PI_EXECUTION_GUARD;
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
if (readFileSync(context.bridge, "utf8") !== ${JSON.stringify(PI_T3_MCP_EXTENSION_SOURCE)}) {
  throw new Error("Pi execution guard requires the intact Run MCP bridge.");
}

const endpoint = new URL(context.endpoint);
const mcp = new URL(context.mcp);
if (endpoint.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(endpoint.hostname) ||
    !endpoint.port || endpoint.pathname !== "/mcp/execution-permit" || endpoint.search ||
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
let installingTransport = false;
let installedTransport = false;
const signalTimeout = AbortSignal.timeout.bind(AbortSignal);
const combineSignals = AbortSignal.any.bind(AbortSignal);
const permitHeaders = Object.freeze({ authorization: "Bearer " + context.token });
let bridgeReady = false;

async function permit(signal) {
  const timeout = signalTimeout(5_000);
  const status = await new Promise((resolve, reject) => {
    const request = localRequest(endpoint, {
      method: "POST", headers: permitHeaders, agent: false,
      signal: signal ? combineSignals([timeout, signal]) : timeout,
    }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.once("error", reject);
    request.end();
  });
  if (status !== 204) throw new Error("Exodus denied this Pi execution send.");
}

async function guardedFetch(input, init) {
  const request = new TransportRequest(input, { ...init, redirect: "error" });
  // The bridge still authenticates its own Run on every request. Do not send its
  // credential to a redirect or use it to exempt other localhost endpoints.
  if (request.url !== mcp.href || request.method !== "POST" ||
      request.headers.get("authorization") !== "Bearer " + context.mcpToken) {
    if (!bridgeReady) throw new Error("The authorized Pi MCP bridge is unavailable.");
    await permit(request.signal);
  }
  return transportFetch(request, init?.dispatcher === undefined ? undefined : { dispatcher: init.dispatcher });
}

function guardNodeTransport(transport) {
  const request = transport.request;
  transport.request = function guardedRequest(input, options, callback) {
    const config = typeof input === "string" || input instanceof URL
      ? { ...urlToHttpOptions(new URL(input)), ...(typeof options === "function" ? {} : options) }
      : { ...input };
    if (config.socketPath != null) throw new Error("Pi execution does not permit HTTP socket paths.");
    const agent = new transport.Agent({ keepAlive: false });
    const connect = agent.createConnection.bind(agent);
    // ClientRequest buffers writes until its agent assigns a permitted socket.
    agent.createConnection = (socketOptions, connected) => {
      void guard.permit(config.signal).then(() => {
        try {
          config.signal?.throwIfAborted();
          const socket = connect(socketOptions, connected);
          if (socket !== undefined) connected(null, socket);
        } catch (error) {
          connected(error);
        }
      }, connected);
    };
    return request({ ...config, agent }, typeof options === "function" ? options : callback);
  };
  transport.get = function guardedGet(...args) {
    const request = transport.request(...args);
    request.end();
    return request;
  };
}

const guardedApis = new Set([
  "anthropic-messages", "azure-openai-responses", "google-generative-ai",
  "mistral-conversations", "openai-codex-responses", "openai-completions", "openai-responses", "pi-messages",
]);
const skillPaths = new Set(context.skillPaths);
const guard = Object.freeze({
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
  async permit(signal) {
    if (!bridgeReady) throw new Error("The authorized Pi MCP bridge is unavailable.");
    await permit(signal);
  },
  async openWebSocket(url, options, signal) {
    await guard.permit(signal);
    signal?.throwIfAborted();
    const socket = new TransportWebSocket(url, options);
    const send = socket.send.bind(socket);
    Object.defineProperty(socket, "send", {
      async value(data, sendSignal) {
        await guard.permit(sendSignal);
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
  modelOptions(model, options) {
    if (!bridgeReady || !guardedApis.has(model.api) || model.provider + "/" + model.id !== context.model) {
      throw new Error("Pi execution does not permit this model or transport.");
    }
    return { ...options, reasoning: context.effort === "off" ? undefined : context.effort, fetch: guardedFetch };
  },
  skillPath(path) {
    return skillPaths.has(path) && realpathSync(path, { throwIfNoEntry: false }) === path;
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
delete process.env.T3_MCP_BEARER_TOKEN;

function replaceOnce(source, before, after) {
  const index = source.indexOf(before);
  if (index < 0 || index !== source.lastIndexOf(before)) {
    throw new Error("Pi execution guard patch site does not match the pinned artifact.");
  }
  return source.slice(0, index) + after + source.slice(index + before.length);
}

const modelRuntime = (source) => replaceOnce(
  replaceOnce(source,
    "async prepareRequest(model,options){let provider=",
    "async prepareRequest(model,options){options=globalThis.__exodusTransportGuard.modelOptions(model,options);let provider="),
  "registerNativeProvider(provider){if(!provider.id.trim())",
  'registerNativeProvider(provider){if(globalThis.__exodusTransportGuard)throw new Error("Native extension providers are disabled for protected Pi executions.");if(!provider.id.trim())',
);
const codingAgent = (source) => replaceOnce(
  replaceOnce(source,
    "undici.install?.()",
    "globalThis.__exodusTransportGuard.installTransport(undici)"),
  "updateSkillsFromPaths(skillPaths,metadataByPath){let skillsResult;",
  "updateSkillsFromPaths(skillPaths,metadataByPath){skillPaths=skillPaths.filter(globalThis.__exodusTransportGuard.skillPath);let skillsResult;",
);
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
    if (url.endsWith("/chunk-P5VHIEWH.js")) source = modelRuntime(source);
    if (url.endsWith("/chunk-KSDI5FD4.js")) source = codingAgent(source);
    if (url.endsWith("/openai-codex-responses-MSQDSDUR.js")) source = codex(source);
    return { format: "module", source, shortCircuit: true };
  },
});

// Refuse to initialize Pi or its extensions until the Run credential works.
await permit();
`;
