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
  "onSelectModel" | "onCreateFork" | "onSetMainBot" | "onResetConversationView"
>;

function CompanionDetails({
  bot,
  automationsSlot,
  defaultSkillsExpanded,
  modelInComposer,
  onManageBot,
  onSelectModel,
  onSelectProject,
  onBindProject,
  projectOptions,
  onChooseProject,
  onOpenWorker,
  onSelectSkill,
  onOpenPersona,
  className,
  ...menuActions
}: Omit<CompanionCardProps, "bot" | "status" | "errorMessage" | "onRetry"> & {
  readonly bot: CompanionBotModel;
}) {
  const gt = useGT();
  const [panel, setPanel] = useState<"project" | "automation" | null>(null);
  const showAutomation = Boolean(
    automationsSlot && (menuActions.automationAttention || panel === "automation"),
  );
  const hasProject = Boolean(onBindProject || onChooseProject || onSelectProject || bot.project);
  const agreements = onOpenPersona ?? menuActions.onOpenPersonaHistory;
  const divider = bot.displayName.indexOf(" · ");
  const hasByline = divider > 0 && divider + 3 < bot.displayName.length;
  const hasMenu = Boolean(
    (hasProject && !bot.project) ||
    onSelectModel ||
    menuActions.onCreateFork ||
    menuActions.onSetMainBot ||
    menuActions.onResetConversationView,
  );
  return (
    <div className={className} data-slot="companion-card" data-status="ready">
      <div data-slot="companion-identity">
        <BotPortrait bot={bot} />
        <strong>{hasByline ? bot.displayName.slice(0, divider) : bot.displayName}</strong>
        {hasByline && (
          <span data-slot="companion-byline">{bot.displayName.slice(divider + 3)}</span>
        )}
        {bot.modelId && !bot.modelIssue && (
          <span data-slot="companion-default-model">
            {gt("Default model")} · {bot.modelLabel}
            {bot.effortLabel && <> · {bot.effortLabel}</>}
          </span>
        )}
        {!modelInComposer && bot.contextUsage && <ContextRing usage={bot.contextUsage} />}
        {bot.statusSubtitle &&
          (onSelectModel && bot.modelIssue ? (
            <button type="button" data-slot="companion-model-issue" onClick={onSelectModel}>
              {bot.statusSubtitle} · {gt("Choose model")}
            </button>
          ) : (
            <span data-slot="companion-meta">{bot.statusSubtitle}</span>
          ))}
        <div data-slot="companion-actions">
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
          {hasMenu && (
            <CompanionMenu
              {...menuActions}
              name={bot.displayName}
              onSelectModel={onSelectModel}
              onLocation={
                hasProject && !bot.project
                  ? () => setPanel(panel === "project" ? null : "project")
                  : undefined
              }
            />
          )}
        </div>
      </div>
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
              onClick={() => setPanel(panel === "automation" ? null : "automation")}
            >
              <T>Automations</T>
            </button>
          )}
        </div>
      )}
      {showAutomation && <div data-slot="companion-automations-slot">{automationsSlot}</div>}
      {bot.runningWorkers.length > 0 && (
        <CompanionWorkers bot={bot} onOpenWorker={onOpenWorker} workers={bot.runningWorkers} />
      )}
      {(bot.project || panel === "project") && (
        <CompanionProject
          bot={bot}
          onBindProject={onBindProject}
          onChooseProject={onChooseProject}
          onSelectProject={onSelectProject}
          projectOptions={projectOptions}
        />
      )}
      {defaultSkillsExpanded && (
        <CompanionSkills
          defaultSkillsExpanded
          onSelectSkill={onSelectSkill}
          skills={bot.skills}
          skillsStatus={bot.skillsStatus}
        />
      )}
    </div>
  );
}

function CompanionMenu({
  name,
  onLocation,
  onSelectModel,
  onCreateFork,
  onSetMainBot,
  onResetConversationView,
}: CompanionMenuActions & {
  readonly name: string;
  onLocation: (() => void) | undefined;
}) {
  const gt = useGT();
  const hasPrimaryActions = Boolean(onLocation || onSelectModel || onCreateFork || onSetMainBot);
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
        {onLocation && (
          <MenuItem onClick={onLocation}>
            <MenuItemLabel>{gt("Main conversation work location")}</MenuItemLabel>
          </MenuItem>
        )}
        {onSelectModel ? (
          <MenuItem onClick={onSelectModel}>
            <MenuItemLabel>{gt("Change model in settings")}</MenuItemLabel>
          </MenuItem>
        ) : null}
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
            <span data-slot="companion-row-label">{bot.project?.name ?? <T>Bind project</T>}</span>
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
            {selectProject ? (
              <>
                <MenuSeparator />
                <MenuItem onClick={selectProject}>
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
          <span data-slot="companion-row-label">{bot.project?.name ?? <T>Bind project</T>}</span>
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
