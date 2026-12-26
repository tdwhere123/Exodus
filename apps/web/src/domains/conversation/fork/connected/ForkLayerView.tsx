import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  ForkBringBackConclusionResult,
  ForkCreateSuccess,
  ForkUpdateModelOverrideResult,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type {
  ConversationId,
  EnvironmentId,
  PiModelSelection,
} from "@exodus/contracts/protocol/identity";
import { T, Var, useGT } from "gt-react";
import { useState, type ReactNode, type Ref } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { randomUUID } from "~/host/identity/clientIds";
import { useProjects } from "~/environments/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { CaretDown, Check, WarningCircle } from "~/ui/icons";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";

import { ForkHeaderBar } from "../ForkHeaderBar";
import { ForkWorkerLocation, useForkHostChoices, type ForkHostChoices } from "./ForkWorkerLocation";
import {
  BringBackConclusionDialog,
  submitBringBackConclusion,
  type BringBackConclusionDialogProps,
} from "./BringBackConclusionDialog";
import {
  buildForkModelOverrideEnvelope,
  classifyForkModelOverrideDispatchResult,
  deriveForkModelOptionsFromProviders,
  projectForkLayerState,
  type ForkDispatchInput,
  type ForkModelOption,
  type ForkProjectLike,
} from "./forkController";
import {
  ForkFailureContinuationDialog,
  submitForkSummaryContinuation,
  type ForkFailureContinuationDialogProps,
} from "./ForkFailureContinuationDialog";
import "../fork.css";

export {
  BringBackConclusionDialog,
  ForkFailureContinuationDialog,
  submitBringBackConclusion,
  submitForkSummaryContinuation,
  type BringBackConclusionDialogProps,
  type ForkFailureContinuationDialogProps,
};

export {
  resolveOriginThreadLoadState,
  useForkCreation,
  useForkFromTimelineItem,
  type OriginThreadLoadState,
  type UseForkCreationInput,
  type UseForkFromTimelineItemInput,
} from "./useForkCreation";

export async function submitForkModelOverride(input: {
  readonly domainState: DomainProjectionState;
  readonly forkConversationId: ConversationId;
  readonly modelOverride: PiModelSelection | null;
  readonly onDispatchEnvelope: (envelope: CommandEnvelope) => Promise<ForkDispatchInput>;
  readonly createRequestId: () => string;
}): Promise<
  | { readonly ok: true; readonly result: ForkUpdateModelOverrideResult }
  | { readonly ok: false; readonly message: string }
> {
  const built = buildForkModelOverrideEnvelope({
    domainState: input.domainState,
    forkConversationId: input.forkConversationId,
    modelOverride: input.modelOverride,
    requestId: input.createRequestId(),
  });
  if (built.kind === "unavailable") {
    return { ok: false, message: built.message };
  }
  try {
    const outcome = classifyForkModelOverrideDispatchResult(
      await input.onDispatchEnvelope(built.envelope),
    );
    if (outcome.kind === "updated") {
      return { ok: true, result: outcome.result };
    }
    return { ok: false, message: outcome.message };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error && error.message.trim() ? error.message : String(error),
    };
  }
}

export interface ForkLayerViewProps {
  readonly bringBackSubmissionStore?: BringBackConclusionDialogProps["submissionStore"];
  readonly hostChoices?: ForkHostChoices | undefined;
  readonly forkConversationId: ConversationId;
  readonly domainState: DomainProjectionState;
  readonly projects?: ReadonlyArray<ForkProjectLike> | undefined;
  readonly forkTimelineItems?: ReadonlyArray<TimelineWindowItem> | undefined;
  readonly modelOptions?: ReadonlyArray<ForkModelOption> | undefined;
  readonly timelineSlot?: ReactNode;
  readonly composerSlot?: ReactNode;
  readonly companionOpen?: boolean | undefined;
  readonly companionAnchorRef?: Ref<HTMLButtonElement> | undefined;
  readonly onToggleCompanion?: (() => void) | undefined;
  readonly onBack: () => void;
  readonly onDispatchEnvelope?:
    | ((envelope: CommandEnvelope) => Promise<ForkDispatchInput>)
    | undefined;
  readonly onBroughtBack?: ((result: ForkBringBackConclusionResult) => void) | undefined;
  readonly onContinuationCreated?: ((result: ForkCreateSuccess) => void) | undefined;
  readonly onModelOverrideUpdated?: ((result: ForkUpdateModelOverrideResult) => void) | undefined;
  readonly createRequestId?: (() => string) | undefined;
}

export function ForkLayerView({
  bringBackSubmissionStore,
  hostChoices,
  forkConversationId,
  domainState,
  projects,
  forkTimelineItems,
  modelOptions = [],
  timelineSlot,
  composerSlot,
  companionOpen = false,
  companionAnchorRef,
  onToggleCompanion,
  onBack,
  onDispatchEnvelope,
  onBroughtBack,
  onContinuationCreated,
  onModelOverrideUpdated,
  createRequestId = randomUUID,
}: ForkLayerViewProps) {
  const gt = useGT();
  const [bringBackOpen, setBringBackOpen] = useState(false);
  const [failureDialogOpen, setFailureDialogOpen] = useState(false);
  const [modelUpdating, setModelUpdating] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const view = projectForkLayerState({
    domainState,
    forkConversationId,
    projects,
    forkTimelineItems,
  });
  let hasPendingBringBack = false;
  try {
    hasPendingBringBack =
      bringBackSubmissionStore?.getForkBringBackSubmission(forkConversationId) !== undefined;
  } catch {
    /* A storage error is reported when the conclusion dialog opens. */
  }

  const handleModelOverrideChange = async (modelOverride: PiModelSelection | null) => {
    if (modelUpdating || !view.canUpdateModelOverride || !onDispatchEnvelope) return;
    setModelUpdating(true);
    setInlineError(null);
    const outcome = await submitForkModelOverride({
      domainState,
      forkConversationId,
      modelOverride,
      onDispatchEnvelope,
      createRequestId,
    });
    setModelUpdating(false);
    if (outcome.ok) {
      onModelOverrideUpdated?.(outcome.result);
    } else {
      setInlineError(outcome.message);
    }
  };

  const forkTitle = view.fork?.title ?? gt("Fork branch");
  const modelTooltip = view.isModelOverridden
    ? gt("Fork-only model override. Main Bot's default model remains unchanged.")
    : gt("Inheriting Main Bot's default model. Overriding here affects only this Fork.");

  const modelBadgeContent = (
    <>
      <ProviderMark id={resolveProviderMarkId(view.modelLabel)} size={13} />
      <span>
        {view.isModelOverridden ? (
          <T>
            Fork model: <Var>{view.modelLabel}</Var>
          </T>
        ) : (
          <T>
            Default: <Var>{view.modelLabel}</Var>
          </T>
        )}
      </span>
    </>
  );

  const modelControlSlot = (
    <div data-slot="fork-layer-model-indicator">
      {view.canUpdateModelOverride &&
      (modelOptions.length > 0 || view.isModelOverridden) &&
      onDispatchEnvelope ? (
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      data-slot="fork-layer-model-trigger"
                      data-override={view.isModelOverridden ? "true" : "false"}
                      disabled={modelUpdating}
                      aria-label={gt("Fork-only model override: {model}", {
                        model: view.modelLabel,
                      })}
                    />
                  }
                />
              }
            >
              {modelBadgeContent}
              <CaretDown size={11} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{modelTooltip}</TooltipPopup>
          </Tooltip>
          <MenuPopup align="end" side="bottom">
            <MenuItem
              disabled={!view.isModelOverridden || modelUpdating}
              onClick={() => void handleModelOverrideChange(null)}
            >
              <MenuItemLabel>
                <T>Use Bot default model</T>
              </MenuItemLabel>
              {!view.isModelOverridden ? <Check size={13} aria-hidden="true" /> : null}
            </MenuItem>
            <MenuSeparator />
            {modelOptions.map((option) => {
              const active =
                view.isModelOverridden &&
                view.fork?.modelOverride?.instanceId === option.selection.instanceId &&
                view.fork?.modelOverride?.model === option.selection.model &&
                (view.fork?.modelOverride?.effort ?? null) === (option.selection.effort ?? null);
              return (
                <MenuItem
                  key={`${option.selection.instanceId}:${option.selection.model}:${option.selection.effort ?? ""}`}
                  disabled={modelUpdating}
                  onClick={() => void handleModelOverrideChange(option.selection)}
                >
                  <MenuItemLabel>{option.label}</MenuItemLabel>
                  {active ? <Check size={13} aria-hidden="true" /> : null}
                </MenuItem>
              );
            })}
          </MenuPopup>
        </Menu>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge
                variant="secondary"
                size="sm"
                data-slot="fork-layer-model-badge"
                data-override={view.isModelOverridden ? "true" : "false"}
              />
            }
          >
            {modelBadgeContent}
          </TooltipTrigger>
          <TooltipPopup side="bottom">{modelTooltip}</TooltipPopup>
        </Tooltip>
      )}
    </div>
  );

  return (
    <section
      data-slot="fork-layer-view"
      data-fork-conversation-id={forkConversationId}
      data-fork-status={view.fork?.status ?? "missing"}
      aria-label={forkTitle}
    >
      <div data-slot="fork-layer-chrome">
        <ForkHeaderBar
          title={forkTitle}
          sourceLabel={view.originLabel}
          botAvatar={
            <NeighborAvatar
              variant="headshot"
              size={20}
              avatar={view.bot?.avatar ?? null}
              name={view.botName}
              decorative
            />
          }
          botName={view.botName}
          projectName={view.projectTitle}
          modeBadge={
            view.fork?.mode === "summary_continuation" && (
              <Badge variant="secondary" size="sm">
                <span>{view.modeLabel}</span>
              </Badge>
            )
          }
          statusBadge={
            (view.fork?.status !== "active" || view.isReadOnly) && (
              <Badge variant={view.isFailed && !view.isReadOnly ? "error" : "secondary"} size="sm">
                <span>{view.statusLabel}</span>
              </Badge>
            )
          }
          modelControlSlot={composerSlot && view.canUpdateModelOverride ? null : modelControlSlot}
          workerLocationSlot={
            view.fork && (
              <ForkWorkerLocation
                key={`${view.fork.bindingId}:${view.fork.version}`}
                fork={view.fork}
                choices={hostChoices}
                dispatch={view.canSend ? onDispatchEnvelope : undefined}
                createRequestId={createRequestId}
              />
            )
          }
          backLabel={gt("Back to origin conversation")}
          onBack={onBack}
          {...(view.canBringBack || hasPendingBringBack
            ? { onBringBack: () => setBringBackOpen(true) }
            : {})}
          companionOpen={companionOpen}
          {...(companionAnchorRef ? { companionAnchorRef } : {})}
          {...(onToggleCompanion ? { onToggleCompanion } : {})}
        />

        {view.isReadOnly ? (
          <div data-slot="fork-layer-notice" role="status">
            <T>
              This Fork is read-only history. Restoring its Bot does not reactivate this session.
            </T>
          </div>
        ) : view.isFailed && view.failure !== null ? (
          <div data-slot="fork-layer-failure-banner" role="alert">
            <div data-slot="fork-layer-failure-copy">
              <WarningCircle size={15} weight="fill" aria-hidden="true" />
              <div>
                <span>{view.failure.message}</span>
                {view.failure.detail ? (
                  <>
                    {" "}
                    <span data-slot="fork-layer-failure-detail">{view.failure.detail}</span>
                  </>
                ) : null}
              </div>
            </div>
            {view.canContinueWithSummary ? (
              <Button size="compact" variant="secondary" onClick={() => setFailureDialogOpen(true)}>
                <T>Continue with summary</T>
              </Button>
            ) : null}
          </div>
        ) : view.isPendingNativeFork ? (
          <div data-slot="fork-layer-notice" role="status">
            <span>
              <T>Native cut point pinned. Send a message to start this Fork branch.</T>
            </span>
          </div>
        ) : view.isArchived ? (
          <div data-slot="fork-layer-notice" role="status">
            <span>
              <T>This Fork branch is archived and read-only.</T>
            </span>
          </div>
        ) : null}

        {inlineError !== null ? (
          <div data-slot="fork-layer-inline-error" role="alert">
            <span>{inlineError}</span>
          </div>
        ) : null}
      </div>

      <div data-slot="fork-layer-body">
        <div data-slot="fork-layer-timeline">
          {timelineSlot ?? (
            <div data-slot="fork-layer-empty">
              {view.fork === null ? (
                <p>
                  <T>Fork conversation is unavailable.</T>
                </p>
              ) : (
                <p>
                  <T>No messages in this branch yet.</T>
                </p>
              )}
            </div>
          )}
        </div>
        {composerSlot ? <div data-slot="fork-layer-composer">{composerSlot}</div> : null}
      </div>

      {view.fork !== null ? (
        <>
          <BringBackConclusionDialog
            submissionStore={bringBackSubmissionStore}
            open={bringBackOpen}
            onOpenChange={setBringBackOpen}
            forkConversationId={forkConversationId}
            botName={view.botName}
            originLabel={view.originLabel}
            domainState={domainState}
            candidates={view.bringBackCandidates}
            onDispatchEnvelope={onDispatchEnvelope}
            onBroughtBack={onBroughtBack}
            createRequestId={createRequestId}
          />
          <ForkFailureContinuationDialog
            open={failureDialogOpen}
            onOpenChange={setFailureDialogOpen}
            failure={view.failure}
            originConversationId={view.fork.originConversationId}
            originBindingId={view.fork.originBindingId}
            targetProjectId={view.fork.projectId}
            targetProjectName={view.projectTitle}
            suggestedTitle={forkTitle}
            modelOverride={view.fork.modelOverride}
            domainState={domainState}
            onDispatchEnvelope={onDispatchEnvelope}
            onContinuationCreated={onContinuationCreated}
            createRequestId={createRequestId}
          />
        </>
      ) : null}
    </section>
  );
}

export interface ConnectedForkLayerViewProps extends Omit<
  ForkLayerViewProps,
  "domainState" | "projects" | "onDispatchEnvelope" | "createRequestId" | "hostChoices"
> {
  readonly environmentId?: EnvironmentId | null | undefined;
}

export function ConnectedForkLayerView({
  environmentId: environmentIdProp,
  modelOptions: modelOptionsProp,
  ...props
}: ConnectedForkLayerViewProps) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId =
    environmentIdProp === undefined ? primaryEnvironmentId : environmentIdProp;
  const domain = useExodusDomainProjection(targetEnvironmentId, [
    "bots",
    "botReadiness",
    "conversations",
    "bindings",
    "currentBindings",
    "forks",
    "grants",
    "projectGrantRequests",
    "rooms",
  ]);
  const allProjects = useProjects();
  const providersByEnv = useEnvironmentProviders();
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const hostChoices = useForkHostChoices(targetEnvironmentId);
  const envProjects =
    targetEnvironmentId === null
      ? []
      : allProjects.filter((project) => project.environmentId === targetEnvironmentId);
  const resolvedModelOptions = props.composerSlot
    ? []
    : (modelOptionsProp ??
      deriveForkModelOptionsFromProviders(
        targetEnvironmentId === null ? [] : (providersByEnv.get(targetEnvironmentId) ?? []),
      ));

  return (
    <ForkLayerView
      {...props}
      bringBackSubmissionStore={defaultInteractionTargetStore}
      domainState={domain.state}
      hostChoices={hostChoices}
      projects={envProjects}
      modelOptions={resolvedModelOptions}
      onDispatchEnvelope={
        domain.status === "ready" && targetEnvironmentId !== null
          ? (envelope) => dispatchCommand(targetEnvironmentId, envelope)
          : undefined
      }
      createRequestId={newExodusRequestId}
    />
  );
}
