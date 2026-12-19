import { T, useGT, Var } from "gt-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useState, type ReactNode } from "react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { ArrowSquareOut, Check, CircleNotch } from "~/ui/icons";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import {
  buildApiKeyCredentialsValues,
  buildCustomEndpointCredentialsValues,
  createInitialCustomEndpointDraft,
  CUSTOM_ENDPOINT_PRESETS,
  presetToEndpointDraft,
  type CustomEndpointFormDraft,
  type ProviderAuthActionResult,
  type ProviderAuthActions,
  type ProviderAuthActiveFlow,
  type ProviderAuthMethodKind,
  type UpstreamProviderAuthItem,
} from "./providerAuthModel";
import {
  cActs,
  cCard,
  cErr,
  cLbl,
  cMono,
  CodeForm,
  CopyButton,
  cRow,
  cStack,
  DisclosureCaret,
  MONO,
  PillGroup,
  PlainBtn,
  SecretInput,
  SetupField,
} from "./ProviderInlineSetupWidgets";
import "../settings.css";

interface ProviderInlineSetupTrayProps {
  readonly provider: UpstreamProviderAuthItem;
  readonly auth: ProviderAuthActions;
  readonly open?: boolean | undefined;
}

const defMethod = (p: UpstreamProviderAuthItem) =>
  p.methods.find((m) => m.configured)?.methodId ?? p.methods[0]?.methodId ?? "";
const normRes = (r: ProviderAuthActionResult | void): ProviderAuthActionResult =>
  r && typeof r === "object" && "ok" in r ? r : { ok: true };
const openUrl = (u: string, fn?: (u: string) => void) =>
  fn
    ? fn(u)
    : typeof window !== "undefined"
      ? void window.open(u, "_blank", "noopener,noreferrer")
      : undefined;
const hostUrl = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
};

const INIT = {
  apiKey: "",
  otherId: "",
  keyVis: false,
  cbOpen: false,
  cbUrl: "",
  promptVal: "",
  epKeyVis: false,
  confirmOff: false,
  localErr: null as string | null,
  note: null as string | null,
};

export function ProviderInlineSetupTray({
  provider,
  auth,
  open = true,
}: ProviderInlineSetupTrayProps) {
  const gt = useGT();
  const isPresent = useIsPresent();
  const rm = useExodusReducedMotion();
  const effOpen = open && isPresent;

  const [selId, setSelId] = useState(() => defMethod(provider));
  const [f, setF] = useState(INIT);
  const patch = (u: Partial<typeof INIT>) => setF((c) => ({ ...c, ...u }));
  const [submitting, setSubmitting] = useState(false);
  const [draft, setDraft] = useState<CustomEndpointFormDraft>(() =>
    createInitialCustomEndpointDraft(provider.customProviderId),
  );
  const patchDraft = (u: Partial<CustomEndpointFormDraft>) => setDraft((c) => ({ ...c, ...u }));
  const [advOpen, setAdvOpen] = useState(false);
  const [scope, setScope] = useState(() => ({ open: effOpen, providerId: provider.id }));

  // Strict secret hygiene: clear in-memory credentials when tray closes or provider changes.
  if (scope.open !== effOpen || scope.providerId !== provider.id) {
    const changed = scope.providerId !== provider.id;
    setScope({ open: effOpen, providerId: provider.id });
    if (!effOpen || changed) {
      setF(INIT);
      setDraft((c) =>
        changed
          ? createInitialCustomEndpointDraft(provider.customProviderId)
          : c.apiKey
            ? { ...c, apiKey: "" }
            : c,
      );
      if (changed) {
        setSelId(defMethod(provider));
        setAdvOpen(false);
      }
    }
  }

  const flow =
    auth.activeFlow &&
    (auth.activeFlow.providerId === provider.id ||
      (auth.activeFlow.methodId !== null &&
        provider.methods.some((m) => m.methodId === auth.activeFlow?.methodId)))
      ? auth.activeFlow
      : null;
  const active = flow !== null && ["starting", "waiting", "verifying"].includes(flow.phase);
  const method =
    (active && flow?.methodId
      ? provider.methods.find((m) => m.methodId === flow.methodId)
      : undefined) ??
    provider.methods.find((m) => m.methodId === selId) ??
    provider.methods[0];
  if (!method) return null;

  const busy = auth.busy === true || submitting;
  const tabT = rm ? INSTANT_TRANSITION : CRISP_TRANSITION;
  const pillT = rm
    ? INSTANT_TRANSITION
    : { type: "spring" as const, stiffness: 520, damping: 38, mass: 0.8 };
  const err =
    f.localErr ??
    (flow?.phase === "failed" ? (flow.message ?? gt("Authentication failed.")) : null) ??
    auth.error ??
    null;

  async function runAuth(
    fallback: string,
    clearNote: boolean,
    fn: () => Promise<ProviderAuthActionResult | void> | void,
    onOk?: () => void,
  ) {
    setSubmitting(true);
    patch({ localErr: null, ...(clearNote ? { note: null } : {}) });
    try {
      const out = normRes(await fn());
      if (!out.ok) patch({ localErr: out.error ?? fallback });
      else onOk?.();
    } catch (e) {
      patch({ localErr: e instanceof Error ? e.message : fallback });
    }
    setSubmitting(false);
  }

  const flowId = flow?.flowId ?? null;
  const authUrl = flow?.authorizationUrl ?? null;
  const devInt = active && flow?.interaction?.type === "deviceCode" ? flow.interaction : null;
  const promptInt = active && flow?.interaction?.type === "credentials" ? flow.interaction : null;
  const acceptsCb =
    flow?.interaction?.type !== "browser" || flow.interaction.acceptsCallback !== false;
  const cancelBtn = flowId ? (
    <PlainBtn disabled={busy} onClick={() => void auth.onCancelFlow(provider.id, flowId)}>
      <T>Cancel</T>
    </PlainBtn>
  ) : null;

  const meta = [provider.authKindLabel, provider.accountLabel].filter(Boolean);
  const canKey =
    f.apiKey.trim().length > 0 && (!method.needsProviderIdInput || f.otherId.trim().length > 0);
  const preset = CUSTOM_ENDPOINT_PRESETS.find((i) => i.id === draft.presetId);
  const canCustom =
    Boolean((provider.customProviderId ?? draft.providerId).trim()) &&
    draft.baseUrl.trim().length > 0 &&
    draft.modelId.trim().length > 0;

  const extBtn = (url: string, label: ReactNode) => (
    <Button size="xs" variant="secondary" onClick={() => openUrl(url, auth.onOpenExternalUrl)}>
      <ArrowSquareOut size={12} weight="regular" aria-hidden="true" />
      {label}
    </Button>
  );

  const submitCode = (
    field: "promptVal" | "cbUrl",
    errMsg: string,
    fn: (val: string) => Promise<ProviderAuthActionResult | void> | void,
    onOk?: () => void,
  ) => {
    const val = f[field].trim();
    if (!val) return;
    patch({ [field]: "" });
    void runAuth(errMsg, false, () => fn(val), onOk);
  };

  const methodLabel: Record<ProviderAuthMethodKind, ReactNode> = {
    "oauth-browser": <T>Browser sign-in</T>,
    "oauth-device": <T>Device code</T>,
    "api-key": <T>API key</T>,
    "custom-endpoint": <T>Custom endpoint</T>,
  };
  const phaseLabel: Record<ProviderAuthActiveFlow["phase"], ReactNode> = {
    starting: <T>Starting sign-in…</T>,
    verifying: <T>Verifying credentials…</T>,
    waiting: <T>Waiting for authorization…</T>,
    succeeded: <T>Connected</T>,
    cancelled: <T>Sign-in cancelled</T>,
    failed: <T>Sign-in failed</T>,
    idle: <T>Ready</T>,
  };

  const renderOAuth = () => {
    if (devInt) {
      return (
        <div className={cCard} data-testid={`provider-device-card-${provider.id}`}>
          <div className="inline-flex min-w-0 flex-wrap items-baseline gap-2.5">
            <span className="font-mono text-(length:--ex-text-title) font-medium tracking-widest text-(--ex-text) tabular-nums">
              {devInt.userCode}
            </span>
            <span className={cMono}>{hostUrl(devInt.url)}</span>
          </div>
          <div className={cActs}>
            <CopyButton
              key={provider.id}
              code={devInt.userCode}
              flowId={flowId}
              interactionId={devInt.id}
              open={effOpen}
            />
            {extBtn(devInt.url, <T>Open verification page</T>)}
            {cancelBtn}
          </div>
        </div>
      );
    }
    if (active && flow) {
      return (
        <div className={cStack} data-testid={`provider-oauth-waiting-${provider.id}`}>
          <div className={cRow}>
            <span className="inline-flex items-center gap-1.5 text-(length:--ex-text-caption) font-medium text-(--ex-text)">
              <CircleNotch size={13} weight="regular" motion="spin" aria-hidden="true" />
              <span>{flow.message?.trim() || phaseLabel[flow.phase]}</span>
            </span>
            <div className={cActs}>
              {authUrl ? extBtn(authUrl, <T>Open authorization page</T>) : null}
              {cancelBtn}
            </div>
          </div>
          {promptInt && auth.onRespondPrompt ? (
            <CodeForm
              value={f.promptVal}
              onValueChange={(promptVal) => patch({ promptVal })}
              ariaLabel={promptInt.fields[0]?.label ?? gt("Authorization code")}
              placeholder={promptInt.fields[0]?.label ?? gt("Paste authorization code")}
              disabled={busy}
              onSubmit={() =>
                flowId &&
                auth.onRespondPrompt &&
                submitCode("promptVal", gt("Unable to submit authorization code."), (v) =>
                  auth.onRespondPrompt!(provider.id, flowId, promptInt.id, v),
                )
              }
            />
          ) : flowId && acceptsCb ? (
            <>
              <PlainBtn aria-expanded={f.cbOpen} onClick={() => patch({ cbOpen: !f.cbOpen })}>
                <DisclosureCaret open={f.cbOpen} />
                <span>
                  <T>Paste callback URL or code</T>
                </span>
              </PlainBtn>
              <RevealDisclosure open={f.cbOpen}>
                <CodeForm
                  value={f.cbUrl}
                  onValueChange={(cbUrl) => patch({ cbUrl })}
                  ariaLabel={gt("OAuth callback URL or code")}
                  placeholder={gt("http://localhost:54545/callback?code=...")}
                  disabled={busy}
                  onSubmit={() =>
                    submitCode(
                      "cbUrl",
                      gt("Unable to complete sign-in."),
                      (v) => auth.onCompleteOAuthCallback(provider.id, flowId, v),
                      () => patch({ cbOpen: false }),
                    )
                  }
                />
              </RevealDisclosure>
            </>
          ) : null}
        </div>
      );
    }
    return (
      <div className={cCard}>
        <span className={cMono}>{method.oauthHostHint ?? provider.name}</span>
        <Button
          size="xs"
          variant={provider.connected ? "secondary" : "default"}
          data-testid={`provider-start-oauth-${provider.id}`}
          disabled={busy}
          onClick={() => (
            patch({ localErr: null, note: null }),
            void auth.onStartOAuth(provider.id, method.methodId)
          )}
        >
          {method.kind === "oauth-device" ? (
            <T>Get device code</T>
          ) : provider.connected ? (
            <T>Re-authenticate</T>
          ) : (
            <T>Sign in with browser</T>
          )}
          <ArrowSquareOut size={13} weight="regular" aria-hidden="true" />
        </Button>
      </div>
    );
  };

  const basicFlds = [
    ...(!provider.customProviderId
      ? ([["providerId", <T key="providerId">Provider ID</T>, gt("e.g. ollama")]] as const)
      : []),
    ["baseUrl", <T key="baseUrl">Base URL</T>, gt("http://127.0.0.1:11434/v1")],
    ["modelId", <T key="modelId">Model ID</T>, gt("qwen2.5-coder:14b")],
  ] as const;
  const advFlds = [
    ["modelName", <T key="modelName">Display name</T>, gt("Optional label"), false],
    ["contextWindow", <T key="contextWindow">Context window</T>, undefined, true],
    ["maxTokens", <T key="maxTokens">Max tokens</T>, undefined, true],
  ] as const;

  const submitEp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCustom) return;
    const vals = buildCustomEndpointCredentialsValues(draft, provider.customProviderId);
    setDraft((c) => ({ ...c, apiKey: "" }));
    patch({ epKeyVis: false });
    void runAuth(
      gt("Unable to save endpoint."),
      true,
      () => auth.onSaveCustomEndpoint(provider.id, method.methodId, vals),
      () => patch({ note: gt("Endpoint saved") }),
    );
  };

  const switchRow = (
    lbl: ReactNode,
    ariaLbl: string,
    chk: boolean,
    onChange: (v: boolean) => void,
  ) => (
    <div className={`${cRow} mt-2.5`}>
      <span className={cLbl}>{lbl}</span>
      <Switch size="sm" checked={chk} aria-label={ariaLbl} onCheckedChange={onChange} />
    </div>
  );

  const renderCustom = () => (
    <form className="flex min-w-0 flex-col gap-2" onSubmit={submitEp}>
      {!provider.customProviderId ? (
        <PillGroup
          ariaLabel={gt("Endpoint presets")}
          layoutId={`provider-preset-pill-${provider.id}`}
          value={draft.presetId}
          transition={pillT}
          items={CUSTOM_ENDPOINT_PRESETS.map((i) => ({
            id: i.id,
            testId: `endpoint-preset-${i.id}`,
            label: (
              <>
                {i.markId ? <ProviderMark id={i.markId} size={13} /> : null}
                <span>{i.id === "custom" ? gt("Custom") : i.label}</span>
              </>
            ),
          }))}
          onSelect={(id) => {
            const p = CUSTOM_ENDPOINT_PRESETS.find((x) => x.id === id);
            if (p)
              patchDraft({
                ...presetToEndpointDraft(p),
                apiKey: draft.apiKey,
                supportsImages: undefined,
              });
          }}
        />
      ) : null}
      <div className="rounded-(--ex-radius-card) bg-(--ex-surface) p-3 shadow-(--ex-card-ring-shadow)">
        <div data-slot="provider-custom-grid">
          {basicFlds.map(([k, lbl, ph]) => (
            <SetupField key={k} label={lbl}>
              <Input
                {...MONO}
                value={draft[k]}
                placeholder={ph}
                onValueChange={(next) =>
                  patchDraft({
                    [k]: next,
                    ...(k === "modelId" &&
                    preset &&
                    draft.modelId.trim() === preset.modelId &&
                    draft.modelName.trim() === preset.modelName &&
                    next.trim() !== preset.modelId
                      ? { modelName: "" }
                      : {}),
                  })
                }
              />
            </SetupField>
          ))}
          <SetupField label={<T>API key (optional)</T>}>
            <SecretInput
              value={draft.apiKey}
              visible={f.epKeyVis}
              placeholder={gt("Optional for local endpoints")}
              onValueChange={(apiKey) => patchDraft({ apiKey })}
              onToggleVisible={() => patch({ epKeyVis: !f.epKeyVis })}
            />
          </SetupField>
        </div>
        <div className="mt-2.5">
          <PlainBtn aria-expanded={advOpen} onClick={() => setAdvOpen((c) => !c)}>
            <DisclosureCaret open={advOpen} />
            <span>
              <T>Advanced options</T>
            </span>
          </PlainBtn>
        </div>
        <RevealDisclosure open={advOpen}>
          <div className="pt-2">
            <div data-slot="provider-advanced-grid">
              {advFlds.map(([k, lbl, ph, mono]) => (
                <SetupField key={k} label={lbl}>
                  <Input
                    size="compact"
                    font={mono ? "mono" : "default"}
                    {...(mono ? { autoComplete: "off", spellCheck: false } : {})}
                    value={draft[k]}
                    placeholder={ph}
                    onValueChange={(v) => patchDraft({ [k]: v })}
                  />
                </SetupField>
              ))}
            </div>
            {switchRow(
              <T>Extended reasoning</T>,
              gt("Extended reasoning"),
              draft.reasoning,
              (reasoning) => patchDraft({ reasoning }),
            )}
            {switchRow(
              <T>Image input</T>,
              gt("Image input"),
              draft.supportsImages === true,
              (supportsImages) => patchDraft({ supportsImages }),
            )}
          </div>
        </RevealDisclosure>
      </div>
      <div className={`${cRow} mt-2.5`}>
        <span className="text-(length:--ex-text-caption) whitespace-nowrap text-(--ex-text-muted)">
          {f.note ?? (
            <T>
              OpenAI-compatible <Var>/v1</Var> endpoint
            </T>
          )}
        </span>
        <Button
          type="submit"
          size="xs"
          variant={canCustom ? "default" : "secondary"}
          data-testid="save-custom-endpoint-button"
          disabled={!canCustom || busy}
        >
          <T>Save endpoint</T>
        </Button>
      </div>
    </form>
  );

  return (
    <div className="py-0.5" data-testid={`provider-inline-tray-${provider.id}`}>
      {provider.connected || provider.removableMethodIds.length > 0 ? (
        <div className={`${cRow} mb-2 px-1`}>
          <span className={cMono}>{meta.length > 0 ? meta.join(" · ") : <T>Connected</T>}</span>
          {provider.removableMethodIds.length > 0 ? (
            f.confirmOff ? (
              <div className={cActs}>
                <span className="text-(length:--ex-text-caption) whitespace-nowrap text-(--ex-text-muted)">
                  <T>Confirm disconnect?</T>
                </span>
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={busy}
                  onClick={() =>
                    void runAuth(
                      gt("Unable to disconnect provider."),
                      true,
                      () => auth.onRemoveAuth(provider.id, provider.removableMethodIds),
                      () => {
                        setF({ ...INIT });
                        setDraft((c) => (c.apiKey ? { ...c, apiKey: "" } : c));
                      },
                    )
                  }
                >
                  <T>Disconnect</T>
                </Button>
                <PlainBtn disabled={busy} onClick={() => patch({ confirmOff: false })}>
                  <T>Cancel</T>
                </PlainBtn>
              </div>
            ) : (
              <PlainBtn danger disabled={busy} onClick={() => patch({ confirmOff: true })}>
                <T>Disconnect</T>
              </PlainBtn>
            )
          ) : null}
        </div>
      ) : null}

      {provider.methods.length > 1 ? (
        <PillGroup
          ariaLabel={gt("Authentication method")}
          layoutId={`provider-method-pill-${provider.id}`}
          value={method.methodId}
          transition={pillT}
          items={provider.methods.map((m) => ({
            id: m.methodId,
            label: m.label ?? methodLabel[m.kind],
            testId: `provider-method-${provider.id}-${m.kind}`,
            disabled: active && method.methodId !== m.methodId,
          }))}
          onSelect={(id) => {
            setSelId(id);
            patch({ localErr: null, note: null, confirmOff: false });
          }}
        />
      ) : null}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={method.methodId}
          initial={rm ? false : { opacity: 0, y: 3 }}
          animate={{ opacity: 1, y: 0 }}
          exit={rm ? { opacity: 0 } : { opacity: 0, y: -2 }}
          transition={tabT}
        >
          {method.kind === "oauth-browser" || method.kind === "oauth-device" ? renderOAuth() : null}
          {method.kind === "api-key" ? (
            <form
              className="flex w-full min-w-0 flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!canKey) return;
                const vals = buildApiKeyCredentialsValues(
                  f.apiKey.trim(),
                  method.needsProviderIdInput ? f.otherId.trim() : undefined,
                );
                patch({ apiKey: "", keyVis: false });
                void runAuth(
                  gt("Unable to save API key."),
                  true,
                  () => auth.onSaveApiKey(provider.id, method.methodId, vals),
                  () => patch({ otherId: "", note: gt("Saved") }),
                );
              }}
            >
              {method.needsProviderIdInput ? (
                <SetupField label={<T>Provider ID</T>}>
                  <Input
                    {...MONO}
                    value={f.otherId}
                    onValueChange={(otherId) => patch({ otherId })}
                    placeholder={gt("e.g. moonshotai")}
                  />
                </SetupField>
              ) : null}
              <div className={`${cCard} flex-nowrap px-2.25 py-2`}>
                <SecretInput
                  value={f.apiKey}
                  visible={f.keyVis}
                  ariaLabel={gt("{name} API key", { name: provider.name })}
                  placeholder={method.keyPlaceholder ?? gt("Enter API key")}
                  onValueChange={(apiKey) => patch({ apiKey })}
                  onToggleVisible={() => patch({ keyVis: !f.keyVis })}
                />
                <Button
                  type="submit"
                  size="xs"
                  variant={canKey ? "default" : "secondary"}
                  disabled={!canKey || busy}
                >
                  <T>Save</T>
                </Button>
              </div>
            </form>
          ) : null}
          {method.kind === "custom-endpoint" ? renderCustom() : null}
        </motion.div>
      </AnimatePresence>

      {f.note && method.kind !== "custom-endpoint" ? (
        <div
          role="status"
          className="mt-2 inline-flex items-center gap-1.5 px-1 text-(length:--ex-text-caption) font-medium text-(--ex-diff-add-fg)"
        >
          <Check size={12} weight="regular" aria-hidden="true" />
          <span>{f.note}</span>
        </div>
      ) : null}
      {err ? (
        <div role="alert" className={cErr}>
          {err}
        </div>
      ) : null}
    </div>
  );
}
