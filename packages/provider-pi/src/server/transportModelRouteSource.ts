// Included in the preload that runs the pinned Pi provider implementations.
export const PI_TRANSPORT_MODEL_ROUTE_SOURCE = String.raw`
// Provider streams can use the same fetch for credentials and inference.
const modelApiPaths = {
  "anthropic-messages": "/v1/messages",
  "azure-openai-responses": "/responses",
  "google-generative-ai": ":streamGenerateContent",
  "mistral-conversations": "/v1/chat/completions",
  "openai-codex-responses": "/codex/responses",
  "openai-completions": "/chat/completions",
  "openai-responses": "/responses",
  "pi-messages": "/messages",
};

function azureBaseUrl(model, options) {
  const env = (name) => options?.env?.[name] || process.env[name];
  const resource = options?.azureResourceName || env("AZURE_OPENAI_RESOURCE_NAME");
  const resolved = options?.azureBaseUrl?.trim() || env("AZURE_OPENAI_BASE_URL")?.trim() ||
    (resource ? "https://" + resource + ".openai.azure.com/openai/v1" : model.baseUrl);
  const url = URL.parse(resolved?.trim().replace(/\/+$/, "") || "");
  if (url === null) return "";
  const normalizedPath = url.pathname.replace(/\/+$/, "");
  if (/\.(?:openai|cognitiveservices|ai)\.azure\.com$/.test(url.hostname) &&
      ["", "/openai", "/openai/v1/responses"].includes(normalizedPath)) {
    url.pathname = "/openai/v1";
    url.search = "";
  }
  return url.toString().replace(/\/+$/, "");
}

function googleModelResource(modelId, vertexai) {
  if (typeof modelId !== "string" || modelId.length === 0 ||
      modelId.includes("..") || modelId.includes("?") || modelId.includes("&") || modelId.includes("#")) {
    return undefined;
  }
  if (vertexai) {
    if (modelId.startsWith("publishers/") || modelId.startsWith("projects/") || modelId.startsWith("models/")) {
      return modelId;
    }
    if (modelId.includes("/")) {
      const [publisher, name] = modelId.split("/", 2);
      return "publishers/" + publisher + "/models/" + name;
    }
    return "publishers/google/models/" + modelId;
  }
  return modelId.startsWith("models/") || modelId.startsWith("tunedModels/")
    ? modelId
    : "models/" + modelId;
}

function googleRoute(model) {
  const env = (name) => process.env[name]?.trim();
  const enterprise = env("GOOGLE_GENAI_USE_ENTERPRISE");
  const vertexai =
    (enterprise !== undefined ? enterprise : env("GOOGLE_GENAI_USE_VERTEXAI"))?.toLowerCase() === "true";
  const resource = googleModelResource(model.id, vertexai);
  if (resource === undefined) return undefined;
  const rawBase = model.baseUrl || env(vertexai ? "GOOGLE_VERTEX_BASE_URL" : "GOOGLE_GEMINI_BASE_URL") ||
    (vertexai ? "https://aiplatform.googleapis.com/" : "https://generativelanguage.googleapis.com/");
  if (rawBase.includes("#")) return undefined;
  const base = rawBase.endsWith("/") ? rawBase.slice(0, -1) : rawBase;
  const version = model.baseUrl ? "" : vertexai ? "/v1beta1" : "/v1beta";
  const hasQuery = rawBase.includes("?");
  const url = URL.parse(
    base + version + "/" + resource + modelApiPaths["google-generative-ai"] + (hasQuery ? "?alt=sse" : ""),
  );
  if (url === null) return undefined;
  if (hasQuery && url.searchParams.get("alt") !== "sse") {
    if ([...url.searchParams.keys()].at(-1) === "alt") return undefined;
    url.searchParams.set("alt", "sse");
  }
  return { origin: url.origin, pathname: url.pathname, ...(hasQuery ? { search: url.search } : {}) };
}

function modelRoute({ model, options }) {
  const { api } = model;
  if (api === "google-generative-ai") return googleRoute(model);
  const isAzure = api === "azure-openai-responses" ||
    (api === "openai-completions" && model.provider === "azure");
  const base = isAzure ? azureBaseUrl(model, options) : model.baseUrl;
  const fallbackBase = api === "openai-codex-responses" ? "https://chatgpt.com/backend-api" : "";
  const url = URL.parse(base?.trim() || fallbackBase);
  if (url === null) return undefined;
  const trimsBasePath = api === "mistral-conversations" || api === "pi-messages" ||
    api === "openai-codex-responses" || (isAzure && !url.search);
  const prefix = url.pathname.replace(trimsBasePath ? /\/+$/ : /\/$/, "");
  let suffix = modelApiPaths[api];
  if (suffix === undefined) return undefined;
  if (api === "openai-codex-responses") {
    if (prefix.endsWith("/codex/responses")) suffix = "";
    else if (prefix.endsWith("/codex")) suffix = "/responses";
  }
  return { origin: url.origin, pathname: prefix + suffix };
}

function assembliesForRequest(method, target) {
  const scope = modelAssemblies.getStore();
  if (method !== "POST" || scope?.route === undefined) return undefined;
  const url = URL.parse(target);
  if (url?.origin !== scope.route.origin || url.pathname !== scope.route.pathname) return undefined;
  return scope.route.search === undefined || url.search === scope.route.search
    ? scope.assemblies
    : undefined;
}

function assembliesForNodeRequest(call, port) {
  if (!call.path.startsWith("/")) return undefined;
  const host = call.host.includes(":") ? "[" + call.host + "]" : call.host;
  return assembliesForRequest(call.method, call.protocol + "//" + host + ":" + port + call.path);
}
`;
