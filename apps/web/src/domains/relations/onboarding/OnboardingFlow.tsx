import { neighborSelectionProps } from "~/assets/avatars/neighborTone";
import { selectIsOnboardingRequired } from "@exodus/client-runtime/bot";
import { T, useGT, Var } from "gt-react";
import { useId, useRef, useState } from "react";

import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { BotLookPicker } from "../avatar/BotLookPicker";
import {
  draftFromLook,
  initialPortrait,
  isLookTaken,
  lookFromDraft,
  occupiedBotLooks,
  retargetBotLook,
} from "../avatar/botLookDraft";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ProviderAuthDirectory } from "~/domains/settings/providers/ProviderAuthDirectory";
import { OnboardingProfileStep, OnboardingStepper } from "./OnboardingProfileStep";
import { newExodusRequestId } from "~/environments/exodus";
import { ExodusWordmark } from "~/ui/brand/ExodusWordmark";
import { cn } from "~/ui/cn";
import { ArrowCounterClockwise, CaretLeft, CaretRight, Gear, WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import {
  buildOnboardingCreateBotEnvelope,
  type OnboardingCreateBotResult,
  type OnboardingCreateReceiptResolution,
  type OnboardingFlowProps,
  type OnboardingModelCatalogState,
  type OnboardingModelOption,
  type OnboardingPortraitDraft,
  type OnboardingProviderSummary,
  type OnboardingStep,
  resolveOnboardingAvatarValue,
  resolveOnboardingCreateReceipt,
  resolveOnboardingModelCatalogState,
  resolveOnboardingModelsInput,
  shouldSkipOnboardingProfileStep,
} from "./onboardingTypes";
import { OnboardingPortraitPicker } from "./OnboardingPortraitPicker";
import "./onboarding.css";

export { buildOnboardingCreateBotEnvelope, type OnboardingPortraitDraft };
export { deriveOnboardingModelsFromProviders } from "./onboardingTypes";

type ModelChoice =
  | { readonly kind: "auto" }
  | { readonly kind: "selected"; readonly id: string }
  | { readonly kind: "none" };

function formatCreateReceiptError(
  errorCode: Extract<OnboardingCreateReceiptResolution, { readonly ok: false }>["errorCode"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (errorCode) {
    case "PersonaDocumentTooLargeError":
      return gt("The persona seed is too long. Shorten it and try again.");
    case "PersonaIntegrityError":
      return gt("Could not save the initial persona document.");
    case "permission_denied":
      return gt("You do not have permission to create a Bot.");
    case "configuration_unavailable":
      return gt("Check the Bot name and fields, then try again.");
    case "request_conflict":
      return gt("This creation request collided with an earlier one. Please try again.");
    case "target_invalidated":
    case "internal_fault":
      return gt("Could not create your Bot. Please try again.");
  }
}

function formatProviderSummaryStatus(
  provider: OnboardingProviderSummary,
  gt: ReturnType<typeof useGT>,
): string {
  if (provider.ready) {
    return provider.readyModelCount === 1
      ? gt("1 model ready")
      : gt("{count} models ready", { count: provider.readyModelCount });
  }
  if (provider.checking) return gt("Checking model availability…");
  if (provider.authStatus === "unauthenticated") return gt("Needs sign-in");
  if (provider.status === "error" || provider.failed) return gt("Unavailable");
  if (provider.status === "disabled") return gt("Disabled");
  return gt("No ready models");
}

type NormalizedCreateBotOutcome = Extract<OnboardingCreateBotResult, { readonly ok: boolean }>;

async function executeOnboardingCreateBot(
  onCreateBot: NonNullable<OnboardingFlowProps["onCreateBot"]>,
  envelope: Parameters<NonNullable<OnboardingFlowProps["onCreateBot"]>>[0],
  gt: ReturnType<typeof useGT>,
): Promise<NormalizedCreateBotOutcome> {
  try {
    const outcome = await onCreateBot(envelope);
    if ("outcome" in outcome) {
      if (outcome.requestId !== envelope.requestId) {
        return { ok: false, error: gt("Unexpected command receipt received.") };
      }
      const resolution = resolveOnboardingCreateReceipt(outcome);
      return resolution.ok
        ? resolution
        : { ok: false, error: formatCreateReceiptError(resolution.errorCode, gt) };
    }
    return outcome;
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : gt("Could not create your Bot. Please try again."),
    };
  }
}

function resolveSelectedModel(
  modelChoice: ModelChoice,
  readyModels: ReadonlyArray<OnboardingModelOption>,
): OnboardingModelOption | null {
  if (modelChoice.kind === "none") return null;
  if (modelChoice.kind === "selected") {
    return readyModels.find((option) => option.id === modelChoice.id) ?? null;
  }
  return readyModels.find((option) => option.isDefault) ?? readyModels[0] ?? null;
}

function ProviderSummaryList({
  providers,
}: {
  readonly providers: ReadonlyArray<OnboardingProviderSummary>;
}) {
  const gt = useGT();
  if (providers.length === 0) return null;
  return (
    <div data-slot="onboarding-provider-list">
      {providers.map((provider) => (
        <div
          key={provider.instanceId}
          data-slot="onboarding-provider-row"
          data-ready={provider.ready ? "true" : "false"}
        >
          <span data-slot="onboarding-provider-name">{provider.name}</span>
          <span
            data-slot="onboarding-provider-status"
            data-ready={provider.ready ? "true" : "false"}
          >
            <span data-slot="onboarding-provider-dot" aria-hidden="true" />
            <span>{formatProviderSummaryStatus(provider, gt)}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function OnboardingModelSelect({
  label,
  models,
  selectedId,
  emptyLabel,
  disabled,
  onSelect,
}: {
  readonly label: string;
  readonly models: ReadonlyArray<OnboardingModelOption>;
  readonly selectedId: string | null;
  readonly emptyLabel: string;
  readonly disabled?: boolean | undefined;
  readonly onSelect: (id: string | null) => void;
}) {
  const selectId = useId();
  const items = [
    { value: null as string | null, label: emptyLabel, disabled: false },
    ...models.map((option) => ({
      value: option.id as string | null,
      label: option.providerName ? `${option.label} · ${option.providerName}` : option.label,
      disabled: false,
    })),
  ];

  return (
    <div data-slot="onboarding-field">
      <label htmlFor={selectId}>{label}</label>
      <Select<string | null>
        items={items}
        value={selectedId}
        disabled={disabled}
        onValueChange={onSelect}
      >
        <SelectTrigger id={selectId}>
          <SelectValue placeholder={emptyLabel} />
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {items.map((item) => (
            <SelectItem key={item.value ?? "__none__"} value={item.value} disabled={item.disabled}>
              {item.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function OnboardingModelStep({
  providers,
  catalogState,
  providerDirectory,
  providerAuth,
  refreshingProviders,
  readyModels,
  selectedModel,
  onSelectModel,
  onContinue,
  onContinueWithoutModel,
  onBack,
  onOpenProviderSettings,
  onRefreshProviders,
}: Pick<OnboardingFlowProps, "providerDirectory" | "providerAuth" | "refreshingProviders"> & {
  readonly providers: ReadonlyArray<OnboardingProviderSummary>;
  readonly catalogState: OnboardingModelCatalogState;
  readonly readyModels: ReadonlyArray<OnboardingModelOption>;
  readonly selectedModel: OnboardingModelOption | null;
  readonly onSelectModel: (id: string | null) => void;
  readonly onContinue: () => void;
  readonly onContinueWithoutModel: () => void;
  readonly onBack: () => void;
  readonly onOpenProviderSettings?: (() => void) | undefined;
  readonly onRefreshProviders?: (() => void) | undefined;
}) {
  const gt = useGT();
  const manageProvidersId = useId();
  const [manageProviders, setManageProviders] = useState(false);
  const hasModels = catalogState.status === "ready";
  const isChecking = catalogState.status === "checking";
  const isFailed = catalogState.status === "failed";
  const hasDirectory = Boolean(providerDirectory?.length && providerAuth);
  const hasConnectedProvider =
    providerDirectory?.some((provider) => provider.connected) ||
    providers.some((provider) => provider.authStatus === "authenticated");

  const recheckProviders = onRefreshProviders ? (
    <Button
      type="button"
      variant="secondary"
      disabled={isChecking || refreshingProviders || providerAuth?.busy}
      onClick={onRefreshProviders}
    >
      <ArrowCounterClockwise size={14} weight="regular" aria-hidden="true" />
      <T>Recheck providers</T>
    </Button>
  ) : null;

  return (
    <div data-slot="onboarding-step-panel" data-model-catalog-status={catalogState.status}>
      {!hasDirectory ? <ProviderSummaryList providers={providers} /> : null}
      {hasModels ? (
        <>
          <OnboardingModelSelect
            label={gt("Default model")}
            models={readyModels}
            selectedId={selectedModel?.id ?? null}
            emptyLabel={gt("No default model (configure later)")}
            onSelect={onSelectModel}
          />
          {selectedModel === null ? (
            <div data-slot="onboarding-unready-note">
              <span data-slot="onboarding-callout-dot" aria-hidden="true" />
              <span>
                <T>Your Bot will be saved as unready until you choose a model.</T>
              </span>
            </div>
          ) : null}
        </>
      ) : null}
      {isChecking || refreshingProviders ? (
        <p data-slot="onboarding-provider-prompt" role="status">
          <Spinner size="sm" aria-hidden="true" />
          {refreshingProviders ? <T>Discovering models…</T> : <T>Checking model availability…</T>}
        </p>
      ) : catalogState.status === "empty" ? (
        <p data-slot="onboarding-provider-prompt">
          {hasConnectedProvider ? (
            <T>You’re signed in, but no models were discovered.</T>
          ) : (
            <T>Connect a provider to choose a model for your Bot.</T>
          )}
        </p>
      ) : null}
      {isFailed || catalogState.error ? (
        <div role="alert" data-slot="onboarding-error">
          {catalogState.error ?? <T>Could not recheck providers. Try refreshing again.</T>}
        </div>
      ) : null}
      <div data-slot="onboarding-actions">
        <Button type="button" variant="ghost-muted" onClick={onBack}>
          <CaretLeft size={14} weight="regular" aria-hidden="true" />
          <T>Back</T>
        </Button>
        <Button
          type="button"
          size={hasModels ? "default" : "multiline"}
          onClick={hasModels ? onContinue : onContinueWithoutModel}
        >
          {hasModels ? <T>Continue</T> : <T>Create Bot without model (configure later)</T>}
          <CaretRight size={14} weight="regular" aria-hidden="true" />
        </Button>
        {!hasDirectory && onOpenProviderSettings ? (
          <Button type="button" variant="secondary" onClick={onOpenProviderSettings}>
            <Gear size={14} weight="regular" aria-hidden="true" />
            <T>Provider settings</T>
          </Button>
        ) : null}
        {!hasModels ? recheckProviders : null}
      </div>
      {hasDirectory && providerDirectory && providerAuth ? (
        <>
          {hasModels ? (
            <div data-slot="onboarding-manage-providers">
              <Button
                type="button"
                variant="ghost-muted"
                aria-expanded={manageProviders}
                aria-controls={manageProvidersId}
                onClick={() => setManageProviders((open) => !open)}
              >
                <CaretRight size={14} weight="regular" aria-hidden="true" />
                <T>Manage or add another provider</T>
              </Button>
            </div>
          ) : null}
          <div
            id={manageProvidersId}
            data-slot="onboarding-provider-directory"
            hidden={hasModels && !manageProviders}
          >
            {!hasModels || manageProviders ? (
              <ProviderAuthDirectory
                items={providerDirectory}
                auth={providerAuth}
                mode="onboarding"
              />
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

export function OnboardingFlow({
  locale = "en",
  onLocaleChange,
  status = "ready",
  errorMessage = null,
  domainState,
  onboardingRequired,
  handoffPending = false,
  onCreationEvent,
  models,
  providers,
  modelCatalogStatus,
  modelCatalogError,
  providerDirectory,
  providerAuth,
  refreshingProviders,
  providerRefreshError,
  userProfile,
  userProfileLoaded = true,
  userProfileError,
  onRetryProfile,
  restoredFromBackup = false,
  onSaveProfile,
  defaultStep,
  step: controlledStep,
  onStepChange,
  onOpenProviderSettings,
  onViewArchivedBots,
  onRestoreBackup,
  onRefreshProviders,
  onRetry,
  onCreateBot,
  onCompleted,
  showWordmark = true,
  requestIdFactory = newExodusRequestId,
  className,
}: OnboardingFlowProps) {
  const gt = useGT();
  const nameInputId = useId();
  const skipProfileStep = shouldSkipOnboardingProfileStep({ userProfile, restoredFromBackup });
  const [internalStep, setInternalStep] = useState<OnboardingStep>(
    defaultStep ?? (skipProfileStep ? "model" : "profile"),
  );
  const [profileTouched, setProfileTouched] = useState(false);
  const effectiveStep: OnboardingStep =
    controlledStep ??
    (defaultStep === undefined && !profileTouched && internalStep === "profile" && skipProfileStep
      ? "model"
      : internalStep);
  const [modelChoice, setModelChoice] = useState<ModelChoice>({ kind: "auto" });
  const occupiedLooks = domainState && occupiedBotLooks(domainState);
  const [portrait, setPortrait] = useState<OnboardingPortraitDraft>(() =>
    initialPortrait(occupiedLooks, "mira"),
  );
  const [name, setName] = useState("");
  const [localSubmitting, setLocalSubmitting] = useState(false);
  const isSubmitting = localSubmitting || handoffPending;
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const currentStep = effectiveStep;
  const stepNumber = currentStep === "profile" ? 1 : currentStep === "model" ? 2 : 3;
  const header = (
    <header data-slot="onboarding-header">
      {showWordmark ? <ExodusWordmark size="compact" /> : null}
      {status === "ready" ? (
        <span data-slot="onboarding-step-label">
          <T>
            Step <Var>{stepNumber}</Var> of 3
          </T>
        </span>
      ) : null}
      {onLocaleChange ? (
        <SegmentedControl
          ariaLabel={gt("UI language")}
          items={[
            // oxlint-disable-next-line exodus/no-untranslated-copy -- Show the native language name in every locale.
            { id: "zh", label: "中文" },
            // oxlint-disable-next-line exodus/no-untranslated-copy -- Show the native language name in every locale.
            { id: "en", label: "English" },
          ]}
          value={locale}
          onValueChange={onLocaleChange}
        />
      ) : null}
    </header>
  );

  if (status === "loading" || status === "error") {
    return (
      <section className={cn(className)} data-slot="onboarding-flow" data-status={status}>
        <div data-slot="onboarding-center">
          {header}
          <div
            data-slot="onboarding-state"
            aria-busy={status === "loading" ? "true" : undefined}
            role={status === "error" ? "alert" : undefined}
          >
            {status === "loading" ? (
              <>
                <Spinner size="md" tone="muted" />
                <p data-slot="onboarding-state-text">
                  <T>Preparing your study…</T>
                </p>
              </>
            ) : (
              <>
                <WarningCircle size={24} weight="light" aria-hidden="true" />
                <p data-slot="onboarding-state-text">
                  {errorMessage ?? <T>Unable to load your workspace right now.</T>}
                </p>
                {onRetry ? (
                  <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
                    <ArrowCounterClockwise size={14} weight="regular" aria-hidden="true" />
                    <T>Retry</T>
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </div>
      </section>
    );
  }

  const isRequired =
    onboardingRequired ??
    (domainState !== undefined ? selectIsOnboardingRequired(domainState) : true);
  if (!isRequired) return null;

  const goToStep = (nextStep: OnboardingStep) => {
    setSubmissionError(null);
    if (controlledStep === undefined) setInternalStep(nextStep);
    onStepChange?.(nextStep);
  };

  const resolvedCatalog = resolveOnboardingModelsInput(models, providers);
  const readyModels = resolvedCatalog.models;
  const catalogState = resolveOnboardingModelCatalogState({
    readyModelCount: readyModels.length,
    providers: resolvedCatalog.providers,
    modelCatalogStatus,
    modelCatalogError,
    refreshingProviders,
    providerRefreshError,
    catalogUnavailable: providerAuth?.catalogUnavailable,
  });
  const selectedModel = resolveSelectedModel(modelChoice, readyModels);
  const activeNeighbor =
    portrait.kind === "neighbor" ? getNeighborAvatarById(portrait.id) : undefined;
  const previewName = name.trim() || activeNeighbor?.displayName || gt("Bot");
  const trimmedName = name.trim();
  const look = portrait.kind === "neighbor" ? lookFromDraft(portrait) : null;
  const taken = look !== null && isLookTaken(look, occupiedLooks);
  const canSubmit = trimmedName.length > 0 && !isSubmitting && !taken;

  const handleSelectModel = (nextId: string | null) => {
    setModelChoice(nextId === null ? { kind: "none" } : { kind: "selected", id: nextId });
  };

  const handleUploadFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string" && reader.result.length > 0) {
        setPortrait({ kind: "upload", fileName: file.name, dataUrl: reader.result });
        setSubmissionError(null);
      } else {
        setSubmissionError(gt("Could not read the selected image file."));
      }
    };
    reader.onerror = () => {
      setSubmissionError(gt("Could not read the selected image file."));
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || inFlightRef.current) return;
    if (!onCreateBot) {
      setSubmissionError(gt("Bot creation is unavailable right now."));
      return;
    }

    inFlightRef.current = true;
    setLocalSubmitting(true);
    setSubmissionError(null);

    const envelope = buildOnboardingCreateBotEnvelope({
      requestId: requestIdFactory(),
      name: trimmedName,
      portrait,
      defaultModel: selectedModel?.selection ?? null,
    });

    onCreationEvent?.({ kind: "started", requestId: envelope.requestId });
    const outcome = await executeOnboardingCreateBot(onCreateBot, envelope, gt);
    inFlightRef.current = false;
    setLocalSubmitting(false);
    if (outcome.ok) {
      onCreationEvent?.({
        kind: "accepted",
        requestId: envelope.requestId,
        botId: outcome.botId,
        conversationId: outcome.conversationId,
      });
      onCompleted?.(outcome.botId, outcome.conversationId);
    } else {
      onCreationEvent?.({ kind: "failed", requestId: envelope.requestId });
      setSubmissionError(outcome.error);
    }
  };

  return (
    <section
      className={cn(className)}
      data-slot="onboarding-flow"
      data-status="ready"
      data-step={currentStep}
      data-model-catalog-status={catalogState.status}
      data-unready-bot={selectedModel === null ? "true" : "false"}
    >
      <div data-slot="onboarding-center">
        {header}
        <OnboardingStepper currentStep={currentStep} stepNumber={stepNumber} />
        {currentStep === "model" || (currentStep === "create" && !look) ? (
          <div data-slot="onboarding-stage">
            <NeighborAvatar
              variant="half-body"
              size={168}
              avatar={resolveOnboardingAvatarValue(portrait)}
              name={previewName}
              decorative={false}
            />
          </div>
        ) : null}

        <div data-slot="onboarding-heading-group">
          <h1 data-slot="onboarding-title">
            {currentStep === "profile" ? (
              <T>Your profile</T>
            ) : currentStep === "model" ? (
              <T>Connect a model</T>
            ) : (
              <T>Create your first Bot</T>
            )}
          </h1>
          {currentStep === "profile" ? (
            <p data-slot="onboarding-subtitle">
              <T>Pick an avatar you like, and give yourself a name.</T>
            </p>
          ) : currentStep === "model" && readyModels.length > 0 ? (
            <p data-slot="onboarding-subtitle">
              <T>Choose a default Pi model, or skip and connect one later.</T>
            </p>
          ) : null}
        </div>

        <div hidden={currentStep !== "profile"}>
          <OnboardingProfileStep
            locale={locale}
            userProfile={userProfile}
            userProfileLoaded={userProfileLoaded}
            userProfileError={userProfileError}
            onRetryProfile={onRetryProfile}
            onSaveProfile={onSaveProfile}
            onTouched={() => setProfileTouched(true)}
            onAdvance={() => goToStep("model")}
          />
        </div>
        {currentStep === "profile" ? null : currentStep === "model" ? (
          <OnboardingModelStep
            providers={resolvedCatalog.providers}
            catalogState={catalogState}
            providerDirectory={providerDirectory}
            providerAuth={providerAuth}
            refreshingProviders={refreshingProviders}
            readyModels={readyModels}
            selectedModel={selectedModel}
            onSelectModel={handleSelectModel}
            onBack={() => {
              setProfileTouched(true);
              goToStep("profile");
            }}
            onContinue={() => goToStep("create")}
            onContinueWithoutModel={() => {
              setModelChoice({ kind: "none" });
              goToStep("create");
            }}
            onOpenProviderSettings={onOpenProviderSettings}
            onRefreshProviders={onRefreshProviders}
          />
        ) : (
          <form
            data-slot="onboarding-form"
            {...neighborSelectionProps(look)}
            onSubmit={(event) => void handleSubmit(event)}
          >
            <OnboardingPortraitPicker
              portrait={portrait}
              disabled={isSubmitting}
              onPickNeighbor={(id) => {
                setPortrait(
                  look ? draftFromLook(retargetBotLook(look, id)) : { kind: "neighbor", id },
                );
                setSubmissionError(null);
              }}
              onUploadFile={handleUploadFile}
              onResetPortrait={() => {
                setPortrait(initialPortrait(occupiedLooks, "mira"));
                setSubmissionError(null);
              }}
              onUploadError={setSubmissionError}
            />
            {look && (
              <BotLookPicker
                look={look}
                name={previewName}
                taken={taken}
                disabled={isSubmitting}
                onChange={(next) => {
                  setPortrait(draftFromLook(next));
                  setSubmissionError(null);
                }}
              />
            )}

            <div data-slot="onboarding-details">
              <div data-slot="onboarding-field">
                <label htmlFor={nameInputId}>
                  <T>Name</T>
                </label>
                <Input
                  id={nameInputId}
                  required
                  value={name}
                  disabled={isSubmitting}
                  placeholder={gt("Bot name")}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (submissionError) setSubmissionError(null);
                  }}
                />
              </div>

              <OnboardingModelSelect
                label={gt("Default model (optional)")}
                models={readyModels}
                selectedId={selectedModel?.id ?? null}
                emptyLabel={gt("No default model (unready)")}
                disabled={isSubmitting}
                onSelect={handleSelectModel}
              />
            </div>

            {selectedModel === null && catalogState.status === "checking" ? (
              <p data-slot="onboarding-provider-prompt" role="status">
                <Spinner size="sm" aria-hidden="true" />
                <T>Checking model availability…</T>
              </p>
            ) : null}

            {selectedModel === null && catalogState.status === "failed" ? (
              <div role="alert" data-slot="onboarding-error">
                <span>
                  {catalogState.error ?? <T>Could not recheck providers. Try refreshing again.</T>}
                </span>
              </div>
            ) : null}

            {selectedModel === null ? (
              <div data-slot="onboarding-unready-note">
                <span data-slot="onboarding-callout-dot" aria-hidden="true" />
                <span>
                  <T>This Bot will be created as unready until you connect a model.</T>
                </span>
              </div>
            ) : null}

            {submissionError !== null ? (
              <div role="alert" data-slot="onboarding-error">
                <span>{submissionError}</span>
              </div>
            ) : null}

            <div data-slot="onboarding-form-actions">
              <Button
                type="button"
                variant="ghost-muted"
                disabled={isSubmitting}
                onClick={() => goToStep("model")}
              >
                <CaretLeft size={14} weight="regular" aria-hidden="true" />
                <T>Back</T>
              </Button>
              <Button type="submit" disabled={!canSubmit}>
                {isSubmitting ? (
                  <>
                    <Spinner size="sm" />
                    <T>Creating Bot…</T>
                  </>
                ) : (
                  <T>Create Bot</T>
                )}
              </Button>
            </div>
          </form>
        )}
        {(currentStep === "profile" || currentStep === "model") && onRestoreBackup ? (
          <Button type="button" size="sm" variant="ghost-muted" onClick={onRestoreBackup}>
            <T>Restore from backup</T>
          </Button>
        ) : null}
        {onViewArchivedBots ? (
          <Button
            type="button"
            variant="ghost-muted"
            disabled={isSubmitting}
            onClick={onViewArchivedBots}
          >
            <T>View archived Bots</T>
          </Button>
        ) : null}
      </div>
    </section>
  );
}
