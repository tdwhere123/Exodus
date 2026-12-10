import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import {
  PI_DRIVER_KIND,
  ProviderSetupError,
  type ProviderAuthState,
} from "@exodus/contracts/execution";
import type { ClientSettings, ServerProvider, ServerSettings } from "@exodus/contracts/host";
import type { EnvironmentId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { serverEnvironment } from "~/environments/server";
import { isWebUrl } from "~/host/desktop/webUrl";
import { ensureLocalApi } from "~/host/localApi";
import type { MessageResolver } from "~/i18n/messages";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import {
  buildUpstreamProviderAuthItems,
  type ProviderAuthActions,
  type ProviderAuthActiveFlow,
} from "../../providers/providerAuthModel";
import { readCustomModelsFromInstance } from "../settingsProjection";

type FlowOwner = {
  readonly scope: string;
  readonly providerId: string;
  readonly methodId: string;
  readonly flowId: string | null;
};

const QUIET = { reportFailure: false, reportDefect: false };
const isProviderSetupError = Schema.is(ProviderSetupError);

export const resolvePrimaryPiProvider = (
  providers: ReadonlyArray<ServerProvider>,
): ServerProvider | null =>
  providers.find((p) => p.driver === PI_DRIVER_KIND || p.instanceId === "pi") ??
  providers[0] ??
  null;

export function safeProviderAuthError(
  failure: unknown,
  fallback: string,
  secrets: ReadonlyArray<string> = [],
): string {
  if (!isProviderSetupError(failure)) return fallback;
  const raw = failure.detail.trim();
  if (
    !raw ||
    secrets.some((s) => s.trim() && raw.includes(s.trim())) ||
    /https?:\/\/|\bBearer\s+(?!\[REDACTED\])\S|\b(?:sk-|gh[pousr]_|AIza)[\w.-]{6,}/i.test(raw)
  )
    return fallback;
  return raw.replace(/\s+/g, " ").slice(0, 300);
}

const authUrl = (s: ProviderAuthState): string | null =>
  s.authorizationUrl ?? (s.interaction?.type === "browser" ? s.interaction.url : null);

export function projectProviderAuthFlow(
  scope: string | null,
  owner: FlowOwner | null,
  auth: ProviderAuthState | null,
): ProviderAuthActiveFlow | null {
  if (scope === null || owner?.scope !== scope || !owner.flowId || auth?.flowId !== owner.flowId)
    return null;
  return {
    providerId: owner.providerId,
    methodId: owner.methodId,
    phase: auth.phase,
    flowId: auth.flowId,
    authorizationUrl: authUrl(auth),
    expiresAt: auth.expiresAt,
    message: null,
    interaction: auth.interaction ?? null,
  };
}

const unwrap = <A>(res: AtomCommandResult<A, unknown>): A => {
  if (res._tag === "Failure") throw Cause.squash(res.cause);
  return res.value;
};

function projectProviderDirectory(
  provider: ServerProvider,
  authState: Pick<ProviderAuthState, "catalogStatus" | "methods" | "phase"> | null,
  serverSettings: Partial<ServerSettings> | null | undefined,
  clientSettings: Partial<ClientSettings> | null | undefined,
  translate: MessageResolver,
) {
  // Pi's settings-only custom models carry their upstream identity in the qualified slug.
  const models = provider.models.map((m) => {
    const sep = m.slug.indexOf("/");
    return m.isCustom && !m.subProvider && sep > 0
      ? { ...m, subProvider: m.slug.slice(0, sep) }
      : m;
  });
  const slugs = new Set(models.map((m) => m.slug));
  for (const m of readCustomModelsFromInstance(serverSettings, provider.instanceId)) {
    const sep = m.slug.indexOf("/");
    if (sep < 1 || slugs.has(m.slug)) continue;
    slugs.add(m.slug);
    models.push({ ...m, subProvider: m.slug.slice(0, sep), isCustom: true, capabilities: null });
  }
  return buildUpstreamProviderAuthItems({
    serverProvider: { ...provider, models },
    authState,
    hiddenModelSlugs: clientSettings?.providerModelPreferences?.[provider.instanceId]?.hiddenModels,
    favoriteModelSlugs: (clientSettings?.favorites ?? [])
      .filter((f) => f.provider === provider.instanceId)
      .map((f) => f.model),
    translate,
  });
}

type ScopeTarget = { scope: string; envId: EnvironmentId; instId: ProviderInstanceId };

export function useProviderAuthController(opts: {
  readonly environmentId: EnvironmentId | null;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly serverSettings?: Partial<ServerSettings> | null | undefined;
  readonly clientSettings?: Partial<ClientSettings> | null | undefined;
  readonly onSaved?: (() => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
}) {
  const { environmentId, serverProviders, serverSettings, clientSettings, onSaved, onError } = opts;
  const gt = useGT();
  const translate = useMessages();
  const pi = resolvePrimaryPiProvider(serverProviders);
  const instanceId = pi?.instanceId;
  const scope = environmentId && instanceId ? JSON.stringify([environmentId, instanceId]) : null;
  const refreshScope = scope ?? JSON.stringify([environmentId, null]);
  const canAuth = Boolean(scope && pi?.setup?.canAuthenticate);
  const authQuery = useEnvironmentQuery(
    environmentId && instanceId && canAuth
      ? serverEnvironment.providerAuthState({ environmentId, input: { instanceId } })
      : null,
  );
  const authState = authQuery.data;
  const catalogDown = authState?.catalogStatus === "unavailable" || authQuery.failure !== null;

  const startAuth = useAtomCommand(serverEnvironment.startProviderAuth, QUIET);
  const respondAuth = useAtomCommand(serverEnvironment.respondProviderAuth, QUIET);
  const completeAuth = useAtomCommand(serverEnvironment.completeProviderAuth, QUIET);
  const cancelAuth = useAtomCommand(serverEnvironment.cancelProviderAuth, QUIET);
  const removeMethod = useAtomCommand(serverEnvironment.removeProviderAuthMethod, QUIET);
  const logoutAuth = useAtomCommand(serverEnvironment.logoutProviderAuth, QUIET);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, QUIET);

  const [flowOwner, setFlowOwner] = useState<FlowOwner | null>(null);
  const [cmdState, setCmdState] = useState({
    scope: null as string | null,
    busy: false,
    error: null as string | null,
  });
  const [refreshState, setRefreshState] = useState<{
    scope: string;
    refreshing: boolean;
    error: string | null;
  } | null>(null);

  const activeCmd = useRef<{ scope: string } | null>(null);
  const activeRefresh = useRef<{ scope: string; promise: Promise<boolean> } | null>(null);
  const lastObs = useRef<{ scope: string; state: ProviderAuthState } | null>(null);
  const pendingObs = useRef<{ scope: string; flowId: string | null } | null>(null);
  const pendingReceipt = useRef<{ scope: string; flowId: string | null } | null>(null);

  const isScope = useStableCallback((t: string | null) => scope === t);
  const isRefScope = useStableCallback((t: string) => refreshScope === t);
  const busy = cmdState.scope === scope && cmdState.busy;
  const error = cmdState.scope === scope ? cmdState.error : null;
  const activeFlow = projectProviderAuthFlow(scope, flowOwner, authState);

  const reportError = (target: string | null, message: string) => {
    if (!isScope(target)) return;
    setCmdState((c) => ({ scope: target, busy: c.scope === target && c.busy, error: message }));
    onError?.(message);
  };

  const refreshCatalog = async (
    envId: EnvironmentId,
    instId: ProviderInstanceId | undefined,
    targetScope: string,
    refreshModels: boolean,
  ) => {
    if (activeRefresh.current?.scope === targetScope) return activeRefresh.current.promise;
    const item = {
      scope: targetScope,
      promise: refreshProviders({
        environmentId: envId,
        input: instId === undefined ? {} : { instanceId: instId, refreshModels },
      }).then(
        (r) => r._tag === "Success",
        () => false,
      ),
    };
    activeRefresh.current = item;
    setRefreshState({ scope: targetScope, refreshing: true, error: null });
    const ok = await item.promise;
    if (activeRefresh.current === item) {
      activeRefresh.current = null;
      const msg = ok ? null : gt("Could not recheck providers. Try refreshing again.");
      setRefreshState({ scope: targetScope, refreshing: false, error: msg });
      if (msg && isRefScope(targetScope)) onError?.(msg);
    }
    return ok;
  };

  const finishAuth = async (t: ScopeTarget, refreshModels = true) => {
    if (activeRefresh.current?.scope === t.scope) await activeRefresh.current.promise;
    if (
      isScope(t.scope) &&
      (await refreshCatalog(t.envId, t.instId, t.scope, refreshModels)) &&
      isScope(t.scope)
    )
      onSaved?.();
  };

  const observeAuth = useEffectEvent(
    (nextScope: string | null, next: ProviderAuthState | null | undefined, isBusy: boolean) => {
      if (lastObs.current?.scope !== nextScope) lastObs.current = null;
      if (pendingObs.current?.scope !== nextScope) pendingObs.current = null;
      if (pendingReceipt.current?.scope !== nextScope) pendingReceipt.current = null;
      if (!nextScope || !environmentId || !instanceId) return;
      const prev = lastObs.current?.state;
      if (next && next !== prev) {
        lastObs.current = { scope: nextScope, state: next };
        if (next.phase === "succeeded")
          pendingObs.current = { scope: nextScope, flowId: next.flowId ?? prev?.flowId ?? null };
        else if (
          next.phase === "failed" &&
          !isBusy &&
          error === null &&
          prev?.flowId &&
          prev.flowId === flowOwner?.flowId
        )
          reportError(nextScope, gt("Provider sign-in failed. Try again."));
      }
      const settlement = pendingObs.current;
      if (!settlement || isBusy) return;
      pendingObs.current = null;
      const receipt = pendingReceipt.current;
      pendingReceipt.current = null;
      if (
        receipt &&
        (settlement.flowId === null ||
          receipt.flowId === null ||
          receipt.flowId === settlement.flowId)
      )
        return;
      void finishAuth({ envId: environmentId, instId: instanceId, scope: nextScope });
    },
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Refresh the host catalog when a background OAuth flow settles through the subscription.
  useEffect(() => {
    observeAuth(scope, authState, busy);
  }, [scope, authState, busy]);

  const openUrl = async (url: string) => {
    const failed = gt("Could not open the provider sign-in page.");
    if (!isWebUrl(url)) return reportError(scope, failed);
    try {
      await ensureLocalApi().shell.openExternal(url);
    } catch {
      reportError(scope, failed);
    }
  };

  const runAction = async (
    run: (t: ScopeTarget) => Promise<void>,
    failCopy: string,
    secrets?: ReadonlyArray<string>,
  ) => {
    if (!environmentId || !instanceId || !scope || !canAuth) {
      const msg = gt("Provider authentication is unavailable on this host.");
      reportError(scope, msg);
      return { ok: false, error: msg };
    }
    if (activeCmd.current?.scope === scope)
      return { ok: false, error: gt("A provider action is already in progress.") };
    const token = { scope };
    activeCmd.current = token;
    setCmdState({ scope, busy: true, error: null });
    let outcome: { ok: boolean; error?: string };
    try {
      await run({ scope, envId: environmentId, instId: instanceId });
      outcome = { ok: true };
    } catch (failure) {
      const msg = safeProviderAuthError(failure, failCopy, secrets);
      reportError(scope, msg);
      outcome = { ok: false, error: msg };
    }
    if (activeCmd.current === token) {
      activeCmd.current = null;
      setCmdState((c) => (c.scope === scope ? { ...c, busy: false } : c));
    }
    return outcome;
  };

  const acceptReceipt = async (t: ScopeTarget, state: ProviderAuthState, flowId: string | null) => {
    if (state.phase === "failed" || state.phase === "cancelled") throw new Error();
    if (state.phase !== "succeeded") return;
    if (isScope(t.scope)) pendingReceipt.current = { scope: t.scope, flowId };
    await finishAuth(t);
  };

  const onFlowCmd = async (
    pid: string,
    fid: string,
    failCopy: string,
    exec: (t: ScopeTarget) => Promise<AtomCommandResult<ProviderAuthState, unknown>>,
    secrets?: ReadonlyArray<string>,
  ) => {
    if (activeFlow?.providerId === pid && activeFlow.flowId === fid)
      await runAction(async (t) => acceptReceipt(t, unwrap(await exec(t)), fid), failCopy, secrets);
  };

  const call = <I>(
    t: ScopeTarget,
    fn: (arg: {
      environmentId: EnvironmentId;
      input: I & { instanceId: ProviderInstanceId };
    }) => Promise<AtomCommandResult<ProviderAuthState, unknown>>,
    input: I,
  ) => fn({ environmentId: t.envId, input: { instanceId: t.instId, ...input } }).then(unwrap);

  const saveCreds: ProviderAuthActions["onSaveApiKey"] = (_pid, methodId, values) =>
    runAction(
      async (t) => {
        pendingReceipt.current = null;
        const started = await call(t, startAuth, { methodId });
        if (!started.flowId || started.interaction?.type !== "credentials") throw new Error();
        const saved = await call(t, respondAuth, {
          flowId: started.flowId,
          interactionId: started.interaction.id,
          response: { type: "credentials" as const, values },
        });
        if (saved.phase !== "succeeded") throw new Error();
        await acceptReceipt(t, saved, started.flowId);
      },
      gt("Could not save provider credentials."),
      values.apiKey ? [values.apiKey] : [],
    );

  const providerAuth: ProviderAuthActions = {
    busy,
    error,
    catalogUnavailable: catalogDown,
    activeFlow,
    onStartOAuth: (providerId, methodId) =>
      void runAction(async (t) => {
        pendingReceipt.current = null;
        const owner = { scope: t.scope, providerId, methodId, flowId: null };
        setFlowOwner(owner);
        const state = await call(t, startAuth, { methodId });
        if (isScope(t.scope)) {
          setFlowOwner((cur) => (cur === owner ? { ...owner, flowId: state.flowId } : cur));
          const url = authUrl(state);
          if (url) void openUrl(url);
        }
        await acceptReceipt(t, state, state.flowId);
      }, gt("Could not start provider sign-in.")),
    onCompleteOAuthCallback: (pid, flowId, callbackUrl) =>
      onFlowCmd(
        pid,
        flowId,
        gt("Could not complete provider sign-in."),
        (t) =>
          completeAuth({
            environmentId: t.envId,
            input: { instanceId: t.instId, flowId, callbackUrl },
          }),
        [callbackUrl],
      ),
    onRespondPrompt: (pid, flowId, interactionId, value) =>
      onFlowCmd(
        pid,
        flowId,
        gt("Could not submit the provider authorization code."),
        (t) =>
          respondAuth({
            environmentId: t.envId,
            input: {
              instanceId: t.instId,
              flowId,
              interactionId,
              response: { type: "credentials", values: { value } },
            },
          }),
        [value],
      ),
    onCancelFlow: (pid, flowId) => {
      if (activeFlow?.providerId === pid && activeFlow.flowId === flowId) {
        void runAction(async (t) => {
          unwrap(
            await cancelAuth({ environmentId: t.envId, input: { instanceId: t.instId, flowId } }),
          );
          setFlowOwner((o) => (o?.scope === t.scope && o.flowId === flowId ? null : o));
        }, gt("Could not cancel provider sign-in."));
      }
    },
    onSaveApiKey: saveCreds,
    onSaveCustomEndpoint: saveCreds,
    onRemoveAuth: (_pid, methodIds) =>
      runAction(async (t) => {
        if (methodIds.length === 0)
          unwrap(await logoutAuth({ environmentId: t.envId, input: { instanceId: t.instId } }));
        else
          for (const methodId of methodIds)
            unwrap(
              await removeMethod({
                environmentId: t.envId,
                input: { instanceId: t.instId, methodId },
              }),
            );
        await finishAuth(t, false);
      }, gt("Could not disconnect the provider.")),
    onOpenExternalUrl: (url) => void openUrl(url),
  };

  return {
    providerDirectory: pi
      ? projectProviderDirectory(
          pi,
          catalogDown ? { catalogStatus: "unavailable", phase: "idle" } : authState,
          serverSettings,
          clientSettings,
          translate,
        )
      : [],
    providerAuth: canAuth ? providerAuth : undefined,
    refreshing: refreshState?.scope === refreshScope && refreshState.refreshing,
    refreshError: refreshState?.scope === refreshScope ? refreshState.error : null,
    onRefreshProviders: () => {
      if (canAuth) authQuery.refresh();
      if (environmentId) void refreshCatalog(environmentId, instanceId, refreshScope, true);
    },
  };
}
