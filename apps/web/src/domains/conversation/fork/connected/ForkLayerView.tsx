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
import { randomUUID } from "~/host/identity/clientIds";
import { useProjects } from "~/state/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/state/exodus";
import {
  ArrowBendUpLeft,
  CaretDown,
  Check,
  Cpu,
  FolderSimple,
  GitFork,
  WarningCircle,
} from "~/ui/icons";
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
import "./fork-connected.css";

export {
  buildNativeForkEnvelope,
  buildSummaryContinuationEnvelope,
  classifyForkCreateOutcome,
  deriveForkModelOptionsFromProviders,
} from "./forkController";

export {
  BringBackConclusionDialog,
  ForkFailureContinuationDialog,
  submitBringBackConclusion,
  submitForkSummaryContinuation,
  type BringBackConclusionDialogProps,
  type ForkFailureContinuationDialogProps,
};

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
      <Cpu size={12} aria-hidden="true" />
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
          modelLabel={view.modelLabel}
          onBack={onBack}
          {...(view.canBringBack ? { onBringBack: () => setBringBackOpen(true) } : {})}
          companionOpen={companionOpen}
          {...(companionAnchorRef ? { companionAnchorRef } : {})}
          {...(onToggleCompanion ? { onToggleCompanion } : {})}
        />

        <div data-slot="fork-layer-bar">
          <div data-slot="fork-layer-bar-lead">
            <button type="button" data-slot="fork-layer-origin-back" onClick={onBack}>
              <ArrowBendUpLeft size={13} aria-hidden="true" />
              <span>
                <T>Back to origin conversation</T>
              </span>
            </button>

            <div data-slot="fork-layer-bot">
              <NeighborAvatar
                variant="headshot"
                size={20}
                avatar={view.bot?.avatar ?? null}
                name={view.botName}
                decorative
              />
              <span data-slot="fork-layer-bot-name">{view.botName}</span>
            </div>

            {view.projectTitle !== null ? (
              <Badge variant="outline" size="sm">
                <FolderSimple size={11} aria-hidden="true" />
                <span>{view.projectTitle}</span>
              </Badge>
            ) : null}
          </div>

          <div data-slot="fork-layer-bar-meta">
            <Badge variant="secondary" size="sm">
              <GitFork size={11} aria-hidden="true" />
              <span>{view.modeLabel}</span>
            </Badge>

            <Badge variant={view.isFailed ? "error" : "secondary"} size="sm">
              <span>{view.statusLabel}</span>
            </Badge>

            <div data-slot="fork-layer-model-indicator">
              {modelOptions.length > 0 && onDispatchEnvelope ? (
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
                              disabled={!view.canUpdateModelOverride || modelUpdating}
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
                        (view.fork?.modelOverride?.effort ?? null) ===
                          (option.selection.effort ?? null);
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
                        variant={view.isModelOverridden ? "info" : "secondary"}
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
          </div>
        </div>

        {view.isFailed && view.failure !== null ? (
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
            {view.fork !== null ? (
              <Button size="compact" variant="outline" onClick={() => setFailureDialogOpen(true)}>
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
            open={bringBackOpen}
            onOpenChange={setBringBackOpen}
            forkConversationId={forkConversationId}
            forkTitle={forkTitle}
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
  "domainState" | "projects" | "onDispatchEnvelope" | "createRequestId"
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
  const domain = useExodusDomainProjection(targetEnvironmentId);
  const allProjects = useProjects();
  const providersByEnv = useEnvironmentProviders();
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const envProjects =
    targetEnvironmentId === null
      ? []
      : allProjects.filter((project) => project.environmentId === targetEnvironmentId);
  const resolvedModelOptions =
    modelOptionsProp ??
    deriveForkModelOptionsFromProviders(
      targetEnvironmentId === null ? [] : (providersByEnv.get(targetEnvironmentId) ?? []),
    );

  return (
    <ForkLayerView
      {...props}
      domainState={domain.state}
      projects={envProjects}
      modelOptions={resolvedModelOptions}
      onDispatchEnvelope={(envelope) => {
        if (targetEnvironmentId === null) {
          return Promise.resolve(undefined);
        }
        return dispatchCommand(targetEnvironmentId, envelope);
      }}
      createRequestId={newExodusRequestId}
    />
  );
}
