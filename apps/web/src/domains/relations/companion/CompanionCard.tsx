import { T, useGT } from "gt-react";
import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";

import {
  ArrowCounterClockwise,
  CaretDown,
  CaretRight,
  CaretUpDown,
  Clock,
  Cpu,
  DotsThree,
  FolderSimple,
  Gear,
  GitFork,
  IdentificationCard,
  Robot,
  Wrench,
} from "~/ui/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import { Skeleton } from "~/ui/layout/skeleton";
import {
  FloatingDetailsControl,
  FloatingDetailsDivider,
  FloatingDetailsHeader,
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

function BotPortrait({ bot }: { readonly bot: CompanionBotModel }) {
  if (bot.portrait) return bot.portrait;
  if (bot.portraitSrc) {
    return <img alt={bot.portraitAlt ?? bot.displayName} src={bot.portraitSrc} />;
  }
  return (
    <span aria-hidden="true" data-slot="companion-portrait-fallback">
      <Robot size={20} weight="regular" />
    </span>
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
            <Button onClick={onRetry} size="compact" variant="outline">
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
  "onManageBot" | "onOpenPersonaHistory" | "onCreateFork" | "onResetConversationView"
>;

function CompanionDetails({
  bot,
  automationsSlot,
  defaultSkillsExpanded,
  onSelectModel,
  onSelectProject,
  onBindProject,
  onOpenWorker,
  onSelectSkill,
  onOpenPersona,
  className,
  ...menuActions
}: Omit<CompanionCardProps, "bot" | "status" | "errorMessage" | "onRetry"> & {
  readonly bot: CompanionBotModel;
}) {
  const gt = useGT();
  const hasMenu =
    menuActions.onManageBot ||
    menuActions.onOpenPersonaHistory ||
    menuActions.onCreateFork ||
    menuActions.onResetConversationView;

  return (
    <div className={className} data-slot="companion-card" data-status="ready">
      <FloatingDetailsHeader
        actions={
          <>
            {menuActions.onManageBot && (
              <FloatingDetailsControl
                part="icon"
                aria-label={gt("Configure {name}", { name: bot.displayName })}
                onClick={menuActions.onManageBot}
              >
                <Gear size={16} />
              </FloatingDetailsControl>
            )}
            {hasMenu && <CompanionMenu {...menuActions} name={bot.displayName} />}
          </>
        }
        portrait={<BotPortrait bot={bot} />}
        subtitle={bot.statusSubtitle}
        title={bot.displayName}
      />

      <FloatingDetailsDivider />
      <CompanionModelAndProject
        bot={bot}
        onBindProject={onBindProject}
        onSelectModel={onSelectModel}
        onSelectProject={onSelectProject}
      />

      {bot.runningWorkers.length > 0 ? (
        <CompanionWorkers bot={bot} onOpenWorker={onOpenWorker} workers={bot.runningWorkers} />
      ) : null}

      {automationsSlot ? (
        <>
          <FloatingDetailsDivider />
          <div data-slot="companion-automations-slot">{automationsSlot}</div>
        </>
      ) : null}

      <FloatingDetailsDivider />
      <FloatingDetailsSection>
        <CompanionSkills
          defaultSkillsExpanded={defaultSkillsExpanded}
          onSelectSkill={onSelectSkill}
          skills={bot.skills}
        />
        <CompanionPersona onOpenPersona={onOpenPersona} persona={bot.persona} />
      </FloatingDetailsSection>
    </div>
  );
}

function CompanionMenu({
  name,
  onManageBot,
  onOpenPersonaHistory,
  onCreateFork,
  onResetConversationView,
}: CompanionMenuActions & { readonly name: string }) {
  const gt = useGT();
  const hasPrimaryActions = onManageBot || onOpenPersonaHistory || onCreateFork;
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
        {onManageBot ? (
          <MenuItem onClick={onManageBot}>
            <Gear aria-hidden="true" size={15} weight="regular" />
            <MenuItemLabel>
              <T>Manage Bot</T>
            </MenuItemLabel>
          </MenuItem>
        ) : null}
        {onOpenPersonaHistory ? (
          <MenuItem onClick={onOpenPersonaHistory}>
            <Clock aria-hidden="true" size={15} weight="regular" />
            <MenuItemLabel>
              <T>Persona history</T>
            </MenuItemLabel>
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

function CompanionModelAndProject({
  bot,
  onSelectModel,
  onSelectProject,
  onBindProject,
}: Pick<CompanionCardProps, "onSelectModel" | "onSelectProject" | "onBindProject"> & {
  readonly bot: CompanionBotModel;
}) {
  const selectProject = bot.project ? onSelectProject : (onBindProject ?? onSelectProject);
  return (
    <FloatingDetailsSection>
      <FloatingDetailsControl
        className={onSelectModel ? undefined : "cursor-default"}
        data-slot="companion-model-row"
        onClick={onSelectModel}
        part="row"
        render={onSelectModel ? undefined : <div />}
      >
        <Cpu aria-hidden="true" size={15} weight="regular" />
        <span data-slot="companion-row-label">
          <span>{bot.modelLabel}</span>
          {bot.effortLabel ? (
            <span data-slot="companion-effort-label"> · {bot.effortLabel}</span>
          ) : null}
        </span>
        <ContextRing usage={bot.contextUsage} />
      </FloatingDetailsControl>
      {bot.project || selectProject ? (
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
          {bot.project && selectProject ? (
            <CaretUpDown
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
          const portrait = worker.responsibleBotPortraitSrc ?? bot?.portraitSrc;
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
                ariaLabel={gt("Worker")}
                {...(portrait && { responsibleBotPortraitSrc: portrait })}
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
  defaultSkillsExpanded,
  onSelectSkill,
}: Pick<CompanionCardProps, "defaultSkillsExpanded" | "onSelectSkill"> & {
  readonly skills: CompanionBotModel["skills"];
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
          {skills.length === 0 ? (
            <div data-slot="companion-muted-note">
              <T>No skills attached</T>
            </div>
          ) : (
            skills.map((skill) => (
              <SkillItem key={skill.id} onSelectSkill={onSelectSkill} skill={skill} />
            ))
          )}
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

function CompanionPersona({
  persona,
  onOpenPersona,
}: Pick<CompanionCardProps, "onOpenPersona"> & { readonly persona: CompanionBotModel["persona"] }) {
  const gt = useGT();
  if (!persona?.summary && !onOpenPersona) return null;
  return (
    <FloatingDetailsControl
      aria-label={
        persona?.summary
          ? gt("Persona: {summary}", { summary: persona.summary })
          : gt("Read persona document")
      }
      className={onOpenPersona ? undefined : "cursor-default"}
      data-slot="companion-persona-row"
      onClick={onOpenPersona}
      part="row"
      render={onOpenPersona ? undefined : <div />}
    >
      <IdentificationCard aria-hidden="true" size={15} weight="regular" />
      <span data-slot="companion-persona-summary">
        {persona?.summary || <T>Read persona document</T>}
      </span>
      {onOpenPersona ? (
        <CaretRight
          aria-hidden="true"
          data-slot="companion-trailing-icon"
          size={14}
          weight="regular"
        />
      ) : null}
    </FloatingDetailsControl>
  );
}
