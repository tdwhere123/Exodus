import { useLayoutEffect, useRef, useState } from "react";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { observeResize } from "~/lib/observeResize";
import {
  BookOpen,
  Cpu,
  DotsThree,
  FlowArrow,
  FolderOpen,
  IdentificationCard,
  Lightning,
  PencilSimple,
  Queue,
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

import { FirstMeeting } from "./SceneEmptyOptionC";
import { StudyConversation } from "./SceneStudyChat";
import { SpecimenShell } from "./SpecimenShell";
import { type Bilingual, COPY, neighbor, pick, type SpecimenContext } from "./specimenData";

const HEADER_HEIGHT = 48;
const COMPOSER_CLEARANCE = 148;
const READING_COLUMN = 680;
const DOCK_MIN_CONTENT_WIDTH = 440;
const COLUMN_MARGIN = 24;

const WORK_ROWS: readonly {
  readonly icon: typeof Queue;
  readonly name: Bilingual;
  readonly meta: string;
}[] = [
  {
    icon: Queue,
    name: { zh: "整理离线同步笔记", en: "Sync notes cleanup" },
    meta: "2/3",
  },
  {
    icon: FlowArrow,
    name: { zh: "每周阅读回顾", en: "Weekly reading recap" },
    meta: "20:00",
  },
];

const SKILLS: readonly Bilingual[] = [
  { zh: "写作润色", en: "Writing polish" },
  { zh: "书目推荐", en: "Book picks" },
  { zh: "代码审阅", en: "Code review" },
];

function CompanionCardBody({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  const companion = neighbor("mira");
  return (
    <>
      <FloatingDetailsHeader
        portrait={
          <span data-sp="card-portrait" data-ex-avatar-stage="">
            <img src={companion.headshot.src} alt="" />
          </span>
        }
        title={companion.displayName}
        subtitle={
          <>
            <span aria-hidden data-sp="card-presence" />
            {pick({ zh: "在线 · 正在陪你读书", en: "Online · reading with you" }, locale)}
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
                <IdentificationCard aria-hidden size={15} />
                {pick(COPY.viewPersona, locale)}
              </MenuItem>
              <MenuItem>
                <PencilSimple aria-hidden size={15} />
                {pick(COPY.editProfile, locale)}
              </MenuItem>
              <MenuItem>
                <Lightning aria-hidden size={15} />
                {pick(COPY.manageSkills, locale)}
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
      <FloatingDetailsSection label={pick(COPY.defaultModel, locale)}>
        <FloatingDetailsControl>
          <Cpu aria-hidden weight="light" />
          <span data-sp="card-row-label">sonnet-4.5</span>
          <span data-sp="card-meta">{pick(COPY.modelCapsule, locale)}</span>
        </FloatingDetailsControl>
      </FloatingDetailsSection>
      <FloatingDetailsSection label={pick(COPY.currentProject, locale)}>
        <FloatingDetailsControl tone="muted">
          <FolderOpen aria-hidden weight="light" />
          <span data-sp="card-row-label">{pick(COPY.noProject, locale)}</span>
        </FloatingDetailsControl>
      </FloatingDetailsSection>
      <FloatingDetailsDivider />
      <FloatingDetailsSection label={pick(COPY.activeWork, locale)}>
        {WORK_ROWS.map(({ icon: RowIcon, name, meta }) => (
          <FloatingDetailsControl key={name.en}>
            <RowIcon aria-hidden weight="light" />
            <span data-sp="card-row-label">{pick(name, locale)}</span>
            <span data-sp="card-meta">{meta}</span>
          </FloatingDetailsControl>
        ))}
      </FloatingDetailsSection>
      <FloatingDetailsSection label={pick(COPY.skills, locale)}>
        <div data-sp="card-skills">
          {SKILLS.map((skill) => (
            <span key={skill.en}>{pick(skill, locale)}</span>
          ))}
          <span data-sp="card-meta">+2</span>
        </div>
      </FloatingDetailsSection>
      <FloatingDetailsDivider />
      <FloatingDetailsControl tone="muted">
        <BookOpen aria-hidden weight="light" />
        <span data-sp="card-row-label">{pick(COPY.persona, locale)}</span>
      </FloatingDetailsControl>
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
        contentKey={context.locale}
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
