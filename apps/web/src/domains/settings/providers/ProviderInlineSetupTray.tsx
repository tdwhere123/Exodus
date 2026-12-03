import { T, useGT, Var } from "gt-react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { useState, type FormEvent } from "react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { ArrowSquareOut, CaretRight, Check, CircleNotch, Copy, Eye, EyeSlash } from "~/ui/icons";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import {
  buildApiKeyCredentialsValues,
  buildCustomEndpointCredentialsValues,
  createInitialCustomEndpointDraft,
  CUSTOM_ENDPOINT_PRESETS,
  type CustomEndpointFormDraft,
  type ProviderAuthActionResult,
  type ProviderAuthActions,
  type ProviderAuthActiveFlow,
  type ProviderAuthMethodKind,
  type ProviderAuthMethodOption,
  type UpstreamProviderAuthItem,
} from "./providerAuthModel";
import "./providers.css";

export interface ProviderInlineSetupTrayProps {
  readonly provider: UpstreamProviderAuthItem;
  readonly auth: ProviderAuthActions;
  readonly open?: boolean | undefined;
}

function defaultMethodIdForProvider(provider: UpstreamProviderAuthItem): string {
  return (
    provider.methods.find((method) => method.configured)?.methodId ??
    provider.methods[0]?.methodId ??
    ""
  );
}

function openExternalUrl(url: string, handler: ((url: string) => void) | undefined): void {
  if (handler) handler(url);
  else if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
}

function renderMethodLabel(kind: ProviderAuthMethodKind, override?: string) {
  if (override) return override;
  if (kind === "oauth-browser") return <T>Browser sign-in</T>;
  if (kind === "oauth-device") return <T>Device code</T>;
  if (kind === "api-key") return <T>API key</T>;
  return <T>Custom endpoint</T>;
}

function renderFlowPhaseLabel(phase: ProviderAuthActiveFlow["phase"], message: string | null) {
  if (message?.trim()) return message.trim();
  switch (phase) {
    case "starting":
      return <T>Starting sign-in…</T>;
    case "verifying":
      return <T>Verifying credentials…</T>;
    case "waiting":
      return <T>Waiting for authorization…</T>;
    case "succeeded":
      return <T>Connected</T>;
    case "cancelled":
      return <T>Sign-in cancelled</T>;
    case "failed":
      return <T>Sign-in failed</T>;
    case "idle":
      return <T>Ready</T>;
  }
}

function normalizeActionResult(result: ProviderAuthActionResult | void): ProviderAuthActionResult {
  return result && typeof result === "object" && "ok" in result ? result : { ok: true };
}

function formatHostFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url;
  }
}

function MaskedSecretField({
  value,
  visible,
  ariaLabel,
  placeholder,
  onValueChange,
  onToggleVisible,
}: {
  readonly value: string;
  readonly visible: boolean;
  readonly ariaLabel?: string | undefined;
  readonly placeholder: string;
  readonly onValueChange: (value: string) => void;
  readonly onToggleVisible: () => void;
}) {
  const gt = useGT();
  return (
    <div data-slot="provider-key-field">
      <Input
        size="compact"
        font="mono"
        type={visible ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onValueChange={onValueChange}
        aria-label={ariaLabel}
        placeholder={placeholder}
      />
      <button
        type="button"
        data-slot="provider-key-eye"
        aria-label={visible ? gt("Hide API key") : gt("Show API key")}
        onClick={onToggleVisible}
      >
        {visible ? (
          <EyeSlash size={13} weight="regular" aria-hidden="true" />
        ) : (
          <Eye size={13} weight="regular" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

export function ProviderInlineSetupTray({
  provider,
  auth,
  open = true,
}: ProviderInlineSetupTrayProps) {
  const gt = useGT();
  const isPresent = useIsPresent();
  const reducedMotion = useReducedMotion() === true;
  const effectiveOpen = open && isPresent;

  const [selectedMethodId, setSelectedMethodId] = useState(() =>
    defaultMethodIdForProvider(provider),
  );
  const [apiKey, setApiKey] = useState("");
  const [otherProviderId, setOtherProviderId] = useState("");
  const [keyVisible, setKeyVisible] = useState(false);
  const [callbackOpen, setCallbackOpen] = useState(false);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [promptValue, setPromptValue] = useState("");
  const [copiedCode, setCopiedCode] = useState(false);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [endpointDraft, setEndpointDraft] = useState<CustomEndpointFormDraft>(() =>
    createInitialCustomEndpointDraft(provider.customProviderId),
  );
  const [endpointKeyVisible, setEndpointKeyVisible] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Strict secret hygiene: clear all in-memory credentials when tray closes or provider changes.
  const [prevOpen, setPrevOpen] = useState(effectiveOpen);
  const [prevProviderId, setPrevProviderId] = useState(provider.id);
  if (prevOpen !== effectiveOpen || prevProviderId !== provider.id) {
    const providerChanged = prevProviderId !== provider.id;
    setPrevOpen(effectiveOpen);
    setPrevProviderId(provider.id);
    if (!effectiveOpen || providerChanged) {
      setApiKey("");
      setOtherProviderId("");
      setKeyVisible(false);
      setCallbackUrl("");
      setCallbackOpen(false);
      setPromptValue("");
      setCopiedCode(false);
      setConfirmingDisconnect(false);
      setLocalError(null);
      setSavedNote(null);
      setEndpointKeyVisible(false);
      setEndpointDraft((cur) =>
        providerChanged
          ? createInitialCustomEndpointDraft(provider.customProviderId)
          : cur.apiKey
            ? { ...cur, apiKey: "" }
            : cur,
      );
      if (providerChanged) {
        setSelectedMethodId(defaultMethodIdForProvider(provider));
        setAdvancedOpen(false);
      }
    }
  }

  const activeFlow =
    auth.activeFlow &&
    (auth.activeFlow.providerId === provider.id ||
      (auth.activeFlow.methodId !== null &&
        provider.methods.some((m) => m.methodId === auth.activeFlow?.methodId)))
      ? auth.activeFlow
      : null;

  const isFlowActive =
    activeFlow !== null &&
    (activeFlow.phase === "starting" ||
      activeFlow.phase === "waiting" ||
      activeFlow.phase === "verifying");

  const currentMethod: ProviderAuthMethodOption | undefined =
    (isFlowActive && activeFlow?.methodId
      ? provider.methods.find((m) => m.methodId === activeFlow.methodId)
      : undefined) ??
    provider.methods.find((m) => m.methodId === selectedMethodId) ??
    provider.methods[0];

  if (!currentMethod) return null;

  const isBusy = auth.busy === true || submitting;
  const tabTransition = reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION;
  const pillTransition = reducedMotion
    ? INSTANT_TRANSITION
    : { type: "spring" as const, stiffness: 520, damping: 38, mass: 0.8 };
  const flowError =
    activeFlow?.phase === "failed" ? (activeFlow.message ?? gt("Authentication failed.")) : null;
  const displayedError = localError ?? flowError ?? auth.error ?? null;

  const activeFlowId = activeFlow?.flowId ?? null;
  const activeAuthorizationUrl = activeFlow?.authorizationUrl ?? null;
  const deviceInteraction =
    isFlowActive && activeFlow?.interaction?.type === "deviceCode" ? activeFlow.interaction : null;
  const promptInteraction =
    isFlowActive && activeFlow?.interaction?.type === "credentials" ? activeFlow.interaction : null;
  const acceptsCallback =
    activeFlow?.interaction?.type !== "browser" || activeFlow.interaction.acceptsCallback !== false;

  const clearSecrets = () => {
    setApiKey("");
    setKeyVisible(false);
    setCallbackUrl("");
    setCallbackOpen(false);
    setPromptValue("");
    setEndpointKeyVisible(false);
    setEndpointDraft((cur) => (cur.apiKey ? { ...cur, apiKey: "" } : cur));
  };

  const handleConfirmDisconnect = async () => {
    if (provider.removableMethodIds.length === 0) return;
    setSubmitting(true);
    setLocalError(null);
    setSavedNote(null);
    try {
      const outcome = normalizeActionResult(
        await auth.onRemoveAuth(provider.id, provider.removableMethodIds),
      );
      if (!outcome.ok) setLocalError(outcome.error ?? gt("Unable to disconnect provider."));
      else {
        clearSecrets();
        setConfirmingDisconnect(false);
      }
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : gt("Unable to disconnect provider."));
    }
    setSubmitting(false);
  };

  const handleSubmitCallback = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = callbackUrl.trim();
    if (!trimmed || !activeFlowId) return;
    setCallbackUrl("");
    setSubmitting(true);
    setLocalError(null);
    try {
      await auth.onCompleteOAuthCallback(provider.id, activeFlowId, trimmed);
      setCallbackOpen(false);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : gt("Unable to complete sign-in."));
    }
    setSubmitting(false);
  };

  const handleSubmitPrompt = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = promptValue.trim();
    if (!trimmed || !activeFlowId || !promptInteraction || !auth.onRespondPrompt) return;
    setPromptValue("");
    setSubmitting(true);
    setLocalError(null);
    try {
      await auth.onRespondPrompt(provider.id, activeFlowId, promptInteraction.id, trimmed);
    } catch (error) {
      setLocalError(
        error instanceof Error ? error.message : gt("Unable to submit authorization code."),
      );
    }
    setSubmitting(false);
  };

  const handleCopyDeviceCode = (code: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard)
      void navigator.clipboard.writeText(code);
    setCopiedCode(true);
    if (typeof window !== "undefined") window.setTimeout(() => setCopiedCode(false), 2000);
  };

  const handleSaveApiKey = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedKey = apiKey.trim();
    const trimmedOtherId = otherProviderId.trim();
    if (!trimmedKey || (currentMethod.needsProviderIdInput && !trimmedOtherId)) return;
    const values = buildApiKeyCredentialsValues(
      trimmedKey,
      currentMethod.needsProviderIdInput ? trimmedOtherId : undefined,
    );
    setApiKey("");
    setKeyVisible(false);
    setSubmitting(true);
    setLocalError(null);
    setSavedNote(null);
    try {
      const outcome = normalizeActionResult(
        await auth.onSaveApiKey(provider.id, currentMethod.methodId, values),
      );
      if (!outcome.ok) setLocalError(outcome.error ?? gt("Unable to save API key."));
      else {
        setOtherProviderId("");
        setSavedNote(gt("Saved"));
      }
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : gt("Unable to save API key."));
    }
    setSubmitting(false);
  };

  const handleSaveCustomEndpoint = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const effectiveId = provider.customProviderId ?? endpointDraft.providerId.trim();
    if (!effectiveId || !endpointDraft.baseUrl.trim() || !endpointDraft.modelId.trim()) return;
    const values = buildCustomEndpointCredentialsValues(endpointDraft, provider.customProviderId);
    setEndpointDraft((cur) => ({ ...cur, apiKey: "" }));
    setEndpointKeyVisible(false);
    setSubmitting(true);
    setLocalError(null);
    setSavedNote(null);
    try {
      const outcome = normalizeActionResult(
        await auth.onSaveCustomEndpoint(provider.id, currentMethod.methodId, values),
      );
      if (!outcome.ok) setLocalError(outcome.error ?? gt("Unable to save endpoint."));
      else {
        setSavedNote(gt("Endpoint saved"));
      }
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : gt("Unable to save endpoint."));
    }
    setSubmitting(false);
  };

  const updateDraft = (patch: Partial<CustomEndpointFormDraft>) =>
    setEndpointDraft((cur) => ({ ...cur, ...patch }));
  const connectedMetaParts = [provider.authKindLabel, provider.accountLabel].filter(
    (p): p is string => Boolean(p),
  );
  const canSubmitApiKey =
    apiKey.trim().length > 0 &&
    (!currentMethod.needsProviderIdInput || otherProviderId.trim().length > 0);
  const canSubmitEndpoint =
    Boolean((provider.customProviderId ?? endpointDraft.providerId).trim()) &&
    endpointDraft.baseUrl.trim().length > 0 &&
    endpointDraft.modelId.trim().length > 0;

  return (
    <div data-slot="provider-inline-tray" data-testid={`provider-inline-tray-${provider.id}`}>
      {provider.connected || provider.removableMethodIds.length > 0 ? (
        <div data-slot="provider-connected-bar">
          <span data-slot="provider-connected-meta">
            {connectedMetaParts.length > 0 ? connectedMetaParts.join(" · ") : <T>Connected</T>}
          </span>
          {provider.removableMethodIds.length > 0 ? (
            confirmingDisconnect ? (
              <div data-slot="provider-inline-actions">
                <span data-slot="provider-confirm-prompt">
                  <T>Confirm disconnect?</T>
                </span>
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={isBusy}
                  onClick={() => void handleConfirmDisconnect()}
                >
                  <T>Disconnect</T>
                </Button>
                <button
                  type="button"
                  data-slot="provider-plain-action"
                  disabled={isBusy}
                  onClick={() => setConfirmingDisconnect(false)}
                >
                  <T>Cancel</T>
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-slot="provider-plain-action"
                data-tone="danger"
                disabled={isBusy}
                onClick={() => setConfirmingDisconnect(true)}
              >
                <T>Disconnect</T>
              </button>
            )
          ) : null}
        </div>
      ) : null}

      {provider.methods.length > 1 ? (
        <div role="group" aria-label={gt("Authentication method")} data-slot="provider-method-tabs">
          {provider.methods.map((method) => {
            const active = currentMethod.methodId === method.methodId;
            return (
              <button
                key={method.methodId}
                type="button"
                data-slot="provider-method-tab"
                data-testid={`provider-method-${provider.id}-${method.kind}`}
                aria-pressed={active}
                disabled={isFlowActive && !active}
                onClick={() => {
                  setSelectedMethodId(method.methodId);
                  setLocalError(null);
                  setSavedNote(null);
                  setConfirmingDisconnect(false);
                }}
              >
                {active ? (
                  <motion.span
                    aria-hidden="true"
                    layoutId={`provider-method-pill-${provider.id}`}
                    data-slot="provider-method-pill"
                    transition={pillTransition}
                  />
                ) : null}
                <span data-slot="provider-method-label">
                  {renderMethodLabel(method.kind, method.label)}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={currentMethod.methodId}
          initial={reducedMotion ? false : { opacity: 0, y: 3 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -2 }}
          transition={tabTransition}
        >
          {currentMethod.kind === "oauth-browser" || currentMethod.kind === "oauth-device" ? (
            deviceInteraction ? (
              <div
                data-slot="provider-device-inline"
                data-testid={`provider-device-card-${provider.id}`}
              >
                <div data-slot="provider-device-meta">
                  <span data-slot="provider-device-code">{deviceInteraction.userCode}</span>
                  <span data-slot="provider-device-host">
                    {formatHostFromUrl(deviceInteraction.url)}
                  </span>
                </div>
                <div data-slot="provider-inline-actions">
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => handleCopyDeviceCode(deviceInteraction.userCode)}
                  >
                    {copiedCode ? (
                      <Check size={12} weight="regular" aria-hidden="true" />
                    ) : (
                      <Copy size={12} weight="regular" aria-hidden="true" />
                    )}
                    {copiedCode ? <T>Copied</T> : <T>Copy</T>}
                  </Button>
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => openExternalUrl(deviceInteraction.url, auth.onOpenExternalUrl)}
                  >
                    <ArrowSquareOut size={12} weight="regular" aria-hidden="true" />
                    <T>Open verification page</T>
                  </Button>
                  {activeFlowId ? (
                    <button
                      type="button"
                      data-slot="provider-plain-action"
                      disabled={isBusy}
                      onClick={() => void auth.onCancelFlow(provider.id, activeFlowId)}
                    >
                      <T>Cancel</T>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : isFlowActive && activeFlow ? (
              <div
                data-slot="provider-waiting-stack"
                data-testid={`provider-oauth-waiting-${provider.id}`}
              >
                <div data-slot="provider-waiting-line">
                  <span data-slot="provider-waiting-text">
                    <CircleNotch
                      size={13}
                      weight="regular"
                      className="animate-spin"
                      aria-hidden="true"
                    />
                    <span>{renderFlowPhaseLabel(activeFlow.phase, activeFlow.message)}</span>
                  </span>
                  <div data-slot="provider-inline-actions">
                    {activeAuthorizationUrl ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() =>
                          openExternalUrl(activeAuthorizationUrl, auth.onOpenExternalUrl)
                        }
                      >
                        <ArrowSquareOut size={12} weight="regular" aria-hidden="true" />
                        <T>Open authorization page</T>
                      </Button>
                    ) : null}
                    {activeFlowId ? (
                      <button
                        type="button"
                        data-slot="provider-plain-action"
                        disabled={isBusy}
                        onClick={() => void auth.onCancelFlow(provider.id, activeFlowId)}
                      >
                        <T>Cancel</T>
                      </button>
                    ) : null}
                  </div>
                </div>
                {promptInteraction && auth.onRespondPrompt ? (
                  <form data-slot="provider-key-row" onSubmit={(e) => void handleSubmitPrompt(e)}>
                    <Input
                      size="compact"
                      font="mono"
                      autoComplete="off"
                      spellCheck={false}
                      value={promptValue}
                      onValueChange={setPromptValue}
                      aria-label={promptInteraction.fields[0]?.label ?? gt("Authorization code")}
                      placeholder={
                        promptInteraction.fields[0]?.label ?? gt("Paste authorization code")
                      }
                    />
                    <Button
                      type="submit"
                      size="xs"
                      variant={promptValue.trim() ? "default" : "secondary"}
                      disabled={!promptValue.trim() || isBusy}
                    >
                      <T>Submit</T>
                    </Button>
                  </form>
                ) : activeFlowId && acceptsCallback ? (
                  <>
                    <button
                      type="button"
                      data-slot="provider-plain-action"
                      aria-expanded={callbackOpen}
                      onClick={() => setCallbackOpen((c) => !c)}
                    >
                      <CaretRight
                        size={11}
                        weight="regular"
                        aria-hidden="true"
                        data-slot="provider-disclosure-caret"
                        data-expanded={callbackOpen ? "" : undefined}
                      />
                      <span>
                        <T>Paste callback URL or code</T>
                      </span>
                    </button>
                    <RevealDisclosure open={callbackOpen}>
                      <form
                        data-slot="provider-key-row"
                        onSubmit={(e) => void handleSubmitCallback(e)}
                      >
                        <Input
                          size="compact"
                          font="mono"
                          autoComplete="off"
                          spellCheck={false}
                          value={callbackUrl}
                          onValueChange={setCallbackUrl}
                          aria-label={gt("OAuth callback URL or code")}
                          placeholder={gt("http://localhost:54545/callback?code=...")}
                        />
                        <Button
                          type="submit"
                          size="xs"
                          variant={callbackUrl.trim() ? "default" : "secondary"}
                          disabled={!callbackUrl.trim() || isBusy}
                        >
                          <T>Submit</T>
                        </Button>
                      </form>
                    </RevealDisclosure>
                  </>
                ) : null}
              </div>
            ) : (
              <div data-slot="provider-oauth-inline">
                <span data-slot="provider-host-mono">
                  {currentMethod.oauthHostHint ?? provider.name}
                </span>
                <Button
                  size="xs"
                  variant={provider.connected ? "secondary" : "default"}
                  data-testid={`provider-start-oauth-${provider.id}`}
                  disabled={isBusy}
                  onClick={() => {
                    setLocalError(null);
                    setSavedNote(null);
                    setCopiedCode(false);
                    void auth.onStartOAuth(provider.id, currentMethod.methodId);
                  }}
                >
                  {currentMethod.kind === "oauth-device" ? (
                    <T>Get device code</T>
                  ) : provider.connected ? (
                    <T>Re-authenticate</T>
                  ) : (
                    <T>Sign in with browser</T>
                  )}
                  <ArrowSquareOut size={13} weight="regular" aria-hidden="true" />
                </Button>
              </div>
            )
          ) : null}

          {currentMethod.kind === "api-key" ? (
            <form data-slot="provider-key-stack" onSubmit={(e) => void handleSaveApiKey(e)}>
              {currentMethod.needsProviderIdInput ? (
                <label data-slot="provider-field">
                  <span data-slot="provider-field-label">
                    <T>Provider ID</T>
                  </span>
                  <Input
                    size="compact"
                    font="mono"
                    autoComplete="off"
                    spellCheck={false}
                    value={otherProviderId}
                    onValueChange={setOtherProviderId}
                    placeholder={gt("e.g. moonshotai")}
                  />
                </label>
              ) : null}
              <div data-slot="provider-key-card">
                <MaskedSecretField
                  value={apiKey}
                  visible={keyVisible}
                  ariaLabel={gt("{name} API key", { name: provider.name })}
                  placeholder={currentMethod.keyPlaceholder ?? gt("Enter API key")}
                  onValueChange={setApiKey}
                  onToggleVisible={() => setKeyVisible((c) => !c)}
                />
                <Button
                  type="submit"
                  size="xs"
                  variant={canSubmitApiKey ? "default" : "secondary"}
                  disabled={!canSubmitApiKey || isBusy}
                >
                  <T>Save</T>
                </Button>
              </div>
            </form>
          ) : null}

          {currentMethod.kind === "custom-endpoint" ? (
            <form
              data-slot="provider-endpoint-form"
              onSubmit={(e) => void handleSaveCustomEndpoint(e)}
            >
              {!provider.customProviderId ? (
                <div
                  role="group"
                  aria-label={gt("Endpoint presets")}
                  data-slot="provider-presets-row"
                >
                  {CUSTOM_ENDPOINT_PRESETS.map((preset) => {
                    const activePreset = endpointDraft.presetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        data-slot="provider-preset-link"
                        data-testid={`endpoint-preset-${preset.id}`}
                        aria-pressed={activePreset}
                        onClick={() =>
                          updateDraft({
                            presetId: preset.id,
                            providerId: preset.providerId,
                            baseUrl: preset.baseUrl,
                            modelId: preset.modelId,
                            modelName: preset.modelName,
                            contextWindow: preset.contextWindow,
                            maxTokens: preset.maxTokens,
                            reasoning: preset.reasoning,
                          })
                        }
                      >
                        {activePreset ? (
                          <motion.span
                            aria-hidden="true"
                            layoutId={`provider-preset-pill-${provider.id}`}
                            data-slot="provider-method-pill"
                            transition={pillTransition}
                          />
                        ) : null}
                        <span data-slot="provider-preset-content">
                          {preset.markId ? <ProviderMark id={preset.markId} size={13} /> : null}
                          <span>{preset.id === "custom" ? <T>Custom</T> : preset.label}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div data-slot="provider-custom-card">
                <div data-slot="provider-custom-grid">
                  {!provider.customProviderId ? (
                    <label data-slot="provider-field">
                      <span data-slot="provider-field-label">
                        <T>Provider ID</T>
                      </span>
                      <Input
                        size="compact"
                        font="mono"
                        autoComplete="off"
                        spellCheck={false}
                        value={endpointDraft.providerId}
                        onValueChange={(providerId) => updateDraft({ providerId })}
                        placeholder={gt("e.g. ollama")}
                      />
                    </label>
                  ) : null}
                  <label data-slot="provider-field">
                    <span data-slot="provider-field-label">
                      <T>Model ID</T>
                    </span>
                    <Input
                      size="compact"
                      font="mono"
                      autoComplete="off"
                      spellCheck={false}
                      value={endpointDraft.modelId}
                      onValueChange={(modelId) => updateDraft({ modelId })}
                      placeholder={gt("qwen2.5-coder:14b")}
                    />
                  </label>
                  <label data-slot="provider-field">
                    <span data-slot="provider-field-label">
                      <T>Base URL</T>
                    </span>
                    <Input
                      size="compact"
                      font="mono"
                      autoComplete="off"
                      spellCheck={false}
                      value={endpointDraft.baseUrl}
                      onValueChange={(baseUrl) => updateDraft({ baseUrl })}
                      placeholder={gt("http://127.0.0.1:11434/v1")}
                    />
                  </label>
                  <label data-slot="provider-field">
                    <span data-slot="provider-field-label">
                      <T>API key (optional)</T>
                    </span>
                    <MaskedSecretField
                      value={endpointDraft.apiKey}
                      visible={endpointKeyVisible}
                      placeholder={gt("Optional for local endpoints")}
                      onValueChange={(nextKey) => updateDraft({ apiKey: nextKey })}
                      onToggleVisible={() => setEndpointKeyVisible((c) => !c)}
                    />
                  </label>
                </div>

                <div data-slot="provider-advanced-toggle-row">
                  <button
                    type="button"
                    data-slot="provider-plain-action"
                    aria-expanded={advancedOpen}
                    onClick={() => setAdvancedOpen((c) => !c)}
                  >
                    <CaretRight
                      size={11}
                      weight="regular"
                      aria-hidden="true"
                      data-slot="provider-disclosure-caret"
                      data-expanded={advancedOpen ? "" : undefined}
                    />
                    <span>
                      <T>Advanced options</T>
                    </span>
                  </button>
                </div>

                <RevealDisclosure open={advancedOpen}>
                  <div data-slot="provider-advanced-body">
                    <div data-slot="provider-advanced-grid">
                      <label data-slot="provider-field">
                        <span data-slot="provider-field-label">
                          <T>Display name</T>
                        </span>
                        <Input
                          size="compact"
                          value={endpointDraft.modelName}
                          onValueChange={(modelName) => updateDraft({ modelName })}
                          placeholder={gt("Optional label")}
                        />
                      </label>
                      <label data-slot="provider-field">
                        <span data-slot="provider-field-label">
                          <T>Context window</T>
                        </span>
                        <Input
                          size="compact"
                          font="mono"
                          value={endpointDraft.contextWindow}
                          onValueChange={(contextWindow) => updateDraft({ contextWindow })}
                        />
                      </label>
                      <label data-slot="provider-field">
                        <span data-slot="provider-field-label">
                          <T>Max tokens</T>
                        </span>
                        <Input
                          size="compact"
                          font="mono"
                          value={endpointDraft.maxTokens}
                          onValueChange={(maxTokens) => updateDraft({ maxTokens })}
                        />
                      </label>
                    </div>
                    <div data-slot="provider-reasoning-row">
                      <span data-slot="provider-field-label">
                        <T>Extended reasoning</T>
                      </span>
                      <Switch
                        size="sm"
                        checked={endpointDraft.reasoning}
                        aria-label={gt("Extended reasoning")}
                        onCheckedChange={(reasoning) => updateDraft({ reasoning })}
                      />
                    </div>
                  </div>
                </RevealDisclosure>
              </div>

              <div data-slot="provider-custom-footer">
                <span data-slot="provider-tray-note">
                  {savedNote ?? (
                    <T>
                      OpenAI-compatible <Var>/v1</Var> endpoint
                    </T>
                  )}
                </span>
                <Button
                  type="submit"
                  size="xs"
                  variant={canSubmitEndpoint ? "default" : "secondary"}
                  data-testid="save-custom-endpoint-button"
                  disabled={!canSubmitEndpoint || isBusy}
                >
                  <T>Save endpoint</T>
                </Button>
              </div>
            </form>
          ) : null}
        </motion.div>
      </AnimatePresence>

      {savedNote && currentMethod.kind !== "custom-endpoint" ? (
        <div role="status" data-slot="provider-auth-status">
          <Check size={12} weight="regular" aria-hidden="true" />
          <span>{savedNote}</span>
        </div>
      ) : null}

      {displayedError ? (
        <div role="alert" data-slot="provider-auth-error">
          {displayedError}
        </div>
      ) : null}
    </div>
  );
}
