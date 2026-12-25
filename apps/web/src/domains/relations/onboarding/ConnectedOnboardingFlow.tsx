import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { selectIsOnboardingRequired } from "@exodus/client-runtime/bot";
import type { ServerProvider } from "@exodus/contracts/host";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { use, useSyncExternalStore } from "react";

import { useProviderAuthController } from "~/domains/settings/connected/useProviderAuthController";
import { getI18nSnapshot, persistGTLocale, subscribeI18n } from "~/i18n/runtime";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  exodusStreams,
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/environments/server";
import { OnboardingFlow } from "./OnboardingFlow";
import type {
  ConnectedOnboardingFlowProps,
  OnboardingCreateBotResult,
  OnboardingFlowProps,
} from "./onboardingTypes";

const IDLE_PROVIDERS_ATOM = Atom.make<ReadonlyArray<ServerProvider> | null>(null).pipe(
  Atom.withLabel("web-onboarding:idle-providers"),
);

export function ConnectedOnboardingFlow({
  environmentId,
  defaultStep,
  onOpenProviderSettings,
  onRestoreBackup,
  onViewArchivedBots,
  onCompleted,
  showWordmark,
  className,
}: ConnectedOnboardingFlowProps) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const { locale } = useSyncExternalStore(subscribeI18n, getI18nSnapshot, getI18nSnapshot);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId === undefined ? primaryEnvironmentId : environmentId;
  const projection = useExodusDomainProjection(targetEnvironmentId, ["bots"]);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const liveProviders = useAtomValue(
    targetEnvironmentId === null
      ? IDLE_PROVIDERS_ATOM
      : serverEnvironment.providersValueAtom(targetEnvironmentId),
  );
  const resolvedProviders = liveProviders ?? EMPTY_SERVER_PROVIDERS;
  const providerController = useProviderAuthController({
    environmentId: targetEnvironmentId,
    serverProviders: resolvedProviders,
  });
  const isRequired = selectIsOnboardingRequired(projection.state);
  const flowStatus =
    projection.status === "error"
      ? "error"
      : targetEnvironmentId === null ||
          projection.status === "idle" ||
          projection.status === "loading"
        ? "loading"
        : "ready";
  const projectionError =
    projection.status === "error"
      ? projection.error instanceof Error
        ? projection.error.message
        : gt("Unable to connect to the local environment.")
      : null;

  const handleCreateBot = async (
    envelope: Parameters<NonNullable<OnboardingFlowProps["onCreateBot"]>>[0],
  ): Promise<OnboardingCreateBotResult> => {
    if (targetEnvironmentId === null) {
      return { ok: false, error: gt("Host environment is not connected.") };
    }
    const result = await dispatchCommand(targetEnvironmentId, envelope);
    if (result._tag === "Failure") {
      const squashed = Cause.squash(result.cause);
      return {
        ok: false,
        error:
          squashed instanceof Error && squashed.message.trim().length > 0
            ? squashed.message
            : gt("Could not reach the host environment."),
      };
    }
    if (result.value.command !== "bot.create") {
      return { ok: false, error: gt("Unexpected command receipt received.") };
    }
    return result.value;
  };

  const handleRetry = () => {
    if (targetEnvironmentId !== null) {
      registry.refresh(
        exodusStreams.domainProjection({ environmentId: targetEnvironmentId, input: {} }),
      );
    }
    void providerController.onRefreshProviders();
  };

  return (
    <OnboardingFlow
      key={targetEnvironmentId}
      locale={locale.startsWith("zh") ? "zh" : "en"}
      onLocaleChange={persistGTLocale}
      status={flowStatus}
      errorMessage={projectionError}
      domainState={projection.state}
      onboardingRequired={isRequired}
      providers={resolvedProviders}
      providerDirectory={providerController.providerDirectory}
      providerAuth={providerController.providerAuth}
      refreshingProviders={providerController.refreshing}
      providerRefreshError={providerController.refreshError}
      defaultStep={defaultStep}
      onRetry={handleRetry}
      onOpenProviderSettings={onOpenProviderSettings}
      onRestoreBackup={onRestoreBackup}
      onViewArchivedBots={onViewArchivedBots}
      onRefreshProviders={providerController.onRefreshProviders}
      onCreateBot={handleCreateBot}
      onCompleted={onCompleted}
      showWordmark={showWordmark}
      requestIdFactory={newExodusRequestId}
      className={className}
    />
  );
}
