import { useRef, useState } from "react";

import {
  buildUpstreamProviderAuthItems,
  type ProviderAuthActions,
  type ProviderAuthActiveFlow,
  type UpstreamProviderAuthItem,
} from "~/domains/settings/providers/providerAuthModel";
import type { ProviderModelEntry } from "~/domains/settings/settingsTypes";

import {
  INITIAL_SPECIMEN_SUB_PROVIDERS,
  type SpecimenModelStore,
  type SubProviderId,
} from "../composer/modelCatalog";
import { pick, type SpecimenLocale } from "../i18n/localizedCopy";

const CUSTOM_ENDPOINT_ID = "custom-endpoint";
const CURATED_PROVIDERS = buildUpstreamProviderAuthItems();

export function useSpecimenProviderAuthState() {
  return useState<Readonly<Record<string, string | undefined>>>({});
}

function modelProviderId(providerId: string): SubProviderId | undefined {
  if (providerId === CUSTOM_ENDPOINT_ID) return "custom";
  if (providerId === "anthropic" || providerId === "openai" || providerId === "google") {
    return providerId;
  }
  return undefined;
}

function createOAuthFlow(
  providerId: string,
  methodId: string,
  flowId: string,
): ProviderAuthActiveFlow {
  const method = CURATED_PROVIDERS.find((provider) => provider.id === providerId)?.methods.find(
    (option) => option.methodId === methodId,
  );
  const url = `https://${method?.oauthHostHint ?? "auth.example.com"}`;
  return {
    providerId,
    methodId,
    phase: "waiting",
    flowId,
    authorizationUrl: url,
    expiresAt: null,
    message: null,
    interaction:
      method?.kind === "oauth-device"
        ? { type: "deviceCode", id: flowId, url, userCode: "WDJB-MJHT" }
        : { type: "browser", id: flowId, url, requiresConsent: false, acceptsCallback: true },
  };
}

function readInitialSetup() {
  const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  const setup = params.get("setup");
  switch (setup) {
    case "anthropic-oauth":
      return { providerId: "anthropic", flow: null };
    case "anthropic-waiting":
      return {
        providerId: "anthropic",
        flow: createOAuthFlow("anthropic", "oauth:anthropic", "specimen-initial-auth"),
      };
    case "openai-device":
      return {
        providerId: "openai",
        flow: createOAuthFlow("openai", "oauth:openai-codex:device", "specimen-initial-auth"),
      };
    case "google-key":
      return { providerId: "google", flow: null };
    case "custom-endpoint":
      return { providerId: CUSTOM_ENDPOINT_ID, flow: null };
    default:
      return { providerId: params.get("more") === "1" ? CUSTOM_ENDPOINT_ID : null, flow: null };
  }
}

export function useSpecimenProviderAuth(
  models: SpecimenModelStore,
  locale: SpecimenLocale,
  [methods, setMethods]: ReturnType<typeof useSpecimenProviderAuthState>,
) {
  const [initialSetup] = useState(readInitialSetup);
  const [activeFlow, setActiveFlow] = useState(initialSetup.flow);
  const nextFlowId = useRef(0);

  const providerDirectory: ReadonlyArray<UpstreamProviderAuthItem> = CURATED_PROVIDERS.map(
    (item) => {
      const catalogProvider = modelProviderId(item.id);
      const connected = catalogProvider
        ? models.providerConnected[catalogProvider]
        : methods[item.id] !== undefined;
      const methodId = connected ? (methods[item.id] ?? item.methods[0]?.methodId) : undefined;
      const fixture = INITIAL_SPECIMEN_SUB_PROVIDERS.find(
        (provider) => provider.id === catalogProvider,
      );
      const providerModels: ReadonlyArray<ProviderModelEntry> = models.catalog
        .filter((entry) => entry.subProvider === catalogProvider)
        .map((entry) => ({
          id: entry.slug,
          name: entry.name,
          contextWindow: entry.contextWindow,
          effortCount: entry.effortLevels.length,
          supportsFastMode: entry.supportsFastMode,
          ...(entry.badge ? { badge: entry.badge } : {}),
          visible: !models.hiddenSlugs.includes(entry.slug),
          favorite: models.favoriteSlugs.includes(entry.slug),
          ...(entry.isCustom ? { isCustom: true } : {}),
        }));
      return {
        ...item,
        status: connected ? "connected" : "disconnected",
        connected,
        modelCount: providerModels.length,
        models: providerModels,
        accountLabel:
          connected && fixture && methods[item.id] === undefined
            ? pick(fixture.accountSummary, locale)
            : undefined,
        methods: item.methods.map((method) => ({
          ...method,
          configured: method.methodId === methodId,
          canRemove: method.methodId === methodId,
        })),
        removableMethodIds: methodId === undefined ? [] : [methodId],
      };
    },
  );

  function connect(providerId: string, methodId: string) {
    const catalogProvider = modelProviderId(providerId);
    if (catalogProvider && !models.providerConnected[catalogProvider]) {
      models.onToggleProviderConnection(catalogProvider);
    }
    setMethods((current) => ({ ...current, [providerId]: methodId }));
    setActiveFlow((flow) => (flow?.providerId === providerId ? null : flow));
  }

  const providerAuth: ProviderAuthActions = {
    activeFlow,
    onStartOAuth: (providerId, methodId) => {
      nextFlowId.current += 1;
      setActiveFlow(createOAuthFlow(providerId, methodId, `specimen-auth-${nextFlowId.current}`));
    },
    onCompleteOAuthCallback: (providerId, flowId, callbackUrl) => {
      if (
        activeFlow?.providerId !== providerId ||
        activeFlow.flowId !== flowId ||
        !activeFlow.methodId
      ) {
        throw new Error(pick({ zh: "这次授权已结束。", en: "This sign-in has ended." }, locale));
      }
      if (callbackUrl.trim()) connect(providerId, activeFlow.methodId);
    },
    onCancelFlow: (providerId, flowId) => {
      setActiveFlow((flow) =>
        flow?.providerId === providerId && flow.flowId === flowId ? null : flow,
      );
    },
    onSaveApiKey: (providerId, methodId) => connect(providerId, methodId),
    onSaveCustomEndpoint: (providerId, methodId, values) => {
      const slug = values.modelId?.trim();
      if (!slug) throw new Error(pick({ zh: "请输入模型 ID。", en: "Enter a model ID." }, locale));
      models.onAddCustomModel("custom", slug);
      connect(providerId, methodId);
    },
    onRemoveAuth: (providerId) => {
      const catalogProvider = modelProviderId(providerId);
      if (catalogProvider && models.providerConnected[catalogProvider]) {
        models.onToggleProviderConnection(catalogProvider);
      }
      setMethods((current) => ({ ...current, [providerId]: undefined }));
      setActiveFlow((flow) => (flow?.providerId === providerId ? null : flow));
    },
    // Sign-in pages belong to the simulated flow. The gallery never opens a provider site.
    onOpenExternalUrl: () => {},
  };

  return {
    providerDirectory,
    providerAuth,
    initialExpandedProviderId: initialSetup.providerId,
    onAddCustomModel: (providerId: string, slug: string) => {
      models.onAddCustomModel(modelProviderId(providerId) ?? "custom", slug);
    },
  };
}
