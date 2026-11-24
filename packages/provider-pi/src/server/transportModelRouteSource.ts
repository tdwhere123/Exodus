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
  return options?.azureBaseUrl?.trim() || env("AZURE_OPENAI_BASE_URL")?.trim() ||
    (resource ? "https://" + resource + ".openai.azure.com/openai/v1" : model.baseUrl);
}

function modelRoute({ model, options }) {
  const { api } = model;
  const base = api === "azure-openai-responses" ? azureBaseUrl(model, options) : model.baseUrl;
  const url = URL.parse(base?.trim() ||
    (api === "openai-codex-responses" ? "https://chatgpt.com/backend-api" : ""));
  if (url === null) return undefined;
  const trimsBasePath = api === "mistral-conversations" || api === "pi-messages" ||
    api === "openai-codex-responses" || (api === "azure-openai-responses" && !url.search);
  let prefix = url.pathname.replace(trimsBasePath ? /\/+$/ : /\/$/, "");
  let suffix = modelApiPaths[api];
  if (api === "azure-openai-responses" && /\.(?:openai|cognitiveservices|ai)\.azure\.com$/.test(url.hostname) &&
      ["", "/openai", "/openai/v1/responses"].includes(prefix)) {
    prefix = "/openai/v1";
  } else if (api === "openai-codex-responses") {
    if (prefix.endsWith("/codex/responses")) suffix = "";
    else if (prefix.endsWith("/codex")) suffix = "/responses";
  }
  return { origin: url.origin, prefix, suffix, modelInPath: api === "google-generative-ai" };
}

function assembliesForRequest(method, target) {
  const scope = modelAssemblies.getStore();
  if (method !== "POST" || scope?.route === undefined) return undefined;
  const { prefix, suffix, modelInPath } = scope.route;
  const url = URL.parse(target);
  if (url?.origin !== scope.route.origin) return undefined;
  const matches = modelInPath
    ? url.pathname.startsWith(prefix + "/") && url.pathname.endsWith(suffix)
    : url.pathname === prefix + suffix;
  return matches ? scope.assemblies : undefined;
}

function assembliesForNodeRequest(call, port) {
  if (!call.path.startsWith("/")) return undefined;
  const host = call.host.includes(":") ? "[" + call.host + "]" : call.host;
  return assembliesForRequest(call.method, call.protocol + "//" + host + ":" + port + call.path);
}
`;
