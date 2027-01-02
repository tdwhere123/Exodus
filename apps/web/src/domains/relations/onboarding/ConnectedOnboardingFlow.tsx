import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { selectIsOnboardingRequired } from "@exodus/client-runtime/bot";
import type { ServerProvider } from "@exodus/contracts/host";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { use, useSyncExternalStore } from "react";

import { useProviderAuthController } from "~/domains/settings/connected/useProviderAuthController";
import {
  defaultProfileAutosaveRegistry,
  saveUserProfile,
  useUserProfile,
} from "~/domains/settings/connected/ConnectedSettingsOverlay";
import type { UserProfilePatch } from "~/domains/settings/settingsTypes";
import { useAtomCommand } from "~/rpc/atomHooks";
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
  OnboardingModelCatalogStatus,
} from "./onboardingTypes";

type ConfigProjectionResult = Atom.Type<ReturnType<typeof serverEnvironment.configProjection>>;

const IDLE_PROVIDERS_ATOM = Atom.make<ReadonlyArray<ServerProvider> | null>(null).pipe(
  Atom.withLabel("web-onboarding:idle-providers"),
);

const IDLE_CONFIG_PROJECTION_ATOM = Atom.make<ConfigProjectionResult>(AsyncResult.initial()).pipe(
  Atom.withLabel("web-onboarding:idle-config-projection"),
);

export function ConnectedOnboardingFlow({
  environmentId,
  restoredFromBackup,
  defaultStep,
  onOpenProviderSettings,
  onRestoreBackup,
  onViewArchivedBots,
  onCompleted,
  holdCreationPresentation = false,
  onCreationEvent,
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
  const {
    loaded: userProfileLoaded,
    profile: userProfile,
    error: userProfileError,
    retry: onRetryProfile,
  } = useUserProfile(targetEnvironmentId);
  const updateUserProfile = useAtomCommand(serverEnvironment.updateUserProfile, {
    reportFailure: false,
  });
  const configProjectionRaw = useAtomValue(
    targetEnvironmentId === null
      ? IDLE_CONFIG_PROJECTION_ATOM
      : serverEnvironment.configProjection({ environmentId: targetEnvironmentId, input: {} }),
  );
  const liveProviders = useAtomValue(
    targetEnvironmentId === null
      ? IDLE_PROVIDERS_ATOM
      : serverEnvironment.providersValueAtom(targetEnvironmentId),
  );
  const configResult = AsyncResult.isAsyncResult(configProjectionRaw) ? configProjectionRaw : null;
  const resolvedProviders = liveProviders ?? EMPTY_SERVER_PROVIDERS;
  const providerController = useProviderAuthController({
    environmentId: targetEnvironmentId,
    serverProviders: resolvedProviders,
  });
  let modelCatalogStatus: OnboardingModelCatalogStatus | undefined;
  let modelCatalogError: string | null = null;
  if (liveProviders === null) {
    if (configResult !== null && AsyncResult.isFailure(configResult)) {
      const squashed = Cause.squash(configResult.cause);
      modelCatalogStatus = "failed";
      modelCatalogError =
        squashed instanceof Error && squashed.message.trim().length > 0 ? squashed.message : null;
    } else {
      modelCatalogStatus = "checking";
    }
  } else if (
    configResult !== null &&
    AsyncResult.isSuccess(configResult) &&
    configResult.value.source === "cache" &&
    configResult.waiting
  ) {
    modelCatalogStatus = "checking";
  }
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

  const handleSaveProfile = async (patch: UserProfilePatch) => {
    if (targetEnvironmentId === null) throw new Error(gt("Host environment is not connected."));
    const outcome = await saveUserProfile({
      environmentId: targetEnvironmentId,
      patch,
      updateProfile: updateUserProfile,
    });
    if (!outcome.ok) throw new Error(outcome.error);
    defaultProfileAutosaveRegistry.setAcknowledged(targetEnvironmentId, outcome.profile);
  };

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

  const handleRefreshProviders = () => {
    if (targetEnvironmentId !== null && liveProviders === null) {
      registry.refresh(
        serverEnvironment.configProjection({ environmentId: targetEnvironmentId, input: {} }),
      );
    }
    providerController.onRefreshProviders();
  };

  const handleRetry = () => {
    if (targetEnvironmentId !== null) {
      registry.refresh(
        exodusStreams.domainProjection({ environmentId: targetEnvironmentId, input: {} }),
      );
    }
    handleRefreshProviders();
  };

  return (
    <OnboardingFlow
      key={targetEnvironmentId}
      locale={locale.startsWith("zh") ? "zh" : "en"}
      onLocaleChange={persistGTLocale}
      status={flowStatus}
      errorMessage={projectionError}
      domainState={projection.state}
      onboardingRequired={isRequired || holdCreationPresentation}
      handoffPending={holdCreationPresentation}
      onCreationEvent={onCreationEvent}
      providers={resolvedProviders}
      modelCatalogStatus={modelCatalogStatus}
      modelCatalogError={modelCatalogError}
      providerDirectory={providerController.providerDirectory}
      providerAuth={providerController.providerAuth}
      refreshingProviders={providerController.refreshing}
      providerRefreshError={providerController.refreshError}
      userProfile={userProfile}
      userProfileLoaded={userProfileLoaded}
      userProfileError={userProfileError}
      onRetryProfile={onRetryProfile}
      restoredFromBackup={restoredFromBackup}
      onSaveProfile={handleSaveProfile}
      defaultStep={defaultStep}
      onRetry={handleRetry}
      onOpenProviderSettings={onOpenProviderSettings}
      onRestoreBackup={onRestoreBackup}
      onViewArchivedBots={onViewArchivedBots}
      onRefreshProviders={handleRefreshProviders}
      onCreateBot={handleCreateBot}
      onCompleted={onCompleted}
      showWordmark={showWordmark}
      requestIdFactory={newExodusRequestId}
      className={className}
    />
  );
}

export type { OnboardingCreateEvent } from "./onboardingTypes";
