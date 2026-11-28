import { useLayoutEffect, useRef, useState } from "react";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { observeResize } from "~/lib/observeResize";
import {
  BookOpen,
  CaretDown,
  CaretRight,
  Check,
  Clock,
  DotsThree,
  FolderOpen,
  GitFork,
  IdentificationCard,
  Lightning,
  PencilSimple,
  PushPin,
  Robot,
  ShieldCheck,
} from "~/ui/icons";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/ui/overlays/dialog";
import {
  FLOATING_DETAILS_CARD_GAP,
  FLOATING_DETAILS_CARD_WIDTH,
  FloatingDetailsCard,
  FloatingDetailsControl,
  FloatingDetailsDivider,
  FloatingDetailsHeader,
  FloatingDetailsSection,
  resolveFloatingDetailsCardLayout,
} from "~/ui/overlays/FloatingDetailsCard";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Switch } from "~/ui/primitives/switch";

import {
  resolveEffectiveEffort,
  resolveEffortIndicator,
  resolveModelBySlug,
} from "./composer/modelCatalog";
import { EffortDots, ProviderMark } from "./composer/ProviderMarks";
import { FirstMeeting } from "./SceneEmptyOptionC";
import { StudyConversation } from "./SceneStudyChat";
import { readSpecimenGrants, SPECIMEN_PROJECTS } from "./settings/settingsData";
import { SpecimenShell } from "./SpecimenShell";
import {
  type Bilingual,
  COPY,
  neighbor,
  pick,
  SPECIMEN_FORKS,
  SPECIMEN_MESSAGES,
  type SpecimenContext,
  type SpecimenLocale,
} from "./specimenData";

const HEADER_HEIGHT = 48;
const COMPOSER_CLEARANCE = 148;
const READING_COLUMN = 680;
const DOCK_MIN_CONTENT_WIDTH = 440;
const COLUMN_MARGIN = 24;

const SKILLS: readonly Bilingual[] = [
  { zh: "写作润色", en: "Writing polish" },
  { zh: "书目推荐", en: "Book picks" },
  { zh: "代码审阅", en: "Code review" },
  { zh: "资料检索", en: "Research" },
  { zh: "笔记整理", en: "Note taking" },
];

const CONTEXT_USED = 56_420;
const CONTEXT_CAPACITY = 200_000;
const CONTEXT_USED_PCT = Math.round((CONTEXT_USED / CONTEXT_CAPACITY) * 100);
const CONTEXT_COMPACT_TICK_PCT = 80;
const PERSONA_TEXT = {
  zh: "陪你读书、整理笔记和权衡技术方案。遇到需要取舍的事，先说明理由，再由你决定。",
  en: "Read together, organize notes, and weigh technical options. Explain the trade-offs and leave the decision to you.",
};
const NO_PROJECT = { zh: "无项目 · 日常书房", en: "No project · Study" };
const MANAGEMENT_LABELS = {
  profile: { zh: "完整资料与管理", en: "Profile & management" },
  persona: { zh: "人格正文与版本历史", en: "Persona & version history" },
  skills: COPY.manageSkills,
  archive: COPY.archive,
};
type ManagementView = keyof typeof MANAGEMENT_LABELS;

function CompanionCardBody({
  context,
  skills,
  onOpenManagement,
  onJumpBranch,
}: {
  readonly context: SpecimenContext;
  readonly skills: readonly Bilingual[];
  readonly onOpenManagement: (view: ManagementView) => void;
  readonly onJumpBranch: (branchId: string) => boolean;
}) {
  const { locale, models } = context;
  const [branchesExpanded, setBranchesExpanded] = useState(false);
  const [jumpFailed, setJumpFailed] = useState(false);
  const [personaPeek, setPersonaPeek] = useState(false);

  const companion = neighbor("mira");
  const activeModel = resolveModelBySlug(models.catalog, models.activeSlug);
  const activeEffort = resolveEffectiveEffort(activeModel, models.effortId);
  const effortIndicator = resolveEffortIndicator(activeModel, activeEffort);
  const effortLabel = activeEffort ? pick(activeEffort.name, "en") : null;
  const grantedIds = new Set(
    readSpecimenGrants()
      .filter(({ botId }) => botId === "mira")
      .map(({ projectId }) => projectId),
  );
  const projects = SPECIMEN_PROJECTS.filter(({ id }) => grantedIds.has(id));
  const activeProject = projects.find(({ id }) => id === models.activeProjectId) ?? null;
  const grantsLabel = pick(
    { zh: `已准入 ${projects.length}`, en: `${projects.length} granted` },
    locale,
  );

  return (
    <>
      <FloatingDetailsHeader
        portrait={
          <span data-sp="card-portrait" data-ex-avatar-stage="">
            <img src={companion.headshot.src} alt="" />
          </span>
        }
        title={
          <span data-sp="card-title-row">
            <span>{companion.displayName}</span>
            <PushPin
              aria-label={pick(COPY.pinned, locale)}
              size={11}
              weight="fill"
              data-sp="card-pin"
            />
          </span>
        }
        subtitle={
          <>
            <span aria-hidden data-sp="card-presence" />
            {pick({ zh: "就绪 · 1 项后台已完成", en: "Ready · 1 background task done" }, locale)}
          </>
        }
        actions={
          <Menu>
            <MenuTrigger
              render={
                <FloatingDetailsControl part="icon" aria-label={pick(COPY.moreActions, locale)} />
              }
            >
              <DotsThree aria-hidden weight="bold" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => onOpenManagement("profile")}>
                <PencilSimple aria-hidden size={15} />
                {pick(MANAGEMENT_LABELS.profile, locale)}
              </MenuItem>
              <MenuItem onClick={() => onOpenManagement("persona")}>
                <IdentificationCard aria-hidden size={15} />
                {pick(MANAGEMENT_LABELS.persona, locale)}
              </MenuItem>
              <MenuItem onClick={() => onOpenManagement("skills")}>
                <Lightning aria-hidden size={15} />
                {pick(MANAGEMENT_LABELS.skills, locale)}
              </MenuItem>
              <MenuItem onClick={() => context.onOpenSettingsSection?.("projects")}>
                <ShieldCheck aria-hidden size={15} />
                {pick({ zh: "项目准入管理", en: "Manage project grants" }, locale)}
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => onOpenManagement("archive")}>
                <FolderOpen aria-hidden size={15} />
                {pick(MANAGEMENT_LABELS.archive, locale)}
              </MenuItem>
            </MenuPopup>
          </Menu>
        }
      />

      <FloatingDetailsSection>
        <Tooltip>
          <TooltipTrigger
            render={
              <FloatingDetailsControl
                data-sp="card-model-row"
                onClick={() => context.onOpenSettingsSection?.("models")}
              />
            }
          >
            <ProviderMark id={activeModel.subProvider} size={14} />
            <span data-sp="card-row-label">{activeModel.name}</span>
            <span data-sp="card-model-meta">
              {models.effortDisplay === "label" ? (
                effortLabel
              ) : effortIndicator ? (
                <span role="img" aria-label={effortLabel ?? undefined}>
                  <EffortDots {...effortIndicator} size="xs" />
                </span>
              ) : null}
            </span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={8}>
            {pick(
              {
                zh: "Mira 的 Pi 默认模型。分支中的模型选择仅用于该分支。",
                en: "Mira’s default Pi model. Model changes in a fork apply to that fork.",
              },
              locale,
            )}
          </TooltipPopup>
        </Tooltip>

        <Menu>
          <MenuTrigger
            render={
              <FloatingDetailsControl
                data-sp="card-project-row"
                tone={activeProject ? "default" : "muted"}
              />
            }
          >
            <FolderOpen aria-hidden weight="light" />
            <span data-sp="card-row-label">
              {activeProject?.name ?? pick(NO_PROJECT, locale)}
              {activeProject ? (
                <span data-sp="card-project-context">
                  {pick({ zh: "延续最近段", en: "Latest segment" }, locale)}
                </span>
              ) : null}
            </span>
            <span data-sp="card-meta">{grantsLabel}</span>
            <CaretDown aria-hidden size={11} />
          </MenuTrigger>
          <MenuPopup align="end" sideOffset={6}>
            <MenuItem onClick={() => models.onActiveProjectChange(null)}>
              <span data-sp="picker-item-main">{pick(NO_PROJECT, locale)}</span>
              {activeProject === null ? <Check aria-hidden size={13} /> : null}
            </MenuItem>
            {projects.length > 0 ? (
              <MenuGroup>
                <MenuGroupLabel>{grantsLabel}</MenuGroupLabel>
                {projects.map((project) => (
                  <MenuItem
                    key={project.id}
                    onClick={() => models.onActiveProjectChange(project.id)}
                  >
                    <span data-sp="card-project-opt">
                      <span>{project.name}</span>
                      <span data-sp="picker-item-sub">{pick(project.lastSegment, locale)}</span>
                    </span>
                    {activeProject?.id === project.id ? <Check aria-hidden size={13} /> : null}
                  </MenuItem>
                ))}
              </MenuGroup>
            ) : null}
            <MenuSeparator />
            <MenuItem onClick={() => context.onOpenSettingsSection?.("projects")}>
              <ShieldCheck aria-hidden size={14} />
              <span data-sp="picker-item-main">
                {pick({ zh: "管理已准入项目…", en: "Manage project grants…" }, locale)}
              </span>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </FloatingDetailsSection>

      <FloatingDetailsDivider />

      <FloatingDetailsSection>
        <Tooltip>
          <TooltipTrigger render={<div tabIndex={0} data-sp="card-readonly-row" />}>
            <Robot aria-hidden weight="light" />
            <span data-sp="card-row-label">
              {pick({ zh: "整理离线同步笔记", en: "Organize offline sync notes" }, locale)}
            </span>
            <span data-sp="card-status-done">{pick({ zh: "已完成", en: "Done" }, locale)}</span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={8}>
            {pick(
              {
                zh: "Worker 由 Mira 委派，完成后已将结果交回 Mira。",
                en: "Mira delegated this Worker and received its result.",
              },
              locale,
            )}
          </TooltipPopup>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger render={<div tabIndex={0} data-sp="card-readonly-row" />}>
            <Clock aria-hidden weight="light" />
            <span data-sp="card-row-label">
              {pick({ zh: "每周阅读回顾", en: "Weekly reading recap" }, locale)}
            </span>
            <span data-sp="card-meta">{pick({ zh: "周日 20:00", en: "Sun 20:00" }, locale)}</span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={8}>
            {pick(
              {
                zh: "此 Automation 已启用，按独立日程运行，不启动 Main 回合。",
                en: "This Automation is enabled and runs on its own schedule without starting a Main turn.",
              },
              locale,
            )}
          </TooltipPopup>
        </Tooltip>

        <FloatingDetailsControl
          aria-expanded={branchesExpanded}
          onClick={() => setBranchesExpanded((prev) => !prev)}
        >
          <GitFork aria-hidden weight="light" />
          <span data-sp="card-row-label">
            {pick(
              {
                zh: `${SPECIMEN_FORKS.length} 个活动分支`,
                en: `${SPECIMEN_FORKS.length} active branches`,
              },
              locale,
            )}
          </span>
          {branchesExpanded ? (
            <CaretDown aria-hidden size={11} />
          ) : (
            <CaretRight aria-hidden size={11} />
          )}
        </FloatingDetailsControl>
        {branchesExpanded ? (
          <div data-sp="card-branch-list">
            {SPECIMEN_FORKS.map((fork) => (
              <button
                key={fork.id}
                type="button"
                data-sp="card-branch-item"
                onClick={() => setJumpFailed(!onJumpBranch(fork.id))}
              >
                <span data-sp="card-branch-dot" aria-hidden />
                <span>{pick(fork.label, locale)}</span>
              </button>
            ))}
            {jumpFailed ? (
              <span data-sp="card-meta" role="status">
                {pick(
                  { zh: "暂时无法跳到此分支。", en: "This branch is temporarily unavailable." },
                  locale,
                )}
              </span>
            ) : null}
          </div>
        ) : null}
      </FloatingDetailsSection>

      <FloatingDetailsDivider />

      <FloatingDetailsSection
        label={pick(
          { zh: `生效 Skills · ${skills.length}`, en: `Active skills · ${skills.length}` },
          locale,
        )}
      >
        <div data-sp="card-skills">
          {skills.map((skill) => (
            <span key={skill.en}>{pick(skill, locale)}</span>
          ))}
        </div>
        <FloatingDetailsControl
          tone="muted"
          aria-expanded={personaPeek}
          onClick={() => setPersonaPeek((prev) => !prev)}
        >
          <BookOpen aria-hidden weight="light" />
          <span data-sp="card-row-label">
            {pick({ zh: "全局人格 · v7", en: "Persona · v7" }, locale)}
          </span>
          <span data-sp="card-meta">
            {pick({ zh: "3 天前 · 只读", en: "3d ago · read-only" }, locale)}
          </span>
        </FloatingDetailsControl>
        {personaPeek ? (
          <div data-sp="card-persona-peek">
            <p>{pick(PERSONA_TEXT, locale)}</p>
          </div>
        ) : null}
      </FloatingDetailsSection>

      <FloatingDetailsDivider />

      <FloatingDetailsSection>
        <Tooltip>
          <TooltipTrigger render={<div tabIndex={0} data-sp="card-context-row" />}>
            <span data-sp="card-context-label">
              {pick({ zh: "上下文", en: "Context" }, locale)}
            </span>
            <span data-sp="card-context-track" aria-hidden>
              <span data-sp="card-context-fill" style={{ width: `${CONTEXT_USED_PCT}%` }} />
              <span data-sp="card-context-tick" style={{ left: `${CONTEXT_COMPACT_TICK_PCT}%` }} />
            </span>
            <span data-sp="card-meta">{pick({ zh: "56K / 200K", en: "56K / 200K" }, locale)}</span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={8}>
            <div data-sp="card-context-tooltip">
              <span>
                {pick(
                  {
                    zh: `当前段已用 ${CONTEXT_USED_PCT}%`,
                    en: `${CONTEXT_USED_PCT}% used in this segment`,
                  },
                  locale,
                )}
              </span>
              <span>
                {pick(
                  {
                    zh: `${CONTEXT_USED.toLocaleString(locale)} / ${CONTEXT_CAPACITY.toLocaleString(locale)} 个令牌`,
                    en: `${CONTEXT_USED.toLocaleString(locale)} of ${CONTEXT_CAPACITY.toLocaleString(locale)} tokens`,
                  },
                  locale,
                )}
              </span>
              <span>
                {pick(
                  {
                    zh: `刻度表示自动压缩阈值 ${CONTEXT_COMPACT_TICK_PCT}%`,
                    en: `Tick marks the ${CONTEXT_COMPACT_TICK_PCT}% auto-compaction threshold`,
                  },
                  locale,
                )}
              </span>
            </div>
          </TooltipPopup>
        </Tooltip>
      </FloatingDetailsSection>
    </>
  );
}

function CompanionConversation({ context }: { readonly context: SpecimenContext }) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLButtonElement>(null);
  const rightAnchorRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(true);
  const [management, setManagement] = useState<ManagementView | null>(null);
  const [disabledSkills, setDisabledSkills] = useState<readonly string[]>([]);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- measures the conversation frame to choose docked float or anchored popover
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const read = () => setSize({ width: wrapper.clientWidth, height: wrapper.clientHeight });
    read();
    return observeResize(wrapper, read);
  }, []);

  const placement = size
    ? resolveFloatingDetailsCardLayout({
        container: size,
        lane: { padding: COLUMN_MARGIN, minContentWidth: DOCK_MIN_CONTENT_WIDTH },
        topInset: HEADER_HEIGHT,
        blockedBottomY: size.height - COMPOSER_CLEARANCE,
      })
    : null;
  const docked = open && placement !== null && size !== null;
  const columnShift = docked
    ? Math.max(
        0,
        Math.min(
          160,
          FLOATING_DETAILS_CARD_WIDTH +
            FLOATING_DETAILS_CARD_GAP * 2 -
            (size.width - READING_COLUMN) / 2,
        ),
      )
    : 0;
  const jumpToBranch = (branchId: string) => {
    const turn = SPECIMEN_MESSAGES.find((message) => message.branchId === branchId);
    if (!turn) return false;
    // Share the rail's timeline selection and scroll behavior in the specimen.
    const target = wrapperRef.current?.querySelector<HTMLButtonElement>(
      `[data-branch-node][data-turn-id="${CSS.escape(turn.id)}"]`,
    );
    if (!target) return false;
    target.click();
    if (!docked) setOpen(false);
    return true;
  };

  return (
    <div
      ref={wrapperRef}
      data-sp="fill"
      data-card-mode={placement ? "docked" : "popover"}
      data-card-open={docked || undefined}
    >
      <StudyConversation
        context={context}
        nameRef={nameRef}
        rightAnchorRef={rightAnchorRef}
        nameExpanded={open}
        onNameClick={() => setOpen(!open)}
        columnShift={columnShift}
        headerAccessory={
          <span data-sp="conv-hint">{pick(COPY.companionHint, context.locale)}</span>
        }
      />
      <FloatingDetailsCard
        open={open}
        onOpenChange={setOpen}
        placement={placement}
        anchor={rightAnchorRef}
        topInset={placement ? HEADER_HEIGHT : 8}
        ariaLabel={neighbor("mira").displayName}
        contentKey={`${context.locale}:${context.models.activeSlug}:${context.models.activeProjectId ?? "none"}`}
      >
        <CompanionCardBody
          context={context}
          skills={SKILLS.filter((skill) => !disabledSkills.includes(skill.en))}
          onOpenManagement={setManagement}
          onJumpBranch={jumpToBranch}
        />
      </FloatingDetailsCard>
      <Dialog
        open={management !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setManagement(null);
        }}
      >
        {management ? (
          <ManagementPreview
            view={management}
            locale={context.locale}
            modelName={resolveModelBySlug(context.models.catalog, context.models.activeSlug).name}
            disabledSkills={disabledSkills}
            onSkillChange={(skill, enabled) =>
              setDisabledSkills((previous) =>
                enabled ? previous.filter((name) => name !== skill) : [...previous, skill],
              )
            }
          />
        ) : null}
      </Dialog>
    </div>
  );
}

function ManagementPreview({
  view,
  locale,
  modelName,
  disabledSkills,
  onSkillChange,
}: {
  readonly view: ManagementView;
  readonly locale: SpecimenLocale;
  readonly modelName: string;
  readonly disabledSkills: readonly string[];
  readonly onSkillChange: (skill: string, enabled: boolean) => void;
}) {
  return (
    <DialogPopup data-sp="companion-management">
      <DialogTitle>{pick(MANAGEMENT_LABELS[view], locale)}</DialogTitle>
      {view === "profile" ? (
        <DialogDescription>
          {pick(
            {
              zh: `Mira · 主 Bot · 默认模型 ${modelName}`,
              en: `Mira · Main Bot · Default model ${modelName}`,
            },
            locale,
          )}
        </DialogDescription>
      ) : null}
      {view === "persona" ? (
        <>
          <DialogDescription>
            {pick(
              {
                zh: "v7 · 3 天前由 Mira 更新 · 当前版本",
                en: "v7 · Updated by Mira 3 days ago · Current version",
              },
              locale,
            )}
          </DialogDescription>
          <p data-sp="companion-persona-text">{pick(PERSONA_TEXT, locale)}</p>
          <p data-sp="card-meta">
            {pick(
              {
                zh: "版本记录 · v6 · 12 天前由 Mira 更新",
                en: "Version history · v6 · Updated by Mira 12 days ago",
              },
              locale,
            )}
          </p>
        </>
      ) : null}
      {view === "skills" ? (
        <div data-sp="companion-skills-controls">
          {SKILLS.map((skill) => (
            <div key={skill.en} data-sp="settings-row">
              <span>{pick(skill, locale)}</span>
              <Switch
                size="sm"
                checked={!disabledSkills.includes(skill.en)}
                aria-label={pick(skill, locale)}
                onCheckedChange={(checked) => onSkillChange(skill.en, checked)}
              />
            </div>
          ))}
        </div>
      ) : null}
      {view === "archive" ? (
        <DialogDescription>
          {pick(
            {
              zh: "归档会从通讯录的常用列表移除 Bot，并保留对话。这里可预览归档说明。",
              en: "Archiving removes the Bot from the active contact list and preserves its conversations. This window previews the archive details.",
            },
            locale,
          )}
        </DialogDescription>
      ) : null}
    </DialogPopup>
  );
}

export function SceneCompanionCard({ context }: { readonly context: SpecimenContext }) {
  const [contactId, setContactId] = useState<NeighborAvatarId>("mira");
  return (
    <SpecimenShell context={context} contactId={contactId} onContactChange={setContactId}>
      {contactId === "mira" ? (
        <CompanionConversation context={context} />
      ) : (
        <FirstMeeting context={context} neighborId={contactId} onNeighborChange={setContactId} />
      )}
    </SpecimenShell>
  );
}
