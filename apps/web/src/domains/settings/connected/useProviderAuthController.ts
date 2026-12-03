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
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isWebUrl } from "~/host/desktop/webUrl";
import { ensureLocalApi } from "~/host/localApi";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import {
  buildUpstreamProviderAuthItems,
  type ProviderAuthActions,
  type ProviderAuthActiveFlow,
} from "../providers/providerAuthModel";
import { readCustomModelsFromInstance } from "./settingsProjection";

interface ProviderAuthControllerOptions {
  readonly environmentId: EnvironmentId | null;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly serverSettings?: Partial<ServerSettings> | null | undefined;
  readonly clientSettings?: Partial<ClientSettings> | null | undefined;
  readonly onSaved?: (() => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
}

interface AuthTarget {
  readonly scope: string;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}

interface FlowOwner {
  readonly scope: string;
  readonly providerId: string;
  readonly methodId: string;
  readonly flowId: string | null;
}

interface AuthObservation {
  readonly scope: string;
  readonly phase: ProviderAuthState["phase"];
  readonly flowId: string | null;
}

const QUIET_AUTH_COMMAND = { reportFailure: false, reportDefect: false };

export function resolvePrimaryPiProvider(
  providers: ReadonlyArray<ServerProvider>,
): ServerProvider | null {
  return (
    providers.find(
      (provider) => provider.driver === PI_DRIVER_KIND || provider.instanceId === "pi",
    ) ??
    providers[0] ??
    null
  );
}

const isProviderSetupError = Schema.is(ProviderSetupError);

export function safeProviderAuthError(
  failure: unknown,
  fallback: string,
  submittedSecrets: ReadonlyArray<string> = [],
): string {
  if (!isProviderSetupError(failure)) return fallback;
  const rawDetail = failure.detail.trim();
  if (
    !rawDetail ||
    submittedSecrets.some((secret) => secret.trim() && rawDetail.includes(secret.trim())) ||
    /https?:\/\/|\bBearer\s+(?!\[REDACTED\])\S|\b(?:sk-|gh[pousr]_|AIza)[\w.-]{6,}/i.test(rawDetail)
  ) {
    return fallback;
  }
  return rawDetail.replace(/\s+/g, " ").slice(0, 300);
}

function authorizationUrl(state: ProviderAuthState): string | null {
  return (
    state.authorizationUrl ?? (state.interaction?.type === "browser" ? state.interaction.url : null)
  );
}

export function projectProviderAuthFlow(
  scope: string | null,
  owner: FlowOwner | null,
  authState: ProviderAuthState | null,
): ProviderAuthActiveFlow | null {
  if (
    scope === null ||
    owner?.scope !== scope ||
    !owner.flowId ||
    authState?.flowId !== owner.flowId
  ) {
    return null;
  }
  return {
    providerId: owner.providerId,
    methodId: owner.methodId,
    phase: authState.phase,
    flowId: authState.flowId,
    authorizationUrl: authorizationUrl(authState),
    expiresAt: authState.expiresAt,
    message: null,
    interaction: authState.interaction ?? null,
  };
}

function authResultValue<A>(result: AtomCommandResult<A, unknown>): A {
  if (result._tag === "Failure") throw Cause.squash(result.cause);
  return result.value;
}

function projectProviderDirectory(
  provider: ServerProvider,
  authState: ProviderAuthState | null,
  serverSettings: ProviderAuthControllerOptions["serverSettings"],
  clientSettings: ProviderAuthControllerOptions["clientSettings"],
) {
  // Pi's settings-only custom models carry their upstream identity in the qualified slug.
  const models = provider.models.map((model) => {
    const separator = model.slug.indexOf("/");
    return model.isCustom && !model.subProvider && separator > 0
      ? { ...model, subProvider: model.slug.slice(0, separator) }
      : model;
  });
  const catalogSlugs = new Set(models.map((model) => model.slug));
  for (const model of readCustomModelsFromInstance(serverSettings, provider.instanceId)) {
    const separator = model.slug.indexOf("/");
    if (separator < 1 || catalogSlugs.has(model.slug)) continue;
    catalogSlugs.add(model.slug);
    models.push({
      ...model,
      subProvider: model.slug.slice(0, separator),
      isCustom: true,
      capabilities: null,
    });
  }
  return buildUpstreamProviderAuthItems({
    serverProvider: { ...provider, models },
    authState,
    hiddenModelSlugs: clientSettings?.providerModelPreferences?.[provider.instanceId]?.hiddenModels,
    favoriteModelSlugs: (clientSettings?.favorites ?? [])
      .filter((favorite) => favorite.provider === provider.instanceId)
      .map((favorite) => favorite.model),
  });
}

export function useProviderAuthController({
  environmentId,
  serverProviders,
  serverSettings,
  clientSettings,
  onSaved,
  onError,
}: ProviderAuthControllerOptions) {
  const gt = useGT();
  const piProvider = resolvePrimaryPiProvider(serverProviders);
  const instanceId = piProvider?.instanceId;
  const scope = environmentId && instanceId ? JSON.stringify([environmentId, instanceId]) : null;
  const canAuthenticate = Boolean(scope && piProvider?.setup?.canAuthenticate);
  const { data: authState } = useEnvironmentQuery(
    environmentId && instanceId && canAuthenticate
      ? serverEnvironment.providerAuthState({ environmentId, input: { instanceId } })
      : null,
  );
  const startAuth = useAtomCommand(serverEnvironment.startProviderAuth, QUIET_AUTH_COMMAND);
  const respondAuth = useAtomCommand(serverEnvironment.respondProviderAuth, QUIET_AUTH_COMMAND);
  const completeAuth = useAtomCommand(serverEnvironment.completeProviderAuth, QUIET_AUTH_COMMAND);
  const cancelAuth = useAtomCommand(serverEnvironment.cancelProviderAuth, QUIET_AUTH_COMMAND);
  const removeAuthMethod = useAtomCommand(
    serverEnvironment.removeProviderAuthMethod,
    QUIET_AUTH_COMMAND,
  );
  const logoutAuth = useAtomCommand(serverEnvironment.logoutProviderAuth, QUIET_AUTH_COMMAND);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, QUIET_AUTH_COMMAND);

  const [activeFlowOwner, setActiveFlowOwner] = useState<FlowOwner | null>(null);
  const [commandState, setCommandState] = useState<{
    readonly scope: string | null;
    readonly busy: boolean;
    readonly error: string | null;
  }>({ scope: null, busy: false, error: null });
  const activeCommand = useRef<{ readonly scope: string } | null>(null);
  const lastObservation = useRef<AuthObservation | null>(null);
  const pendingSuccessReceipt = useRef<Pick<AuthObservation, "scope" | "flowId"> | null>(null);
  const isCurrentScope = useStableCallback((target: string | null) => scope === target);
  const busy = commandState.scope === scope && commandState.busy;
  const error = commandState.scope === scope ? commandState.error : null;
  const activeFlow = projectProviderAuthFlow(scope, activeFlowOwner, authState);

  const reportError = (target: string | null, message: string) => {
    if (!isCurrentScope(target)) return;
    setCommandState((current) => ({
      scope: target,
      busy: current.scope === target && current.busy,
      error: message,
    }));
    onError?.(message);
  };

  const refreshCatalog = async (targetEnvironment: EnvironmentId, targetScope: string | null) => {
    try {
      authResultValue(await refreshProviders({ environmentId: targetEnvironment, input: {} }));
      return true;
    } catch {
      reportError(targetScope, gt("Could not recheck providers. Try refreshing again."));
      return false;
    }
  };

  const finishAuth = async (targetEnvironment: EnvironmentId, targetScope: string) => {
    if ((await refreshCatalog(targetEnvironment, targetScope)) && isCurrentScope(targetScope)) {
      onSaved?.();
    }
  };

  const observeAuth = useEffectEvent(
    (
      nextScope: string | null,
      nextAuthState: ProviderAuthState | null | undefined,
      isBusy: boolean,
    ) => {
      const previous = lastObservation.current;
      if (previous && previous.scope !== nextScope) lastObservation.current = null;
      if (!nextScope || !environmentId || !nextAuthState) return;
      // Let a local command process its receipt before the subscription handles the same settlement.
      if (nextAuthState.phase === "succeeded" && isBusy) return;
      lastObservation.current = {
        scope: nextScope,
        phase: nextAuthState.phase,
        flowId: nextAuthState.flowId,
      };
      const receipt = pendingSuccessReceipt.current;
      if (
        nextAuthState.flowId &&
        receipt?.scope === nextScope &&
        receipt.flowId !== nextAuthState.flowId
      ) {
        pendingSuccessReceipt.current = null;
      }
      if (previous?.scope !== nextScope) return;
      if (
        nextAuthState.phase === "failed" &&
        !isBusy &&
        error === null &&
        previous.flowId &&
        previous.flowId === activeFlowOwner?.flowId
      ) {
        reportError(nextScope, gt("Provider sign-in failed. Try again."));
      }
      if (nextAuthState.phase !== "succeeded" || previous.phase === "succeeded") return;
      // Pi clears flowId on success. Recover it from the preceding live flow, when available.
      const flowId = nextAuthState.flowId ?? previous.flowId;
      if (receipt?.scope === nextScope && (flowId === null || receipt.flowId === flowId)) {
        pendingSuccessReceipt.current = null;
        return;
      }
      void finishAuth(environmentId, nextScope);
    },
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Refresh the host catalog when a background OAuth flow settles through the subscription.
  useEffect(() => {
    observeAuth(scope, authState, busy);
  }, [scope, authState, busy]);

  const openExternalUrl = async (url: string) => {
    if (!isWebUrl(url)) {
      reportError(scope, gt("Could not open the provider sign-in page."));
      return;
    }
    try {
      await ensureLocalApi().shell.openExternal(url);
    } catch {
      reportError(scope, gt("Could not open the provider sign-in page."));
    }
  };

  const runAction = async (
    run: (target: AuthTarget) => Promise<void>,
    failureCopy: string,
    submittedSecrets?: ReadonlyArray<string>,
  ) => {
    if (!environmentId || !instanceId || !scope || !canAuthenticate) {
      const message = gt("Provider authentication is unavailable on this host.");
      reportError(scope, message);
      return { ok: false, error: message };
    }
    if (activeCommand.current?.scope === scope) {
      return { ok: false, error: gt("A provider action is already in progress.") };
    }
    const command = { scope };
    activeCommand.current = command;
    setCommandState({ scope, busy: true, error: null });
    let outcome: { readonly ok: boolean; readonly error?: string | undefined };
    try {
      await run({ environmentId, instanceId, scope });
      outcome = { ok: true };
    } catch (failure) {
      const message = safeProviderAuthError(failure, failureCopy, submittedSecrets);
      reportError(scope, message);
      outcome = { ok: false, error: message };
    }
    if (activeCommand.current === command) {
      activeCommand.current = null;
      setCommandState((current) =>
        current.scope === scope ? { ...current, busy: false } : current,
      );
    }
    return outcome;
  };

  const acceptAuthReceipt = async (
    target: AuthTarget,
    state: ProviderAuthState,
    flowId: string | null,
  ) => {
    if (state.phase === "failed" || state.phase === "cancelled") throw new Error();
    if (state.phase !== "succeeded") return;
    if (isCurrentScope(target.scope)) {
      pendingSuccessReceipt.current = { scope: target.scope, flowId };
    }
    await finishAuth(target.environmentId, target.scope);
  };

  const saveCredentials: ProviderAuthActions["onSaveApiKey"] = (_providerId, methodId, values) =>
    runAction(
      async (target) => {
        const started = authResultValue(
          await startAuth({
            environmentId: target.environmentId,
            input: { instanceId: target.instanceId, methodId },
          }),
        );
        if (!started.flowId || started.interaction?.type !== "credentials") throw new Error();
        const saved = authResultValue(
          await respondAuth({
            environmentId: target.environmentId,
            input: {
              instanceId: target.instanceId,
              flowId: started.flowId,
              interactionId: started.interaction.id,
              response: { type: "credentials", values },
            },
          }),
        );
        if (saved.phase !== "succeeded") throw new Error();
        await acceptAuthReceipt(target, saved, started.flowId);
      },
      gt("Could not save provider credentials."),
      values.apiKey ? [values.apiKey] : [],
    );

  const providerAuth: ProviderAuthActions = {
    busy,
    error,
    activeFlow,
    onStartOAuth: async (providerId, methodId) => {
      await runAction(async (target) => {
        const owner = { scope: target.scope, providerId, methodId, flowId: null };
        setActiveFlowOwner(owner);
        const state = authResultValue(
          await startAuth({
            environmentId: target.environmentId,
            input: { instanceId: target.instanceId, methodId },
          }),
        );
        if (isCurrentScope(target.scope)) {
          setActiveFlowOwner((current) =>
            current === owner ? { ...owner, flowId: state.flowId } : current,
          );
          const url = authorizationUrl(state);
          if (url) void openExternalUrl(url);
        }
        await acceptAuthReceipt(target, state, state.flowId);
      }, gt("Could not start provider sign-in."));
    },
    onCompleteOAuthCallback: async (providerId, flowId, callbackUrl) => {
      if (activeFlow?.providerId !== providerId || activeFlow.flowId !== flowId) return;
      await runAction(
        async (target) => {
          const state = authResultValue(
            await completeAuth({
              environmentId: target.environmentId,
              input: { instanceId: target.instanceId, flowId, callbackUrl },
            }),
          );
          await acceptAuthReceipt(target, state, flowId);
        },
        gt("Could not complete provider sign-in."),
        [callbackUrl],
      );
    },
    onRespondPrompt: async (providerId, flowId, interactionId, value) => {
      if (activeFlow?.providerId !== providerId || activeFlow.flowId !== flowId) return;
      await runAction(
        async (target) => {
          const state = authResultValue(
            await respondAuth({
              environmentId: target.environmentId,
              input: {
                instanceId: target.instanceId,
                flowId,
                interactionId,
                response: { type: "credentials", values: { value } },
              },
            }),
          );
          await acceptAuthReceipt(target, state, flowId);
        },
        gt("Could not submit the provider authorization code."),
        [value],
      );
    },
    onCancelFlow: async (providerId, flowId) => {
      if (activeFlow?.providerId !== providerId || activeFlow.flowId !== flowId) return;
      await runAction(async (target) => {
        authResultValue(
          await cancelAuth({
            environmentId: target.environmentId,
            input: { instanceId: target.instanceId, flowId },
          }),
        );
        setActiveFlowOwner((owner) =>
          owner?.scope === target.scope && owner.flowId === flowId ? null : owner,
        );
      }, gt("Could not cancel provider sign-in."));
    },
    onSaveApiKey: saveCredentials,
    onSaveCustomEndpoint: saveCredentials,
    onRemoveAuth: (_providerId, methodIds) =>
      runAction(async (target) => {
        const { environmentId, instanceId } = target;
        if (methodIds.length === 0) {
          authResultValue(await logoutAuth({ environmentId, input: { instanceId } }));
        } else {
          for (const methodId of methodIds) {
            authResultValue(
              await removeAuthMethod({ environmentId, input: { instanceId, methodId } }),
            );
          }
        }
        await finishAuth(environmentId, target.scope);
      }, gt("Could not disconnect the provider.")),
    onOpenExternalUrl: (url) => void openExternalUrl(url),
  };

  return {
    providerDirectory: piProvider
      ? projectProviderDirectory(piProvider, authState, serverSettings, clientSettings)
      : [],
    providerAuth: canAuthenticate ? providerAuth : undefined,
    onRefreshProviders: () => {
      if (environmentId) void refreshCatalog(environmentId, scope);
    },
  };
}
