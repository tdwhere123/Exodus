import type { PopoverCreateHandle } from "~/ui/overlays/popover";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { SegmentSwitchSuccess } from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { BotId, EntityVersion } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { use, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";

import { FirstMessageProjectSlot } from "./firstMessageProjectSlot";
import { useProjects } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import {
  ArrowBendUpLeft,
  CaretDown,
  DotsThree,
  FolderSimple,
  IdentificationCard,
  MagnifyingGlass,
  WarningCircle,
  X,
} from "~/ui/icons";
import { Menu, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { Kbd } from "~/ui/primitives/kbd";

import {
  buildOpenNewSegmentPlan,
  buildRestoreSegmentPlan,
  buildSwitchProjectPlan,
  dispatchSegmentEnvelope,
  formatSegmentUnavailableReason,
  getHeaderSearchShortcut,
  projectConversationHeaderState,
  toHeaderGrantBlocker,
} from "./headerController";
import type {
  ConversationHeaderProjection,
  HeaderProjectLike,
  HeaderProjectOption,
  HeaderRestorableSegment,
  ProjectGrantRequiredOutcome,
  SegmentDispatchInput,
  SegmentPlanResult,
} from "./headerTypes";
import { ConversationSubject, type ConversationHeaderSubject } from "./ConversationSubject";
import { HeaderProjectMenuItems, HeaderSegmentMenuItems } from "./HeaderSegmentMenus";
import { MainConversationStatus } from "./MainConversationStatus";
import { ProjectGrantConfirmDialog } from "./ProjectGrantConfirmDialog";
import { RestartSegmentDialog } from "./RestartSegmentDialog";
import "./header.css";

export type { ProjectGrantConfirmDialogProps } from "./ProjectGrantConfirmDialog";
export type { ProjectGrantRequiredOutcome } from "./headerTypes";

export type { ConversationHeaderSubject } from "./ConversationSubject";

export interface ConversationHeaderBackCrumb {
  readonly label: string;
  readonly onClick: () => void;
}

export interface ConversationHeaderProps {
  readonly botId?: BotId | null | undefined;
  readonly domainState?: DomainProjectionState | undefined;
  readonly projects?: ReadonlyArray<HeaderProjectLike> | undefined;
  readonly subject?: ConversationHeaderSubject | undefined;
  readonly projectName?: string | null | undefined;
  readonly backCrumb?: ConversationHeaderBackCrumb | undefined;
  readonly contextSlot?: ReactNode;
  readonly companionStatus?: ReactNode;
  readonly companionOpen?: boolean | undefined;
  readonly companionHandle?: ReturnType<typeof PopoverCreateHandle> | undefined;
  readonly companionAnchorRef?: Ref<HTMLButtonElement> | undefined;
  readonly onOpenCompanion?: (() => void) | undefined;
  readonly onToggleCompanion?: (() => void) | undefined;
  readonly onOpenSearch?: (() => void) | undefined;
  readonly searchShortcut?: string | undefined;
  readonly onDispatchEnvelope?:
    | ((envelope: CommandEnvelope) => Promise<SegmentDispatchInput>)
    | undefined;
  readonly onGrantRequired?: ((blocker: ProjectGrantRequiredOutcome) => void) | undefined;
  readonly onSegmentSwitched?: ((result: SegmentSwitchSuccess) => void) | undefined;
  readonly onSegmentError?: ((message: string) => void) | undefined;
  readonly createRequestId?: (() => string) | undefined;
}

export interface ConnectedConversationHeaderProps extends Omit<
  ConversationHeaderProps,
  "domainState" | "projects" | "onDispatchEnvelope" | "createRequestId" | "companionStatus"
> {
  readonly environmentId?: ReturnType<typeof usePrimaryEnvironmentId> | undefined;
  readonly visible?: boolean;
}

function resolveSubjectFromProps(
  subject: ConversationHeaderSubject | undefined,
  projection: ConversationHeaderProjection | null,
  fallbackName: string,
): ConversationHeaderSubject {
  if (subject !== undefined) return subject;
  return {
    kind: "bot",
    name: projection?.bot?.name ?? fallbackName,
    avatar: projection?.bot?.avatar ?? null,
  };
}

export function ConversationHeader({
  botId = null,
  domainState,
  projects,
  subject: subjectProp,
  projectName: projectNameProp,
  backCrumb,
  contextSlot,
  companionStatus,
  companionOpen = false,
  companionHandle,
  companionAnchorRef,
  onOpenCompanion,
  onToggleCompanion,
  onOpenSearch,
  searchShortcut,
  onDispatchEnvelope,
  onGrantRequired,
  onSegmentSwitched,
  onSegmentError,
  createRequestId,
}: ConversationHeaderProps) {
  const gt = useGT();
  const [restartOpen, setRestartOpen] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const projection =
    botId != null && domainState !== undefined
      ? projectConversationHeaderState({ domainState, botId, projects })
      : null;

  const subject = resolveSubjectFromProps(
    subjectProp,
    projection,
    gt("Conversation", { $context: "fallback header title when no bot is loaded" }),
  );
  const currentProjectTitle =
    projection !== null ? (projection.currentProject?.title ?? null) : (projectNameProp ?? null);
  // Main search still lives on Cmd/Ctrl+F and is not duplicated in the header.
  const isMainSubject = subject.kind === "bot";
  const firstMessageSlot = use(FirstMessageProjectSlot);
  const projectSlot = isMainSubject ? firstMessageSlot : null;
  const showRightSearch = !isMainSubject && onOpenSearch !== undefined;
  const showSegmentMenu = projection?.canManageSegments === true;

  const reportError = (message: string) => {
    setActionError(message);
    onSegmentError?.(message);
  };

  const executePlan = async (plan: SegmentPlanResult) => {
    if (plan.kind === "grantRequired") {
      setActionError(null);
      onGrantRequired?.(plan);
      return;
    }
    if (plan.kind === "unavailable") {
      reportError(formatSegmentUnavailableReason(plan.reason));
      return;
    }
    if (!onDispatchEnvelope) {
      reportError(gt("Command dispatch is unavailable."));
      return;
    }
    setActionPending(true);
    setActionError(null);
    const outcome = await dispatchSegmentEnvelope(
      onDispatchEnvelope,
      plan.envelope,
      gt("Segment action failed. Try again."),
    );
    setActionPending(false);
    if (outcome.kind === "switched") {
      onSegmentSwitched?.(outcome.result);
    } else if (outcome.kind === "grantRequired" || outcome.kind === "grantPending") {
      onGrantRequired?.(toHeaderGrantBlocker(outcome, projection?.conversationId ?? null));
    } else if (outcome.kind === "error") {
      reportError(outcome.message);
    }
  };

  const runPlan = (
    build: (input: {
      readonly domainState: DomainProjectionState;
      readonly botId: BotId;
      readonly requestId: string | undefined;
    }) => SegmentPlanResult,
  ) => {
    if (!domainState || !botId || actionPending) return;
    void executePlan(build({ domainState, botId, requestId: createRequestId?.() }));
  };

  const handleSelectProject = (option: HeaderProjectOption) => {
    if (option.isCurrent) return;
    runPlan((input) => buildSwitchProjectPlan({ ...input, projectId: option.projectId }));
  };
  const handleReturnToProjectless = () =>
    runPlan((input) => buildSwitchProjectPlan({ ...input, projectId: null }));
  const handleOpenNewSegment = () => runPlan(buildOpenNewSegmentPlan);
  const handleRestoreSegment = (segment: HeaderRestorableSegment) =>
    runPlan((input) => buildRestoreSegmentPlan({ ...input, bindingId: segment.bindingId }));

  const handleOpenRestartDialog = () => {
    setActionError(null);
    setRestartOpen(true);
  };

  const resolvedShortcut = searchShortcut ?? getHeaderSearchShortcut();
  const companionLabel = subject.kind === "room" ? gt("Room info card") : gt("Companion card");
  const island = isMainSubject && companionStatus != null;
  const subjectControl = (
    <ConversationSubject
      subject={subject}
      status={island ? companionStatus : null}
      open={companionOpen}
      handle={island ? companionHandle : undefined}
      anchorRef={island ? companionAnchorRef : undefined}
      onClick={onOpenCompanion ?? onToggleCompanion}
    />
  );

  const projectMenu =
    projection !== null && (currentProjectTitle !== null || isMainSubject) ? (
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              data-slot="conversation-header-project"
              data-projectless={currentProjectTitle === null ? "true" : undefined}
              aria-label={
                currentProjectTitle === null
                  ? undefined
                  : gt("Project context: {name}", { name: currentProjectTitle })
              }
            />
          }
        >
          <FolderSimple size={13} aria-hidden="true" />
          <span data-slot="conversation-header-project-name">
            {currentProjectTitle ?? <T>Attach project</T>}
          </span>
          <CaretDown size={11} aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup
          align="start"
          side={projectSlot ? "top" : "bottom"}
          className="w-[min(22rem,calc(100vw-1rem))]"
        >
          <HeaderProjectMenuItems
            projection={projection}
            actionPending={actionPending}
            onSelectProject={handleSelectProject}
            onReturnToProjectless={handleReturnToProjectless}
          />
        </MenuPopup>
      </Menu>
    ) : currentProjectTitle !== null ? (
      <span data-slot="conversation-header-project">
        <FolderSimple size={13} aria-hidden="true" />
        <span data-slot="conversation-header-project-name">{currentProjectTitle}</span>
      </span>
    ) : null;

  return (
    <>
      <header
        data-slot="conversation-header"
        data-subject-kind={subject.kind}
        data-companion-island={island || undefined}
      >
        <div data-slot="conversation-header-lead">
          {backCrumb ? (
            <>
              <button
                type="button"
                data-slot="conversation-header-back"
                onClick={backCrumb.onClick}
              >
                <ArrowBendUpLeft size={13} aria-hidden="true" />
                <span className="truncate">{backCrumb.label}</span>
              </button>
              <span data-slot="conversation-header-separator" aria-hidden="true">
                /
              </span>
            </>
          ) : null}

          {!island && subjectControl}

          {projectSlot && projectMenu ? createPortal(projectMenu, projectSlot) : projectMenu}

          {contextSlot ? <div data-slot="conversation-header-context">{contextSlot}</div> : null}
        </div>

        {island && subjectControl}
        <div data-slot="conversation-header-actions">
          {actionError !== null ? (
            <div data-slot="conversation-header-error" role="alert">
              <WarningCircle size={12} weight="regular" aria-hidden="true" />
              <span data-slot="conversation-header-error-text">{actionError}</span>
              <button
                type="button"
                data-slot="conversation-header-error-dismiss"
                aria-label={gt("Dismiss error")}
                onClick={() => setActionError(null)}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {showRightSearch && onOpenSearch ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
                    data-slot="conversation-header-search"
                    aria-label={gt("Search conversation")}
                    onClick={onOpenSearch}
                  />
                }
              >
                <MagnifyingGlass size={15} aria-hidden="true" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                <span className="inline-flex items-center gap-1.5">
                  <T>Search</T>
                  <Kbd>{resolvedShortcut}</Kbd>
                </span>
              </TooltipPopup>
            </Tooltip>
          ) : null}

          {showSegmentMenu ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
                    data-slot="conversation-header-menu"
                  />
                }
              >
                <DotsThree size={16} weight="regular" aria-hidden="true" />
                <span className="sr-only">
                  <T>Actions</T>
                </span>
              </MenuTrigger>
              <MenuPopup align="end" side="bottom">
                <HeaderSegmentMenuItems
                  projection={projection}
                  actionPending={actionPending}
                  onOpenNewSegment={handleOpenNewSegment}
                  onRestoreSegment={handleRestoreSegment}
                  onOpenRestartDialog={handleOpenRestartDialog}
                />
              </MenuPopup>
            </Menu>
          ) : null}

          {onToggleCompanion && !island ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    ref={companionAnchorRef}
                    variant={companionOpen ? "secondary" : "ghost-muted"}
                    size="icon-sm"
                    data-slot="conversation-header-companion"
                    aria-pressed={companionOpen}
                    aria-label={companionLabel}
                    onClick={onToggleCompanion}
                  />
                }
              >
                <IdentificationCard size={15} aria-hidden="true" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{companionLabel}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </header>

      {botId != null ? (
        <RestartSegmentDialog
          open={restartOpen}
          onOpenChange={setRestartOpen}
          botId={botId}
          botName={subject.name}
          projectName={currentProjectTitle}
          domainState={domainState}
          expectedVersion={projection?.expectedVersion ?? (null as EntityVersion | null)}
          onDispatchEnvelope={onDispatchEnvelope}
          onGrantRequired={onGrantRequired}
          onRestarted={onSegmentSwitched}
          createRequestId={createRequestId}
        />
      ) : null}
    </>
  );
}

export function ConnectedConversationHeader({
  environmentId: environmentIdProp,
  botId,
  onGrantRequired,
  visible = true,
  ...props
}: ConnectedConversationHeaderProps) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId =
    environmentIdProp === undefined ? primaryEnvironmentId : environmentIdProp;
  const domain = useExodusDomainProjection(targetEnvironmentId);
  const allProjects = useProjects();
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const [grantBlocker, setGrantBlocker] = useState<ProjectGrantRequiredOutcome | null>(null);
  const envProjects =
    targetEnvironmentId === null
      ? []
      : allProjects.filter((project) => project.environmentId === targetEnvironmentId);

  const dispatchEnvelope = (envelope: CommandEnvelope) => {
    if (targetEnvironmentId === null) {
      return Promise.resolve({
        kind: "error" as const,
        errorTag: "no_environment",
        message: gt("No active environment is connected."),
      });
    }
    return dispatchCommand(targetEnvironmentId, envelope);
  };

  return (
    <>
      <ConversationHeader
        {...props}
        botId={botId}
        domainState={domain.state}
        projects={envProjects}
        companionStatus={
          visible && botId != null && targetEnvironmentId !== null && domain.state.bots[botId] ? (
            domain.status === "ready" ? (
              <MainConversationStatus
                environmentId={targetEnvironmentId}
                domainState={domain.state}
                botId={botId}
              />
            ) : (
              gt("Unknown")
            )
          ) : null
        }
        onGrantRequired={onGrantRequired ?? setGrantBlocker}
        onDispatchEnvelope={dispatchEnvelope}
        createRequestId={() => newExodusRequestId()}
      />
      {onGrantRequired === undefined ? (
        <ProjectGrantConfirmDialog
          blocker={grantBlocker}
          domainState={domain.state}
          onClose={() => setGrantBlocker(null)}
          onDispatchEnvelope={dispatchEnvelope}
          createRequestId={() => newExodusRequestId()}
        />
      ) : null}
    </>
  );
}
