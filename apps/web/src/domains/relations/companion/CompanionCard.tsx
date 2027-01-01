import { useState } from "react";
import { T, useGT } from "gt-react";
import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";

import {
  ArrowCounterClockwise,
  CaretDown,
  CaretRight,
  CaretUpDown,
  Check,
  DotsThree,
  FolderSimple,
  GitFork,
  Gear,
  Lock,
  MinusCircle,
  Wrench,
} from "~/ui/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import { Skeleton } from "~/ui/layout/skeleton";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import {
  FloatingDetailsControl,
  FloatingDetailsDivider,
  FloatingDetailsSection,
} from "~/ui/overlays/FloatingDetailsCard";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { Button } from "~/ui/primitives/button";
import { botNameLines } from "../contacts/contactsTypes";
import { ContextRing } from "./ContextRing";
import type {
  CompanionBotModel,
  CompanionCardProps,
  CompanionSkillSummary,
} from "./companionTypes";
import "./companion.css";

export { ContextRing };

function BotPortrait({ bot }: { readonly bot: CompanionBotModel }) {
  if (bot.portrait) return bot.portrait;
  return (
    <PortraitStage
      src={bot.portraitSrc ?? null}
      alt={bot.portraitAlt ?? bot.displayName}
      variant="headshot"
      size={40}
      shape="soft-round"
      fallbackLabel={bot.displayName}
    />
  );
}

function CompanionLoadingState({ className }: Pick<CompanionCardProps, "className">) {
  return (
    <div aria-busy="true" className={className} data-slot="companion-card" data-status="loading">
      <div data-slot="companion-skeleton-header">
        <Skeleton className="size-10 shrink-0" shape="pill" />
        <div data-slot="companion-skeleton-lines">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-3 w-20" />
        </div>
      </div>
      <FloatingDetailsDivider />
      <div data-slot="companion-skeleton-rows">
        <Skeleton className="h-7 w-full" />
        <Skeleton className="h-7 w-full" />
        <Skeleton className="h-7 w-4/5" />
      </div>
    </div>
  );
}

export function CompanionCard({ bot, status = "ready", ...props }: CompanionCardProps) {
  if (status === "loading") return <CompanionLoadingState className={props.className} />;
  if (status === "error" || status === "empty" || !bot) {
    return <CompanionState {...props} error={status === "error"} />;
  }
  return <CompanionDetails {...props} bot={bot} />;
}

function CompanionState({
  error,
  errorMessage,
  onRetry,
  className,
}: Pick<CompanionCardProps, "errorMessage" | "onRetry" | "className"> & {
  readonly error: boolean;
}) {
  return (
    <div
      className={className}
      data-slot="companion-card"
      data-status={error ? "error" : "empty"}
      role={error ? "alert" : undefined}
    >
      <div data-slot="companion-state-block">
        <div data-slot="companion-state-title">
          {error ? <T>Unable to load companion details</T> : <T>No companion selected</T>}
        </div>
        {error ? (
          <div data-slot="companion-state-description">
            {errorMessage ?? <T>Check the connection and try again.</T>}
          </div>
        ) : null}
        {error && onRetry ? (
          <div>
            <Button onClick={onRetry} size="compact" variant="secondary">
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

type CompanionMenuActions = Pick<
  CompanionCardProps,
  "onCreateFork" | "onSetMainBot" | "onResetConversationView"
>;

function CompanionRecentWork({
  bot,
  onOpenWorker,
  onRetryRecentWork,
}: Pick<CompanionCardProps, "onOpenWorker" | "onRetryRecentWork"> & {
  readonly bot: CompanionBotModel;
}) {
  if (bot.recentWorkStatus === "loading")
    return (
      <FloatingDetailsSection label={<T>Recently completed</T>}>
        <Skeleton className="h-7 w-full" />
      </FloatingDetailsSection>
    );
  if (bot.recentWorkStatus === "error")
    return (
      <FloatingDetailsSection label={<T>Recently completed</T>}>
        <p role="alert">
          <T>Unable to load delegated Workers.</T>
        </p>
        {onRetryRecentWork && (
          <Button onClick={onRetryRecentWork} size="compact" variant="secondary">
            <T>Retry</T>
          </Button>
        )}
      </FloatingDetailsSection>
    );
  if (!bot.recentWork?.length) return null;
  return (
    <FloatingDetailsSection label={<T>Recently completed</T>}>
      {bot.recentWork.map((item) => (
        <FloatingDetailsControl
          part="row"
          key={item.id}
          render={onOpenWorker ? undefined : <div />}
          onClick={onOpenWorker ? () => onOpenWorker(item.id) : undefined}
        >
          <Check aria-hidden="true" size={14} />
          <span data-slot="companion-row-label">{item.title}</span>
          {onOpenWorker && <CaretRight aria-hidden="true" size={13} />}
        </FloatingDetailsControl>
      ))}
    </FloatingDetailsSection>
  );
}

function CompanionDetails({
  bot,
  automationsSlot,
  activeAutomations,
  defaultSkillsExpanded,
  modelInComposer,
  onManageBot,
  onSelectProject,
  onBindProject,
  projectOptions,
  onChooseProject,
  onOpenWorker,
  onRetryRecentWork,
  onSelectSkill,
  onOpenPersona,
  className,
  ...menuActions
}: Omit<CompanionCardProps, "bot" | "status" | "errorMessage" | "onRetry"> & {
  readonly bot: CompanionBotModel;
}) {
  const gt = useGT();
  const [showRules, setShowRules] = useState(false);
  const showAutomation = Boolean(automationsSlot && (menuActions.automationAttention || showRules));
  const hasProject = Boolean(
    bot.project || onSelectProject || onBindProject || (onChooseProject && projectOptions?.length),
  );
  const agreements = onOpenPersona ?? menuActions.onOpenPersonaHistory;
  const { name, byline } = botNameLines(bot.displayName);
  const hasMenu = Boolean(
    menuActions.onCreateFork || menuActions.onSetMainBot || menuActions.onResetConversationView,
  );
  return (
    <div className={className} data-slot="companion-card" data-status="ready">
      <div data-slot="companion-identity">
        <BotPortrait bot={bot} />
        <div data-slot="companion-name">
          <strong>{name}</strong>
          {byline && <span data-slot="companion-byline">{byline}</span>}
          {bot.statusSubtitle &&
            (onManageBot && bot.modelIssue ? (
              <button type="button" data-slot="companion-model-issue" onClick={onManageBot}>
                {bot.statusSubtitle} · {gt("Choose model")}
              </button>
            ) : (
              <span data-slot="companion-meta">{bot.statusSubtitle}</span>
            ))}
        </div>
        {((!modelInComposer && bot.contextUsage) || onManageBot || hasMenu) && (
          <div data-slot="companion-actions">
            {!modelInComposer && bot.contextUsage && <ContextRing usage={bot.contextUsage} />}
            {onManageBot && (
              <FloatingDetailsControl
                part="icon"
                data-slot="companion-configure-btn"
                aria-label={gt("Configure {name}", { name: bot.displayName })}
                onClick={onManageBot}
              >
                <Gear aria-hidden="true" size={16} />
              </FloatingDetailsControl>
            )}
            {hasMenu && <CompanionMenu {...menuActions} name={bot.displayName} />}
          </div>
        )}
      </div>
      {showAutomation && <div data-slot="companion-automations-slot">{automationsSlot}</div>}
      {bot.runningWorkers.length > 0 && (
        <CompanionWorkers bot={bot} onOpenWorker={onOpenWorker} workers={bot.runningWorkers} />
      )}
      <CompanionRecentWork
        bot={bot}
        onOpenWorker={onOpenWorker}
        onRetryRecentWork={onRetryRecentWork}
      />
      {hasProject && (
        <CompanionProject
          bot={bot}
          onBindProject={onBindProject}
          onChooseProject={onChooseProject}
          onSelectProject={onSelectProject}
          projectOptions={projectOptions}
        />
      )}
      {!showAutomation && activeAutomations && activeAutomations.length > 0 && (
        <FloatingDetailsSection label={<T>Ongoing automations</T>}>
          {activeAutomations.map((rule) => (
            <FloatingDetailsControl
              key={rule.id}
              part="row"
              onClick={rule.open ?? (() => setShowRules(true))}
            >
              <span data-slot="companion-row-label">{rule.title}</span>
              <CaretRight aria-hidden="true" size={13} />
            </FloatingDetailsControl>
          ))}
        </FloatingDetailsSection>
      )}
      {defaultSkillsExpanded && (
        <CompanionSkills
          defaultSkillsExpanded
          onSelectSkill={onSelectSkill}
          skills={bot.skills}
          skillsStatus={bot.skillsStatus}
        />
      )}
      {(agreements || (automationsSlot && !menuActions.automationAttention)) && (
        <div data-slot="companion-links">
          {agreements && (
            <button type="button" onClick={agreements}>
              <T>Long-Term Agreements</T>
            </button>
          )}
          {automationsSlot && !menuActions.automationAttention && (
            <button
              type="button"
              aria-expanded={showAutomation}
              onClick={() => setShowRules(!showRules)}
            >
              <T>Automations</T>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CompanionMenu({
  name,
  onCreateFork,
  onSetMainBot,
  onResetConversationView,
}: CompanionMenuActions & {
  readonly name: string;
}) {
  const gt = useGT();
  const hasPrimaryActions = Boolean(onCreateFork || onSetMainBot);
  return (
    <Menu>
      <MenuTrigger
        render={
          <FloatingDetailsControl
            aria-label={gt("More actions for {name}", { name })}
            data-slot="companion-overflow-trigger"
            part="icon"
          />
        }
      >
        <DotsThree aria-hidden="true" size={15} weight="regular" />
      </MenuTrigger>
      <MenuPopup align="end">
        {onCreateFork ? (
          <MenuItem onClick={onCreateFork}>
            <GitFork aria-hidden="true" size={15} weight="regular" />
            <MenuItemLabel>
              <T>New Fork</T>
            </MenuItemLabel>
          </MenuItem>
        ) : null}
        {onSetMainBot ? (
          <MenuItem onClick={onSetMainBot}>
            <Check aria-hidden="true" size={15} weight="regular" />
            <MenuItemLabel>
              <T>Set as main</T>
            </MenuItemLabel>
          </MenuItem>
        ) : null}
        {hasPrimaryActions && onResetConversationView ? <MenuSeparator /> : null}
        {onResetConversationView ? (
          <MenuItem onClick={onResetConversationView}>
            <ArrowCounterClockwise aria-hidden="true" size={15} weight="regular" />
            <MenuItemLabel>
              <T>Reset conversation view</T>
            </MenuItemLabel>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function CompanionProject({
  bot,
  onSelectProject,
  onBindProject,
  projectOptions,
  onChooseProject,
}: Pick<
  CompanionCardProps,
  "onSelectProject" | "onBindProject" | "projectOptions" | "onChooseProject"
> & {
  readonly bot: CompanionBotModel;
}) {
  const gt = useGT();
  const selectProject = bot.project ? onSelectProject : (onBindProject ?? onSelectProject);
  const hasProjectDropdown =
    Boolean(onChooseProject) && ((projectOptions?.length ?? 0) > 0 || bot.project !== null);
  return (
    <FloatingDetailsSection label={gt("Main conversation work location")}>
      {hasProjectDropdown && onChooseProject ? (
        <Menu>
          <MenuTrigger
            render={
              <FloatingDetailsControl
                data-bound={Boolean(bot.project)}
                data-slot="companion-project-row"
                part="row"
                tone={bot.project ? "default" : "muted"}
              />
            }
          >
            <FolderSimple aria-hidden="true" size={15} weight="regular" />
            <span data-slot="companion-row-label">
              {bot.project?.name ?? <T>Select project</T>}
            </span>
            <CaretUpDown
              aria-hidden="true"
              data-slot="companion-trailing-icon"
              size={14}
              weight="regular"
            />
          </MenuTrigger>
          <MenuPopup align="end">
            {(projectOptions ?? []).map((option) => (
              <MenuItem
                key={option.id}
                disabled={option.active}
                onClick={() => onChooseProject(option.id)}
              >
                <FolderSimple aria-hidden="true" size={14} weight="regular" />
                <MenuItemLabel>{option.name}</MenuItemLabel>
                {option.access === "work" ? (
                  <T>Can work</T>
                ) : option.access === "read" ? (
                  <T>Read only</T>
                ) : null}
                {option.active ? (
                  <Check aria-hidden="true" size={13} weight="bold" />
                ) : option.needsGrant ? (
                  <Lock aria-label={gt("Requires project access")} size={13} weight="regular" />
                ) : null}
              </MenuItem>
            ))}
            {bot.project !== null ? (
              <>
                {(projectOptions?.length ?? 0) > 0 ? <MenuSeparator /> : null}
                <MenuItem onClick={() => onChooseProject(null)}>
                  <MinusCircle aria-hidden="true" size={14} weight="regular" />
                  <MenuItemLabel>
                    <T>Detach project</T>
                  </MenuItemLabel>
                </MenuItem>
              </>
            ) : null}
            {onBindProject ? (
              <>
                <MenuSeparator />
                <MenuItem onClick={onBindProject}>
                  <MenuItemLabel>
                    <T>Project permissions…</T>
                  </MenuItemLabel>
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : bot.project || selectProject ? (
        <FloatingDetailsControl
          className={selectProject ? undefined : "cursor-default"}
          data-bound={Boolean(bot.project)}
          data-slot="companion-project-row"
          onClick={selectProject}
          part="row"
          render={selectProject ? undefined : <div />}
          tone={bot.project ? "default" : "muted"}
        >
          <FolderSimple aria-hidden="true" size={15} weight="regular" />
          <span data-slot="companion-row-label">
            {bot.project?.name ?? (onBindProject ? <T>Project access</T> : <T>Select project</T>)}
          </span>
          {selectProject ? (
            <CaretRight
              aria-hidden="true"
              data-slot="companion-trailing-icon"
              size={14}
              weight="regular"
            />
          ) : null}
        </FloatingDetailsControl>
      ) : null}
    </FloatingDetailsSection>
  );
}

export function CompanionWorkers({
  bot,
  workers,
  onOpenWorker,
}: Pick<CompanionCardProps, "onOpenWorker"> & {
  readonly workers: CompanionBotModel["runningWorkers"];
  readonly bot?: Pick<CompanionBotModel, "portraitSrc" | "displayName">;
}) {
  const gt = useGT();
  return (
    <>
      <FloatingDetailsDivider />
      <FloatingDetailsSection data-slot="companion-workers-section" label={<T>Running workers</T>}>
        {workers.map((worker) => {
          const name = worker.responsibleBotName ?? bot?.displayName;
          return (
            <FloatingDetailsControl
              className={onOpenWorker ? undefined : "cursor-default"}
              data-slot="companion-worker-row"
              key={worker.id}
              onClick={onOpenWorker ? () => onOpenWorker(worker.id) : undefined}
              part="row"
              render={onOpenWorker ? undefined : <div />}
            >
              <WorkerAvatar
                size="sm"
                running={worker.state === "running"}
                model={worker.modelLabel}
                ariaLabel={gt("Worker")}
                {...(name && { responsibleBotName: name })}
              />
              <span data-slot="companion-row-label">
                {worker.title}
                {worker.workCopyLabel && (
                  <small data-relation="worker-copy-label">{worker.workCopyLabel}</small>
                )}
              </span>
              <span data-ex-tabular="" data-slot="companion-meta">
                {worker.elapsedLabel}
              </span>
            </FloatingDetailsControl>
          );
        })}
      </FloatingDetailsSection>
    </>
  );
}

function CompanionSkills({
  skills,
  skillsStatus = "ready",
  defaultSkillsExpanded,
  onSelectSkill,
}: Pick<CompanionCardProps, "defaultSkillsExpanded" | "onSelectSkill"> & {
  readonly skills: CompanionBotModel["skills"];
  readonly skillsStatus?: CompanionBotModel["skillsStatus"];
}) {
  return (
    <Collapsible defaultOpen={defaultSkillsExpanded}>
      <CollapsibleTrigger
        render={<FloatingDetailsControl data-slot="companion-skills-trigger" part="row" />}
      >
        <Wrench aria-hidden="true" size={15} weight="regular" />
        <span data-slot="companion-row-label">
          <T>Skills</T>
        </span>
        <CaretDown aria-hidden="true" data-slot="companion-chevron" size={14} weight="regular" />
      </CollapsibleTrigger>
      <CollapsiblePanel data-slot="companion-skills-panel">
        <div data-slot="companion-skills-list">
          {skillsStatus !== "ready" ? (
            <div data-slot="companion-muted-note" role="status">
              {skillsStatus === "loading" ? (
                <T>Loading skills…</T>
              ) : skillsStatus === "unavailable" ? (
                <T>Skills unavailable</T>
              ) : (
                <T>Skill catalog is stale and refreshing.</T>
              )}
            </div>
          ) : null}
          {skills.length === 0 && skillsStatus === "ready" ? (
            <div data-slot="companion-muted-note">
              <T>No skills attached</T>
            </div>
          ) : null}
          {skills.map((skill) => (
            <SkillItem key={skill.id} onSelectSkill={onSelectSkill} skill={skill} />
          ))}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function SkillItem({
  skill,
  onSelectSkill,
}: Pick<CompanionCardProps, "onSelectSkill"> & { readonly skill: CompanionSkillSummary }) {
  const content = (
    <>
      <span data-slot="companion-skill-name">{skill.name}</span>
      {skill.summary ? <span data-slot="companion-skill-summary">{skill.summary}</span> : null}
    </>
  );
  const data = { "data-enabled": skill.enabled !== false, "data-slot": "companion-skill-item" };
  return onSelectSkill ? (
    <button {...data} onClick={() => onSelectSkill(skill.id)} type="button">
      {content}
    </button>
  ) : (
    <div {...data}>{content}</div>
  );
}
