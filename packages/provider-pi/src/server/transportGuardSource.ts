export const PI_EXECUTION_GUARD_ENV = "T3_PI_EXECUTION_GUARD";

export const PI_TRANSPORT_GUARD_SOURCE = String.raw`
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { request as localRequest } from "node:http";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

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

const endpoint = new URL(context.endpoint);
const mcp = new URL(context.mcp);
if (endpoint.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(endpoint.hostname) ||
    !endpoint.port || endpoint.pathname !== "/mcp/execution-permit" || endpoint.search ||
    endpoint.username || endpoint.password || endpoint.hash) {
  throw new Error("Pi execution guard requires the local permit endpoint.");
}

let transportFetch = globalThis.fetch.bind(globalThis);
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
    "let WebSocketCtor=await getWebSocketConstructor(env);",
    "let WebSocketCtor=await getWebSocketConstructor(env);await globalThis.__exodusTransportGuard.permit(signal);"),
  'socket.send(JSON.stringify({type:"response.create",...requestBody}))',
  '(await globalThis.__exodusTransportGuard.permit(options?.signal),socket.send(JSON.stringify({type:"response.create",...requestBody})))',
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
