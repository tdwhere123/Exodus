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
  Trash,
} from "~/ui/icons";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import {
  resolveEffectiveEffort,
  resolveEffortBars,
  resolveModelBySlug,
} from "./composer/modelCatalog";
import { EffortBars, FastSpeedBolt, ProviderMark } from "./composer/ProviderMarks";
import { FirstMeeting } from "./SceneEmptyOptionC";
import { StudyConversation } from "./SceneStudyChat";
import { SPECIMEN_PROJECTS } from "./settings/settingsData";
import { SpecimenShell } from "./SpecimenShell";
import {
  type Bilingual,
  COPY,
  neighbor,
  pick,
  SPECIMEN_FORKS,
  type SpecimenContext,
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
];

const CONTEXT_USED_PCT = 28;
const CONTEXT_COMPACT_TICK_PCT = 80;

function CompanionCardBody({ context }: { readonly context: SpecimenContext }) {
  const { locale, models } = context;
  const [branchesExpanded, setBranchesExpanded] = useState(false);
  const [personaPeek, setPersonaPeek] = useState(false);

  const companion = neighbor("mira");
  const activeModel = resolveModelBySlug(models.catalog, models.activeSlug);
  const activeEffort = resolveEffectiveEffort(activeModel, models.effortId);
  const effortBars = resolveEffortBars(activeModel, activeEffort);
  const activeProject =
    SPECIMEN_PROJECTS.find((project) => project.id === models.activeProjectId) ?? null;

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
            {pick({ zh: "就绪 · 1 项后台已完成", en: "Ready · 1 helper done" }, locale)}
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
              <MenuItem>
                <PencilSimple aria-hidden size={15} />
                {pick({ zh: "完整资料与管理", en: "Full profile & settings" }, locale)}
              </MenuItem>
              <MenuItem onClick={() => setPersonaPeek((prev) => !prev)}>
                <IdentificationCard aria-hidden size={15} />
                {pick({ zh: "人格正文与版本历史", en: "Persona & version history" }, locale)}
              </MenuItem>
              <MenuItem>
                <Lightning aria-hidden size={15} />
                {pick(COPY.manageSkills, locale)}
              </MenuItem>
              <MenuItem onClick={() => context.onOpenSettingsSection?.("projects")}>
                <ShieldCheck aria-hidden size={15} />
                {pick({ zh: "项目准入管理 (2)", en: "Project grants (2)" }, locale)}
              </MenuItem>
              <MenuSeparator />
              <MenuItem>
                <Trash aria-hidden size={15} />
                {pick(COPY.archive, locale)}
              </MenuItem>
            </MenuPopup>
          </Menu>
        }
      />

      <FloatingDetailsSection>
        <Tooltip>
          <TooltipTrigger
            render={
              <FloatingDetailsControl onClick={() => context.onOpenSettingsSection?.("models")} />
            }
          >
            <ProviderMark id={activeModel.subProvider} size={14} />
            <span data-sp="card-row-label">{activeModel.name}</span>
            <span data-sp="card-model-meta">
              {activeEffort ? (
                models.effortDisplay === "label" || effortBars?.namedOnly ? (
                  <span>{pick(activeEffort.name, locale)}</span>
                ) : effortBars ? (
                  <EffortBars count={effortBars.count} filled={effortBars.filled} height={12} />
                ) : null
              ) : null}
              {activeModel.supportsFastMode && models.fastMode ? <FastSpeedBolt /> : null}
            </span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={8}>
            {pick(
              {
                zh: "默认模型（Pi 托管）· 在主对话中切换将回写 Mira 默认，分支中仅覆盖该分支。",
                en: "Default model (Pi) · changing in Main updates Mira's default; Fork overrides only that branch.",
              },
              locale,
            )}
          </TooltipPopup>
        </Tooltip>

        <Menu>
          <MenuTrigger
            render={<FloatingDetailsControl tone={activeProject ? "default" : "muted"} />}
          >
            <FolderOpen aria-hidden weight="light" />
            <span data-sp="card-row-label">
              {activeProject
                ? activeProject.name
                : pick({ zh: "无项目 · 日常书房", en: "No project · daily chat" }, locale)}
            </span>
            <span data-sp="card-meta">
              {activeProject
                ? pick({ zh: "延续段", en: "Segment" }, locale)
                : pick({ zh: "准入 2", en: "2 grants" }, locale)}
            </span>
            <CaretDown aria-hidden size={11} />
          </MenuTrigger>
          <MenuPopup align="end" sideOffset={6}>
            <MenuItem onClick={() => models.onActiveProjectChange(null)}>
              <span data-sp="picker-item-main">
                {pick({ zh: "无项目（日常对话）", en: "No project (daily chat)" }, locale)}
              </span>
              {activeProject === null ? <Check aria-hidden size={13} /> : null}
            </MenuItem>
            {SPECIMEN_PROJECTS.map((project) => (
              <MenuItem key={project.id} onClick={() => models.onActiveProjectChange(project.id)}>
                <span data-sp="card-project-opt">
                  <span>{project.name}</span>
                  <span data-sp="picker-item-sub">{pick(project.lastSegment, locale)}</span>
                </span>
                {activeProject?.id === project.id ? <Check aria-hidden size={13} /> : null}
              </MenuItem>
            ))}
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
          <TooltipTrigger render={<FloatingDetailsControl />}>
            <Robot aria-hidden weight="light" />
            <span data-sp="card-row-label">
              {pick({ zh: "整理离线同步笔记", en: "Sync notes cleanup" }, locale)}
            </span>
            <span data-sp="card-status-done">{pick({ zh: "已完成", en: "Done" }, locale)}</span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={8}>
            {pick(
              {
                zh: "Mira 委派的只读后台帮手，结果已回报给 Mira。",
                en: "Read-only background helper dispatched by Mira; result reported back.",
              },
              locale,
            )}
          </TooltipPopup>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger render={<FloatingDetailsControl />}>
            <Clock aria-hidden weight="light" />
            <span data-sp="card-row-label">
              {pick({ zh: "每周阅读回顾", en: "Weekly reading recap" }, locale)}
            </span>
            <span data-sp="card-meta">{pick({ zh: "周日 20:00", en: "Sun 20:00" }, locale)}</span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={8}>
            {pick(
              {
                zh: "关联 Automation（运行中）· 独立启停，不自动插话主对话。",
                en: "Linked Automation (running) · independent schedule; never interrupts Main.",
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
              <button key={fork.id} type="button" data-sp="card-branch-item">
                <span data-sp="card-branch-dot" aria-hidden />
                <span>{pick(fork.label, locale)}</span>
              </button>
            ))}
          </div>
        ) : null}
      </FloatingDetailsSection>

      <FloatingDetailsDivider />

      <FloatingDetailsSection
        label={pick({ zh: "生效 Skills · 5", en: "Active skills · 5" }, locale)}
      >
        <div data-sp="card-skills">
          {SKILLS.map((skill) => (
            <span key={skill.en}>{pick(skill, locale)}</span>
          ))}
          <span data-sp="card-meta">+2</span>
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
            <p>
              {pick(
                {
                  zh: "“陪你慢慢读书、整理笔记与权衡技术方案。保持温和克制，不替你替身拍板。”",
                  en: "“A calm companion for reading, notes, and engineering trade-offs. Clear and unhurried.”",
                },
                locale,
              )}
            </p>
            <span>
              {pick(
                {
                  zh: "版本回退与重置位于右上「…」完整管理",
                  en: "Revert or reset via the “…” menu",
                },
                locale,
              )}
            </span>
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
            <span data-sp="card-meta">56K / {activeModel.contextWindow}</span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={8}>
            {pick(
              {
                zh: `当前段上下文 28%（56,420 / ${activeModel.contextWindow} tokens）· 达到 80% 时触发 Pi 原生自动整理`,
                en: `Segment context 28% (56,420 / ${activeModel.contextWindow} tokens) · Pi auto-compacts at 80%`,
              },
              locale,
            )}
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
        <CompanionCardBody context={context} />
      </FloatingDetailsCard>
    </div>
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
