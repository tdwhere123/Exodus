import {
  ProviderSetupError,
  type ProviderAuthInteraction,
  type ProviderAuthRespondInput,
  type ProviderAuthState,
} from "@exodus/contracts/execution";
import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";

import {
  isValidPiProviderId,
  PI_CUSTOM_ENDPOINT_PREFIX,
  sanitizeEndpointBaseUrl,
  type PiAuthMethodSpec,
} from "./authCatalog.ts";
import type { PiCustomEndpointUpsertInput } from "./authStorage.ts";
import type { PiOAuthLoginUiEvent } from "./oauthFlow.ts";

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

export interface PiPendingPromptHandle {
  readonly kind: "text" | "secret" | "manual_code" | "select";
  readonly options?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly resolve: (value: string) => void;
  readonly reject: (error: Error) => void;
}

export type PiFlowBodyState = Omit<
  ProviderAuthState,
  "instanceId" | "methods" | "catalogStatus" | "credentialOwner"
>;

export type PiAuthCatalog = Pick<ProviderAuthState, "methods" | "catalogStatus">;

export interface PiFlowOwnerSnapshot {
  readonly ownerSessionId: string;
  readonly state: PiFlowBodyState;
}

export function makeIdleAuthState(
  instanceId: ProviderInstanceId,
  catalog: PiAuthCatalog,
  message: string | null = null,
): ProviderAuthState {
  return {
    instanceId,
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message,
    ...catalog,
    interaction: null,
    credentialOwner: "provider",
  };
}

export function projectFlowForOwner(
  instanceId: ProviderInstanceId,
  ownerSessionId: string,
  catalog: PiAuthCatalog,
  flow: PiFlowOwnerSnapshot | null,
): ProviderAuthState {
  if (flow !== null && flow.ownerSessionId === ownerSessionId) {
    return { instanceId, ...flow.state, ...catalog, credentialOwner: "provider" };
  }
  return makeIdleAuthState(instanceId, catalog);
}

function makeCredentialsInteraction(
  interactionId: string,
  spec: PiAuthMethodSpec,
): Extract<ProviderAuthInteraction, { readonly type: "credentials" }> {
  if (spec.kind === "custom_endpoint") {
    return {
      type: "credentials",
      id: interactionId,
      fields: [
        ...(spec.providerId === null
          ? [
              {
                name: "providerId",
                label: "Provider ID (e.g. ollama, custom-openai)",
                secret: false,
              },
            ]
          : []),
        { name: "baseUrl", label: "Base URL (e.g. http://127.0.0.1:11434/v1)", secret: false },
        { name: "apiKey", label: "API key (optional for local endpoints)", secret: true },
        { name: "modelId", label: "Model ID (e.g. qwen2.5-coder:14b)", secret: false },
        { name: "modelName", label: "Model display name (optional)", secret: false },
        {
          name: "contextWindow",
          label: "Context window tokens (optional, default 128000)",
          secret: false,
        },
        { name: "maxTokens", label: "Max output tokens (optional, default 16384)", secret: false },
        { name: "reasoning", label: "Supports reasoning? true/false (optional)", secret: false },
        {
          name: "supportsImages",
          label: "Accepts image input? true/false (optional)",
          secret: false,
        },
      ],
    };
  }
  return {
    type: "credentials",
    id: interactionId,
    fields: [
      ...(spec.providerId === null
        ? [
            {
              name: "providerId",
              label: "Provider ID (e.g. anthropic, openai, moonshotai)",
              secret: false,
            },
          ]
        : []),
      {
        name: "apiKey",
        label: spec.providerId === null ? "API key" : `${spec.displayName}`,
        secret: true,
      },
    ],
  };
}

function parseOptionalPositiveInt(
  raw: string | undefined,
  label: string,
): number | string | undefined {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) return undefined;
  if (!/^\d+$/.test(trimmed)) return `${label} must be a positive integer.`;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return `${label} must be a positive integer.`;
  return parsed;
}

function parseOptionalBoolean(raw: string | undefined, label: string): boolean | string | undefined {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  if (trimmed.length === 0) return undefined;
  if (trimmed === "true" || trimmed === "1" || trimmed === "yes") return true;
  if (trimmed === "false" || trimmed === "0" || trimmed === "no") return false;
  return `${label} must be true or false.`;
}

export function parseApiKeyCredentials(
  instanceId: ProviderInstanceId,
  specProviderId: string | null,
  values: Record<string, string>,
): { readonly providerId: string; readonly apiKey: string } | ProviderSetupError {
  const providerId = (specProviderId ?? values.providerId ?? "").trim();
  const apiKey = (values.apiKey ?? "").trim();
  if (!isValidPiProviderId(providerId)) {
    return new ProviderSetupError({
      instanceId,
      operation: "respond",
      detail: "Enter a valid Pi provider ID (letters, digits, '.', '_', or '-').",
    });
  }
  if (apiKey.length === 0 || CONTROL_CHAR_PATTERN.test(apiKey)) {
    return new ProviderSetupError({
      instanceId,
      operation: "respond",
      detail: "Enter a valid non-empty API key.",
    });
  }
  return { providerId, apiKey };
}

export function parseCustomEndpointCredentials(
  instanceId: ProviderInstanceId,
  specProviderId: string | null,
  values: Record<string, string>,
): PiCustomEndpointUpsertInput | ProviderSetupError {
  const fail = (detail: string) =>
    new ProviderSetupError({ instanceId, operation: "respond", detail });
  const providerId = (specProviderId ?? values.providerId ?? "").trim();
  if (!isValidPiProviderId(providerId)) {
    return fail("Enter a valid custom provider ID (letters, digits, '.', '_', or '-').");
  }
  const baseUrl = sanitizeEndpointBaseUrl(values.baseUrl);
  if (!baseUrl) {
    return fail("Enter a valid http:// or https:// base URL without credentials or query strings.");
  }
  const modelId = (values.modelId ?? "").trim();
  if (modelId.length === 0 || CONTROL_CHAR_PATTERN.test(modelId)) {
    return fail("Enter a valid non-empty model ID.");
  }
  const rawKey = (values.apiKey ?? "").trim();
  if (rawKey.length > 0 && CONTROL_CHAR_PATTERN.test(rawKey)) {
    return fail("API key contains unsupported control characters.");
  }
  const modelName = (values.modelName ?? "").trim();
  if (modelName.length > 0 && CONTROL_CHAR_PATTERN.test(modelName)) {
    return fail("Model display name contains unsupported control characters.");
  }
  const contextWindow = parseOptionalPositiveInt(values.contextWindow, "Context window");
  if (typeof contextWindow === "string") return fail(contextWindow);
  const maxTokens = parseOptionalPositiveInt(values.maxTokens, "Max tokens");
  if (typeof maxTokens === "string") return fail(maxTokens);
  const reasoning = parseOptionalBoolean(values.reasoning, "Reasoning flag");
  if (typeof reasoning === "string") return fail(reasoning);
  const supportsImages = parseOptionalBoolean(values.supportsImages, "Image input flag");
  if (typeof supportsImages === "string") return fail(supportsImages);
  return {
    providerId,
    baseUrl,
    ...(rawKey.length > 0 ? { apiKey: rawKey } : {}),
    model: {
      id: modelId,
      ...(modelName.length > 0 ? { name: modelName } : {}),
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(supportsImages === undefined ? {} : { supportsImages }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    },
  };
}

export function parseRemovalTarget(
  methodId: string,
): { readonly kind: "custom_endpoint" | "credential"; readonly providerId: string } | null {
  const trimmed = methodId.trim();
  if (trimmed.startsWith(PI_CUSTOM_ENDPOINT_PREFIX)) {
    const providerId = trimmed.slice(PI_CUSTOM_ENDPOINT_PREFIX.length).trim();
    return isValidPiProviderId(providerId) ? { kind: "custom_endpoint", providerId } : null;
  }
  if (trimmed.startsWith("api-key:")) {
    const providerId = trimmed.slice("api-key:".length).trim();
    return isValidPiProviderId(providerId) ? { kind: "credential", providerId } : null;
  }
  if (trimmed.startsWith("oauth:")) {
    const providerId = trimmed.slice("oauth:".length).split(":")[0]?.trim() ?? "";
    return isValidPiProviderId(providerId) ? { kind: "credential", providerId } : null;
  }
  return isValidPiProviderId(trimmed) ? { kind: "credential", providerId: trimmed } : null;
}

export function extractOAuthPromptResponse(
  instanceId: ProviderInstanceId,
  pending: PiPendingPromptHandle,
  response: ProviderAuthRespondInput["response"],
): string | ProviderSetupError {
  if (response.type !== "credentials" && response.type !== "terminal") {
    return new ProviderSetupError({
      instanceId,
      operation: "respond",
      detail: "This prompt requires text or credential input.",
    });
  }
  const raw =
    response.type === "credentials"
      ? (response.values.value ??
        response.values.code ??
        response.values.callbackUrl ??
        Object.values(response.values)[0] ??
        "")
      : response.data.replace(/[\r\n]+$/, "");
  const value = raw.trim();
  if (pending.kind === "select" && pending.options && /^\d+$/.test(value)) {
    const selected = pending.options[Number(value) - 1];
    if (selected) return selected.id;
  }
  return value;
}

function buildPromptInteraction(
  interactionId: string,
  event: Extract<PiOAuthLoginUiEvent, { readonly type: "prompt" }>,
): ProviderAuthInteraction {
  if (event.promptKind === "select") {
    const header = event.message.trim() || "Select an option";
    const output = [
      header,
      ...(event.options ?? []).map((opt, idx) => `${idx + 1}. ${opt.label}`),
    ]
      .join("\n")
      .slice(0, 16_384);
    return {
      type: "terminal",
      id: interactionId,
      output,
    };
  }
  return {
    type: "credentials",
    id: interactionId,
    fields: [
      {
        name: event.promptKind === "manual_code" ? "code" : "value",
        label: event.message.trim() || "Enter value",
        secret: event.promptKind === "secret",
      },
    ],
  };
}

export function recordSubmittedCallbackSecrets(secrets: Set<string>, rawValue: string): void {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) return;
  secrets.add(trimmed);
  const addParams = (params: URLSearchParams) => {
    for (const value of params.values()) {
      const candidate = value.trim();
      if (candidate.length > 0) secrets.add(candidate);
    }
  };
  try {
    const parsed = new URL(trimmed);
    addParams(parsed.searchParams);
    if (parsed.username.length > 0) secrets.add(parsed.username);
    if (parsed.password.length > 0) secrets.add(parsed.password);
    if (parsed.hash.length > 1) {
      const fragment = parsed.hash.slice(1).trim();
      if (fragment.length > 0) {
        secrets.add(fragment);
        addParams(new URLSearchParams(fragment));
      }
    }
    return;
  } catch {
    // Fall back to parsing raw `code#state` or query-encoded callback strings.
  }
  if (trimmed.includes("#")) {
    for (const part of trimmed.split("#")) {
      const candidate = part.trim();
      if (candidate.length > 0) secrets.add(candidate);
    }
  }
  if (trimmed.includes("=")) {
    addParams(new URLSearchParams(trimmed.replace(/^[?#]+/, "")));
  }
}

export function makeInitialFlowBodyState(
  flowId: string,
  interactionId: string,
  spec: PiAuthMethodSpec,
): PiFlowBodyState {
  if (spec.kind === "oauth") {
    return {
      phase: "starting",
      flowId,
      authorizationUrl: null,
      expiresAt: null,
      message: `Starting sign-in for ${spec.providerId}...`,
      interaction: null,
    };
  }
  return {
    phase: "waiting",
    flowId,
    authorizationUrl: null,
    expiresAt: null,
    message:
      spec.kind === "custom_endpoint"
        ? spec.providerId
          ? `Update custom endpoint "${spec.providerId}".`
          : "Configure an OpenAI-compatible endpoint in models.json."
        : spec.providerId
          ? `Enter your ${spec.displayName}.`
          : "Enter the Pi provider ID and API key.",
    interaction: makeCredentialsInteraction(interactionId, spec),
  };
}

export interface PiMutableOAuthFlowState {
  readonly flowId: string;
  readonly interactionId: string;
  pendingPrompt: PiPendingPromptHandle | null;
  queuedManualCode: string | null;
  state: PiFlowBodyState;
}

export function applyOAuthUiEventToFlow(
  flow: PiMutableOAuthFlowState,
  event: PiOAuthLoginUiEvent,
  expiresAt: string | null,
): { readonly broadcast: boolean; readonly firstInteraction: boolean } {
  if (event.type === "browser") {
    flow.state = {
      phase: "waiting",
      flowId: flow.flowId,
      authorizationUrl: event.url,
      expiresAt: null,
      message: event.message,
      interaction: {
        type: "browser",
        id: flow.interactionId,
        url: event.url,
        requiresConsent: false,
        acceptsCallback: event.acceptsCallback,
      },
    };
    return { broadcast: true, firstInteraction: true };
  }
  if (event.type === "deviceCode") {
    const userCode = event.userCode.trim().slice(0, 256);
    if (userCode.length === 0) return { broadcast: false, firstInteraction: false };
    flow.state = {
      phase: "waiting",
      flowId: flow.flowId,
      authorizationUrl: event.url,
      expiresAt,
      message: event.message,
      interaction: { type: "deviceCode", id: flow.interactionId, url: event.url, userCode },
    };
    return { broadcast: true, firstInteraction: true };
  }
  if (event.type === "prompt") {
    if (event.promptKind === "manual_code" && flow.queuedManualCode !== null) {
      const queued = flow.queuedManualCode;
      flow.queuedManualCode = null;
      event.resolve(queued);
      return { broadcast: false, firstInteraction: false };
    }
    flow.pendingPrompt = {
      kind: event.promptKind,
      ...(event.options === undefined ? {} : { options: event.options }),
      resolve: event.resolve,
      reject: event.reject,
    };
    if (event.promptKind !== "manual_code" || flow.state.interaction === null) {
      flow.state = {
        ...flow.state,
        phase: "waiting",
        message: event.message,
        interaction: buildPromptInteraction(flow.interactionId, event),
      };
      return { broadcast: true, firstInteraction: true };
    }
    return { broadcast: true, firstInteraction: false };
  }
  flow.state = {
    ...flow.state,
    phase: flow.state.interaction === null ? "verifying" : flow.state.phase,
    message: event.message,
  };
  return { broadcast: true, firstInteraction: false };
}
