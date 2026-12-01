import { useAuth } from "@clerk/react";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthAccessWriteScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type AuthSessionState,
} from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  CONNECT_ONBOARDING_OPT_OUT_STORAGE_KEY,
  ConnectOnboardingOptOutSchema,
  EMPTY_CONNECT_ONBOARDING_OPT_OUT_STATE,
} from "~/cloud/connectOnboarding";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { isHostedStaticApp } from "~/host/hostedPairing";
import { useLocalStorage } from "~/host/storage/localStorage";
import { useUpdatePrimarySettings } from "~/state/settings/clientSettings";
import { cn } from "~/ui/cn";
import {
  useEnvironments,
  usePrimaryEnvironment,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import {
  environmentSession,
  readEnvironmentCanConfigureRelay,
  readEnvironmentScope,
  useEnvironmentCanConfigureRelay,
  useEnvironmentScope,
} from "~/state/session";
import { Check } from "~/ui/icons";
import { toastManager } from "~/ui/layout/toast";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Switch } from "~/ui/primitives/switch";
import { AnimatedHeight } from "~/ui/surfaces/AnimatedHeight";
import {
  type T3ConnectAccountPageUrl,
  useT3ConnectAccountPage,
} from "./account/T3ConnectAccountPages";
import { CloudEnvironmentConnectRows } from "./CloudEnvironmentConnectList";
import { TunnelLimitAlert } from "./TunnelUsage";
import { useCloudLinkController } from "./useCloudLinkController";

export function ConnectOnboardingDialog() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredConnectOnboardingDialog />;
}

type OnboardingStep = "publish" | "devices";

const EMPTY_SESSION_STATE_ATOM = Atom.make(AsyncResult.initial<AuthSessionState>());

function canPublishOnEnvironment(id: EnvironmentId | null): boolean {
  return (
    id !== null &&
    readEnvironmentScope(id, AuthRelayReadScope) &&
    readEnvironmentScope(id, AuthRelayWriteScope) &&
    readEnvironmentCanConfigureRelay(id)
  );
}

function ConfiguredConnectOnboardingDialog() {
  // Pending Clerk sessions must not look signed out or activation would look like a new sign-in.
  const { isLoaded, isSignedIn, userId } = useAuth({ treatPendingAsSignedOut: false });
  const gt = useGT();
  const m = useMessages();
  const [optOutState, setOptOutState] = useLocalStorage(
    CONNECT_ONBOARDING_OPT_OUT_STORAGE_KEY,
    EMPTY_CONNECT_ONBOARDING_OPT_OUT_STATE,
    ConnectOnboardingOptOutSchema,
  );

  const { environments, isReady: environmentsReady } = useEnvironments();
  // The empty hosted home already adds account computers after sign-in.
  const homeScreenAddsComputers =
    isHostedStaticApp() && environmentsReady && environments.length === 0;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primarySessionState = useAtomValue(
    primaryEnvironmentId === null
      ? EMPTY_SESSION_STATE_ATOM
      : environmentSession.sessionStateAtom(primaryEnvironmentId),
  );
  const canConfigureRelay = useEnvironmentCanConfigureRelay(primaryEnvironmentId);
  const canReadRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope);
  const canWriteRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope);
  const canManageRelay = canReadRelay && canWriteRelay && canConfigureRelay;
  const canRequireDeviceApproval = useEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope);
  const deviceApprovalRequired =
    usePrimaryEnvironment()?.serverConfig?.settings.requireConnectDeviceApproval === true;
  const updatePrimarySettings = useUpdatePrimarySettings();
  const sessionScopesKnown =
    primaryEnvironmentId === null ? environmentsReady : primarySessionState._tag !== "Initial";

  const controller = useCloudLinkController(primaryEnvironmentId);
  const accountPage = useT3ConnectAccountPage();
  const showPublishStep = canManageRelay && controller.linkState.target !== null;
  const steps: ReadonlyArray<OnboardingStep> = showPublishStep
    ? ["publish", "devices"]
    : ["devices"];

  const [requestedAccount, setRequestedAccount] = useState<string | null>(null);
  const [openForAccount, setOpenForAccount] = useState<string | null>(null);
  const [step, setStep] = useState<OnboardingStep>("devices");
  const [exposeEnvironment, setExposeEnvironment] = useState(true);
  const [publishAgentActivity, setPublishAgentActivity] = useState(true);
  const [requireDeviceApproval, setRequireDeviceApproval] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [prefilledFromLinkState, setPrefilledFromLinkState] = useState(false);
  // Start undefined so an existing account never looks like a fresh sign-in.
  const [observedAccount, setObservedAccount] = useState<string | null | undefined>(undefined);

  if (step === "publish" && sessionScopesKnown && !showPublishStep && !isApplying) {
    setStep("devices");
  }

  const optOutAccounts = optOutState.optOutAccounts;

  // A signed-in snapshot without userId is incomplete; recording signed-out would fake a fresh sign-in.
  if (isLoaded && !(isSignedIn && !userId)) {
    const nextAccount = isSignedIn && userId ? userId : null;
    if (nextAccount !== observedAccount) {
      setObservedAccount(nextAccount);
      if (observedAccount !== undefined && nextAccount !== null) {
        setRequestedAccount(nextAccount);
      }
    }
  }

  if (openForAccount !== null && (!isSignedIn || userId !== openForAccount)) {
    setOpenForAccount(null);
  }
  if (requestedAccount !== null && (!isSignedIn || userId !== requestedAccount)) {
    setRequestedAccount(null);
  }

  // Wait for the publish target before opening; otherwise the wizard can freeze on devices before publish
  // becomes available.
  const publishStepDecided = !canManageRelay || controller.linkState.target !== null;

  if (requestedAccount !== null && openForAccount === null) {
    if (homeScreenAddsComputers || optOutAccounts.includes(requestedAccount)) {
      setRequestedAccount(null);
    } else if (sessionScopesKnown && publishStepDecided) {
      setRequestedAccount(null);
      setPrefilledFromLinkState(false);
      setExposeEnvironment(true);
      setPublishAgentActivity(true);
      setRequireDeviceApproval(false);
      setDontShowAgain(false);
      setStep(canManageRelay && controller.linkState.target !== null ? "publish" : "devices");
      setOpenForAccount(requestedAccount);
    }
  }

  const linkStateData = controller.linkState.data;
  if (openForAccount !== null && !prefilledFromLinkState && linkStateData !== null) {
    setPrefilledFromLinkState(true);
    if (
      linkStateData.linked &&
      linkStateData.linkRevoked !== true &&
      linkStateData.cloudUserId === openForAccount
    ) {
      setExposeEnvironment(linkStateData.managedTunnelActive ?? linkStateData.linked);
      setPublishAgentActivity(linkStateData.publishAgentActivity);
    }
  }

  const complete = () => {
    if (isApplying) return;
    const account = openForAccount;
    setOpenForAccount(null);
    if (account !== null && dontShowAgain) {
      setOptOutState((state) =>
        state.optOutAccounts.includes(account)
          ? state
          : { optOutAccounts: [...state.optOutAccounts, account] },
      );
    }
  };

  const applyPublishSelection = async () => {
    if (isApplying) return;
    // Onboarding only turns approval on; turning it off stays in Settings. Publishing waits
    // for the save, so a failed save cannot leave the machine reachable without approval.
    if (requireDeviceApproval && !deviceApprovalRequired) {
      setIsApplying(true);
      const saved = await new Promise<boolean>((resolve) =>
        updatePrimarySettings(
          { requireConnectDeviceApproval: true },
          { onSaved: () => resolve(true), onFailed: () => resolve(false) },
        ),
      );
      setIsApplying(false);
      if (!saved) return;
    }
    if (!canPublishOnEnvironment(primaryEnvironmentId)) {
      setStep("devices");
      return;
    }
    if (linkStateData === null || controller.linkState.error !== null) return;
    // Onboarding only enables links; both toggles off must preserve existing links.
    if (!exposeEnvironment && !publishAgentActivity) {
      setStep("devices");
      return;
    }
    setIsApplying(true);
    const ok = await controller.reconcileCloudState({
      managedTunnel: exposeEnvironment,
      publish: publishAgentActivity,
    });
    setIsApplying(false);
    if (!ok) return;
    toastManager.add({
      type: "success",
      title: gt("Exodus Connect enabled"),
      description: exposeEnvironment
        ? gt("This environment is available to your other devices through Exodus Connect.")
        : gt("This environment publishes agent activity to your mobile clients."),
    });
    setStep("devices");
  };

  const openAccountPage = accountPage.open;
  // The account page is a Clerk modal, so close this dialog before it opens.
  const leaveForAccountPage = openAccountPage
    ? (page: T3ConnectAccountPageUrl) => {
        complete();
        openAccountPage(page);
      }
    : null;

  return (
    <Dialog
      open={openForAccount !== null}
      onOpenChange={(open) => {
        if (!open && !isApplying) complete();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{gt("Set up Exodus Connect")}</DialogTitle>
          <DialogDescription>
            <T>
              Mesh your devices together. Publish this environment and connect the rest, all in one
              place.
            </T>
          </DialogDescription>
          {steps.length > 1 ? (
            <OnboardingSteps
              steps={steps.map((id) => m(STEP_LABELS[id]))}
              currentStep={steps.indexOf(step)}
              isStepDisabled={() => isApplying}
              onStepChange={(index) => {
                const next = steps[index];
                if (next === "publish" && !canPublishOnEnvironment(primaryEnvironmentId)) return;
                if (next) setStep(next);
              }}
            />
          ) : null}
        </DialogHeader>
        <DialogPanel>
          <AnimatedHeight>
            {step === "publish" ? (
              <PublishStep
                exposeEnvironment={exposeEnvironment}
                publishAgentActivity={publishAgentActivity}
                requireDeviceApproval={
                  canRequireDeviceApproval ? requireDeviceApproval || deviceApprovalRequired : null
                }
                requireDeviceApprovalLocked={deviceApprovalRequired}
                onRequireDeviceApprovalChange={setRequireDeviceApproval}
                disabled={isApplying || !canManageRelay || linkStateData === null}
                operationError={controller.operationError ?? controller.linkState.error}
                tunnelLimit={controller.tunnelLimit}
                onOpenAccountPage={leaveForAccountPage}
                onExposeEnvironmentChange={(enabled) => {
                  if (canPublishOnEnvironment(primaryEnvironmentId)) setExposeEnvironment(enabled);
                }}
                onPublishAgentActivityChange={(enabled) => {
                  if (canPublishOnEnvironment(primaryEnvironmentId)) {
                    setPublishAgentActivity(enabled);
                  }
                }}
              />
            ) : (
              <DevicesStep />
            )}
          </AnimatedHeight>
        </DialogPanel>
        <DialogFooter variant="bare" className="sm:justify-between">
          <label className="flex cursor-pointer items-center gap-2 self-start text-xs text-muted-foreground sm:self-center">
            <Checkbox
              checked={dontShowAgain}
              onCheckedChange={(checked) => setDontShowAgain(checked === true)}
            />
            <T>Don&apos;t show this again</T>
          </label>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            {step === "publish" ? (
              <>
                <Button variant="ghost" disabled={isApplying} onClick={() => setStep("devices")}>
                  <T>Not now</T>
                </Button>
                <Button
                  disabled={isApplying || !canManageRelay || linkStateData === null}
                  onClick={() => void applyPublishSelection()}
                >
                  {isApplying ? gt("Enabling…") : gt("Continue")}
                </Button>
              </>
            ) : (
              <Button disabled={isApplying} onClick={complete}>
                <T>Done</T>
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogPopup>
      {/* Base UI renders Root children while closed, so this keeps the account page mounted. */}
      {accountPage.portals}
    </Dialog>
  );
}

const STEP_LABELS: Record<OnboardingStep, string> = {
  publish: msg("Publish"),
  devices: msg("Connect devices"),
};

function OnboardingSteps({
  steps,
  currentStep,
  onStepChange,
  isStepDisabled,
}: {
  readonly steps: readonly string[];
  readonly currentStep: number;
  readonly isStepDisabled?: (step: number) => boolean;
  readonly onStepChange?: (step: number) => void;
}) {
  const gt = useGT();
  const Step = onStepChange ? "button" : "div";
  return (
    <ol
      className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-background p-1 ring-1 ring-black/5 dark:bg-white/4 dark:ring-white/5"
      role="list"
      aria-label={gt("Setup progress")}
    >
      {steps.map((step, index) => (
        <li key={step} className="min-w-0">
          <Step
            {...(onStepChange
              ? { type: "button" as const, disabled: isStepDisabled?.(index) }
              : {})}
            className={cn(
              "flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-sm:justify-center max-sm:px-2",
              onStepChange &&
                "cursor-pointer hover:bg-card disabled:cursor-default disabled:hover:bg-transparent",
              index === currentStep &&
                "bg-card text-foreground shadow-xs ring-1 ring-inset ring-black/5 hover:bg-card dark:shadow-none dark:ring-white/5",
            )}
            aria-current={index === currentStep ? "step" : undefined}
            aria-label={gt("{step}, step {number}", { step, number: index + 1 })}
            onClick={onStepChange ? () => onStepChange(index) : undefined}
          >
            <span
              className={cn(
                "grid size-5 shrink-0 place-items-center rounded-full text-sm font-medium ring-1",
                index < currentStep
                  ? "bg-primary text-primary-foreground ring-primary"
                  : index === currentStep
                    ? "bg-primary/10 text-primary ring-primary/30"
                    : "bg-card text-muted-foreground ring-black/10 dark:bg-white/5 dark:ring-white/10",
              )}
              aria-hidden
            >
              {index < currentStep ? <Check className="size-4 shrink-0" /> : index + 1}
            </span>
            <span
              className={cn(
                "min-w-0 truncate text-sm font-medium max-sm:hidden",
                index === currentStep ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {step}
            </span>
          </Step>
        </li>
      ))}
    </ol>
  );
}

function PublishStep({
  exposeEnvironment,
  publishAgentActivity,
  requireDeviceApproval,
  requireDeviceApprovalLocked,
  onRequireDeviceApprovalChange,
  disabled,
  operationError,
  tunnelLimit,
  onOpenAccountPage,
  onExposeEnvironmentChange,
  onPublishAgentActivityChange,
}: {
  readonly exposeEnvironment: boolean;
  readonly publishAgentActivity: boolean;
  /** Null when this session cannot change who may connect. */
  readonly requireDeviceApproval: boolean | null;
  readonly requireDeviceApprovalLocked: boolean;
  readonly onRequireDeviceApprovalChange: (enabled: boolean) => void;
  readonly disabled: boolean;
  readonly operationError: string | null;
  readonly tunnelLimit: number | null;
  readonly onOpenAccountPage: ((page: T3ConnectAccountPageUrl) => void) | null;
  readonly onExposeEnvironmentChange: (enabled: boolean) => void;
  readonly onPublishAgentActivityChange: (enabled: boolean) => void;
}) {
  const gt = useGT();
  return (
    <div className="space-y-3">
      <div className="rounded-lg border">
        <OnboardingToggleRow
          title={gt("Publish this environment")}
          description={gt(
            "Make this environment available to your other devices through Exodus Connect.",
          )}
          checked={exposeEnvironment}
          disabled={disabled}
          onCheckedChange={onExposeEnvironmentChange}
        />
        <OnboardingToggleRow
          title={gt("Publish agent activity")}
          description={gt(
            "Send activity from this environment to your mobile clients for push notifications and Live Activities.",
          )}
          checked={publishAgentActivity}
          disabled={disabled}
          onCheckedChange={onPublishAgentActivityChange}
        />
        {requireDeviceApproval !== null ? (
          <OnboardingToggleRow
            title={gt("Require approval for new devices")}
            description={gt(
              "Devices that sign in to your Exodus Connect account wait until someone already connected here approves them.",
            )}
            checked={requireDeviceApproval}
            disabled={disabled || requireDeviceApprovalLocked}
            onCheckedChange={onRequireDeviceApprovalChange}
          />
        ) : null}
      </div>
      {operationError ? <p className="text-xs text-destructive">{operationError}</p> : null}
      {tunnelLimit !== null ? (
        <TunnelLimitAlert
          onManageTunnels={onOpenAccountPage ? () => onOpenAccountPage("t3-connect") : null}
        />
      ) : null}
    </div>
  );
}

function OnboardingToggleRow({
  title,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly title: string;
  readonly description: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (enabled: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-t border-border/60 px-4 py-3 first:border-t-0">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
      <Switch
        aria-label={title}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

function DevicesStep() {
  const { environments } = useEnvironments();
  const primaryEnvironment = usePrimaryEnvironment();
  const savedEnvironments = environments.filter(
    (environment) => environment.entry.target._tag !== "PrimaryConnectionTarget",
  );

  return (
    <div className="overflow-hidden rounded-lg border">
      <CloudEnvironmentConnectRows
        primaryEnvironmentId={primaryEnvironment?.environmentId ?? null}
        savedEnvironments={savedEnvironments}
        showSavedEnvironments
        empty={
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            <T>
              No other environments are published to your account yet. Publish one from another
              device and it will show up here.
            </T>
          </p>
        }
      />
    </div>
  );
}
