import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { SegmentSwitchSuccess } from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { BotId, EntityVersion } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useState, type ReactNode, type Ref } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { RoomAvatarStack, type RoomAvatarMember } from "~/domains/relations/avatar/RoomAvatarStack";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/state/exodus";
import {
  ArrowBendUpLeft,
  CaretDown,
  DotsThree,
  FolderSimple,
  GitFork,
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
import { HeaderSegmentMenuItems } from "./HeaderSegmentMenus";
import { ProjectGrantConfirmDialog } from "./ProjectGrantConfirmDialog";
import { RestartSegmentDialog } from "./RestartSegmentDialog";
import "./header.css";

export type { ProjectGrantConfirmDialogProps } from "./ProjectGrantConfirmDialog";
export type { ProjectGrantRequiredOutcome } from "./headerTypes";

export type ConversationHeaderSubject =
  | {
      readonly kind: "bot";
      readonly name: string;
      readonly avatar?: string | null | undefined;
    }
  | {
      readonly kind: "room";
      readonly name: string;
      readonly members: readonly RoomAvatarMember[];
      readonly coordinatorId?: string | null | undefined;
    }
  | {
      readonly kind: "fork";
      readonly name: string;
      readonly sourceName?: string | undefined;
      readonly avatar?: string | null | undefined;
    };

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
  readonly companionOpen?: boolean | undefined;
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
  "domainState" | "projects" | "onDispatchEnvelope" | "createRequestId"
> {
  readonly environmentId?: ReturnType<typeof usePrimaryEnvironmentId> | undefined;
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

function SubjectAvatar({ subject }: { readonly subject: ConversationHeaderSubject }) {
  switch (subject.kind) {
    case "bot":
      return (
        <NeighborAvatar
          variant="headshot"
          size={24}
          avatar={subject.avatar ?? null}
          name={subject.name}
          decorative
        />
      );
    case "room":
      return (
        <RoomAvatarStack
          members={subject.members}
          coordinatorId={subject.coordinatorId ?? null}
          size={22}
          maxVisible={3}
          surface="canvas"
          decorative
        />
      );
    case "fork":
      return <GitFork size={14} weight="regular" aria-hidden="true" />;
  }
}

export function ConversationHeader({
  botId = null,
  domainState,
  projects,
  subject: subjectProp,
  projectName: projectNameProp,
  backCrumb,
  contextSlot,
  companionOpen = false,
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
  // Main 1:1 conversation headers stay serene and icon-free on the right;
  // search stays on Cmd/Ctrl+F and segment actions live on the project pill when mounted.
  const isMainSubject = subject.kind === "bot";
  const showRightSearch = !isMainSubject && onOpenSearch !== undefined;
  const showSegmentMenu = !isMainSubject && projection !== null && botId != null;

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
  const handleSubjectClick = onOpenCompanion ?? onToggleCompanion;

  return (
    <>
      <header data-slot="conversation-header" data-subject-kind={subject.kind}>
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

          {handleSubjectClick ? (
            <button
              type="button"
              data-slot="conversation-header-subject"
              aria-pressed={companionOpen}
              onClick={handleSubjectClick}
            >
              <SubjectAvatar subject={subject} />
              <span data-slot="conversation-header-title">{subject.name}</span>
            </button>
          ) : (
            <div data-slot="conversation-header-subject">
              <SubjectAvatar subject={subject} />
              <span data-slot="conversation-header-title">{subject.name}</span>
            </div>
          )}

          {currentProjectTitle !== null ? (
            projection !== null ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      data-slot="conversation-header-project"
                      aria-label={gt("Project context: {name}", { name: currentProjectTitle })}
                    />
                  }
                >
                  <FolderSimple size={13} aria-hidden="true" />
                  <span data-slot="conversation-header-project-name">{currentProjectTitle}</span>
                  <CaretDown size={11} aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="start" side="bottom">
                  <HeaderSegmentMenuItems
                    projection={projection}
                    actionPending={actionPending}
                    insideProjectCapsule
                    onSelectProject={handleSelectProject}
                    onReturnToProjectless={handleReturnToProjectless}
                    onOpenNewSegment={handleOpenNewSegment}
                    onRestoreSegment={handleRestoreSegment}
                    onOpenRestartDialog={handleOpenRestartDialog}
                  />
                </MenuPopup>
              </Menu>
            ) : (
              <span data-slot="conversation-header-project">
                <FolderSimple size={13} aria-hidden="true" />
                <span data-slot="conversation-header-project-name">{currentProjectTitle}</span>
              </span>
            )
          ) : projection !== null && isMainSubject ? (
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    data-slot="conversation-header-project"
                    data-projectless="true"
                    aria-label={gt("Attach project or manage segments")}
                  />
                }
              >
                <FolderSimple size={13} aria-hidden="true" />
                <span data-slot="conversation-header-project-name">
                  <T>Attach project</T>
                </span>
                <CaretDown size={11} aria-hidden="true" />
              </MenuTrigger>
              <MenuPopup align="start" side="bottom">
                <HeaderSegmentMenuItems
                  projection={projection}
                  actionPending={actionPending}
                  insideProjectCapsule={false}
                  onSelectProject={handleSelectProject}
                  onReturnToProjectless={handleReturnToProjectless}
                  onOpenNewSegment={handleOpenNewSegment}
                  onRestoreSegment={handleRestoreSegment}
                  onOpenRestartDialog={handleOpenRestartDialog}
                />
              </MenuPopup>
            </Menu>
          ) : null}

          {contextSlot ? <div data-slot="conversation-header-context">{contextSlot}</div> : null}
        </div>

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
                    aria-label={gt("Segment and project actions")}
                  />
                }
              >
                <DotsThree size={16} weight="regular" aria-hidden="true" />
              </MenuTrigger>
              <MenuPopup align="end" side="bottom">
                <HeaderSegmentMenuItems
                  projection={projection}
                  actionPending={actionPending}
                  insideProjectCapsule={false}
                  onSelectProject={handleSelectProject}
                  onReturnToProjectless={handleReturnToProjectless}
                  onOpenNewSegment={handleOpenNewSegment}
                  onRestoreSegment={handleRestoreSegment}
                  onOpenRestartDialog={handleOpenRestartDialog}
                />
              </MenuPopup>
            </Menu>
          ) : null}

          {onToggleCompanion ? (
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
