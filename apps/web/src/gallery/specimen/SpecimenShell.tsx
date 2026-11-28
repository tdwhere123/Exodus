import { AnimatePresence, motion } from "motion/react";
import { useState, type ReactNode } from "react";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import {
  BookOpen,
  CaretDown,
  ChatCircle,
  Check,
  CheckCircle,
  CircleNotch,
  Code,
  FlowArrow,
  Gear,
  House,
  type Icon,
  Plus,
  PushPin,
  Queue,
  Bell,
  SidebarSimple,
  X,
} from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { EXODUS_THEME_IDS, resolveExodusThemeAttributes } from "~/ui/theme";

import {
  type Bilingual,
  COPY,
  neighbor,
  PRESENCE_DIMENSIONS,
  type PresenceTone,
  pick,
  SETTINGS_GROUPS,
  SPECIMEN_CONTACTS,
  SPECIMEN_ROOM,
  THEME_NAMES,
  type SpecimenContact,
  type SpecimenContext,
} from "./specimenData";

const SPATIAL = { duration: 0.22, ease: [0.32, 0.72, 0, 1] } as const;

const SPACES: readonly { readonly id: string; readonly icon: Icon; readonly name: Bilingual }[] = [
  { id: "default", icon: House, name: COPY.defaultSpace },
  { id: "writing", icon: BookOpen, name: COPY.writingSpace },
  { id: "project", icon: Code, name: COPY.projectSpace },
];

function TopBar({ context }: { readonly context: SpecimenContext }) {
  const { locale, pendingCount } = context;
  const [spaceId, setSpaceId] = useState("default");
  const space = SPACES.find(({ id }) => id === spaceId) ?? SPACES[0]!;
  const SpaceIcon = space.icon;
  return (
    <header data-sp="topbar">
      <div data-sp="topbar-lead">
        <span data-sp="wordmark">Exodus</span>
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                data-sp="space-trigger"
                aria-label={pick(COPY.switchSpace, locale)}
              />
            }
          >
            <SpaceIcon aria-hidden size={15} weight="duotone" />
            <span>{pick(space.name, locale)}</span>
            <CaretDown aria-hidden size={10} weight="bold" />
          </MenuTrigger>
          <MenuPopup align="start" data-sp="space-menu">
            {SPACES.map(({ id, icon: ItemIcon, name }) => (
              <MenuItem key={id} onClick={() => setSpaceId(id)}>
                <ItemIcon aria-hidden size={15} weight={id === "default" ? "duotone" : "regular"} />
                <span data-sp="space-menu-label">{pick(name, locale)}</span>
                {id === spaceId ? <Check aria-hidden size={13} /> : null}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem>
              <Plus aria-hidden size={15} />
              <span data-sp="space-menu-label">{pick(COPY.newSpace, locale)}</span>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      <div data-sp="topbar-trail" data-testid="specimen-topbar-trail">
        {pendingCount > 0 ? (
          <button
            type="button"
            data-sp="pending"
            aria-label={`${pendingCount} ${pick(COPY.pendingLabel, locale)}`}
          >
            <span aria-hidden data-sp="pending-dot" />
            <span data-sp="pending-count">{pendingCount}</span>
          </button>
        ) : null}
      </div>
    </header>
  );
}

const TONE_ICONS: Partial<Record<PresenceTone, Icon>> = {
  talking: ChatCircle,
  working: CircleNotch,
  result: CheckCircle,
};

function PresenceBadge({ tone }: { readonly tone: PresenceTone }) {
  if (tone === "idle" || tone === "unread") return null;
  const ToneIcon = TONE_ICONS[tone];
  return (
    <span aria-hidden data-sp="presence-badge" data-tone={tone}>
      {ToneIcon ? <ToneIcon size={9} weight="bold" /> : null}
    </span>
  );
}

function PresenceDetail({
  contact,
  locale,
}: {
  readonly contact: SpecimenContact;
  readonly locale: SpecimenContext["locale"];
}) {
  return (
    <div data-sp="presence-detail">
      <div data-sp="presence-name">{neighbor(contact.id).displayName}</div>
      <div data-sp="presence-bio">{pick(contact.bio, locale)}</div>
      <dl>
        {PRESENCE_DIMENSIONS.map((dimension) => (
          <div key={dimension.tone} data-active={dimension.tone === contact.tone || undefined}>
            <dt>{pick(dimension.name, locale)}</dt>
            <dd>{dimension.tone === contact.tone ? pick(contact.hint, locale) : "·"}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ContactRow({
  contact,
  active,
  collapsed,
  locale,
  onSelect,
}: {
  readonly contact: SpecimenContact;
  readonly active: boolean;
  readonly collapsed: boolean;
  readonly locale: SpecimenContext["locale"];
  readonly onSelect: () => void;
}) {
  const entry = neighbor(contact.id);
  return (
    <li>
      <Tooltip>
        <TooltipTrigger
          delay={420}
          render={
            <button
              type="button"
              data-sp="contact"
              aria-current={active ? "true" : undefined}
              aria-label={collapsed ? entry.displayName : undefined}
              data-testid={`specimen-contact-${contact.id}`}
              onClick={onSelect}
            />
          }
        >
          <span data-sp="contact-avatar" data-ex-avatar-stage="">
            <img
              src={entry.headshot.src}
              alt=""
              width={entry.headshot.width}
              height={entry.headshot.height}
            />
            <PresenceBadge tone={contact.tone} />
          </span>
          <span data-sp="contact-text">
            <span data-sp="contact-name">
              {entry.displayName}
              {contact.pinned ? (
                <PushPin aria-label={pick(COPY.pinned, locale)} size={10} weight="fill" />
              ) : null}
            </span>
            <span data-sp="contact-hint" data-tone={contact.tone}>
              {pick(contact.hint, locale)}
            </span>
          </span>
          {contact.count ? (
            <span data-sp="contact-count" data-tone={contact.tone}>
              {contact.count}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="right" sideOffset={10} variant="glass" data-sp="presence-pop">
          <PresenceDetail contact={contact} locale={locale} />
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

const UTILITIES: readonly {
  readonly id: string;
  readonly icon: Icon;
  readonly name: Bilingual;
  readonly summary: Bilingual;
}[] = [
  { id: "work", icon: Queue, name: COPY.backgroundWork, summary: COPY.backgroundSummary },
  { id: "activity", icon: Bell, name: COPY.activity, summary: COPY.activitySummary },
  { id: "automation", icon: FlowArrow, name: COPY.automation, summary: COPY.automationSummary },
  { id: "settings", icon: Gear, name: COPY.settings, summary: COPY.settingsSummary },
];

function UtilityCluster({
  locale,
  onOpenSettings,
}: {
  readonly locale: SpecimenContext["locale"];
  readonly onOpenSettings: () => void;
}) {
  return (
    <div data-sp="utilities">
      {UTILITIES.map(({ id, icon: UtilityIcon, name, summary }) => (
        <div key={id} data-sp="utility">
          <button
            type="button"
            data-sp="icon-btn"
            aria-label={pick(name, locale)}
            data-testid={`specimen-utility-${id}`}
            onClick={id === "settings" ? onOpenSettings : undefined}
          >
            <UtilityIcon aria-hidden size={15} weight="light" />
            {id === "work" ? <span aria-hidden data-sp="utility-pulse" /> : null}
          </button>
          <span aria-hidden data-sp="utility-flyout" data-ex-glass="dropdown">
            <span data-sp="utility-name">{pick(name, locale)}</span>
            <span data-sp="utility-summary">{pick(summary, locale)}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function SettingsOverlay({
  context,
  onClose,
}: {
  readonly context: SpecimenContext;
  readonly onClose: () => void;
}) {
  const { locale } = context;
  const [groupIndex, setGroupIndex] = useState(0);
  return (
    <motion.div
      role="dialog"
      aria-label={pick(COPY.settings, locale)}
      data-sp="settings"
      initial={{ opacity: 0, scale: 0.99 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.99 }}
      transition={SPATIAL}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <nav data-sp="settings-nav">
        {SETTINGS_GROUPS.map((group, index) => (
          <button
            key={group.en}
            type="button"
            aria-current={index === groupIndex ? "page" : undefined}
            onClick={() => setGroupIndex(index)}
          >
            {pick(group, locale)}
          </button>
        ))}
      </nav>
      <section data-sp="settings-body">
        <header>
          <h2>{pick(COPY.appearance, locale)}</h2>
          <button
            type="button"
            data-sp="icon-btn"
            aria-label={pick(COPY.closeSettings, locale)}
            onClick={onClose}
          >
            <X aria-hidden size={15} />
          </button>
        </header>
        <p>{pick(COPY.appearanceHint, locale)}</p>
        <div data-sp="theme-swatches">
          {EXODUS_THEME_IDS.map((themeId) => (
            <button
              key={themeId}
              type="button"
              aria-pressed={context.theme === themeId}
              data-sp="theme-swatch"
              onClick={() => context.onThemeChange(themeId)}
            >
              <span {...resolveExodusThemeAttributes(themeId)} data-sp="theme-swatch-art">
                <span data-part="rail" />
                <span data-part="canvas">
                  <span data-part="line" />
                  <span data-part="line" />
                  <span data-part="accent" />
                </span>
              </span>
              <span data-sp="theme-swatch-name">{pick(THEME_NAMES[themeId], locale)}</span>
            </button>
          ))}
        </div>
      </section>
    </motion.div>
  );
}

export function SpecimenShell({
  context,
  contactId,
  onContactChange,
  children,
}: {
  readonly context: SpecimenContext;
  readonly contactId: NeighborAvatarId;
  readonly onContactChange: (id: NeighborAvatarId) => void;
  readonly children: ReactNode;
}) {
  const { locale } = context;
  const [collapsed, setCollapsed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  return (
    <div data-sp="shell">
      <TopBar context={context} />
      <div data-sp="shell-body">
        <nav
          data-sp="rail"
          aria-label={pick(COPY.contacts, locale)}
          data-collapsed={collapsed || undefined}
        >
          <div data-sp="rail-head">
            <span data-sp="rail-title">{pick(COPY.contacts, locale)}</span>
            <button
              type="button"
              data-sp="icon-btn"
              aria-label={pick(collapsed ? COPY.expandRail : COPY.collapseRail, locale)}
              aria-expanded={!collapsed}
              data-testid="specimen-rail-toggle"
              onClick={() => setCollapsed(!collapsed)}
            >
              <SidebarSimple aria-hidden size={15} />
            </button>
          </div>
          <ul data-sp="contacts">
            {SPECIMEN_CONTACTS.map((contact) => (
              <ContactRow
                key={contact.id}
                contact={contact}
                active={contact.id === contactId}
                collapsed={collapsed}
                locale={locale}
                onSelect={() => onContactChange(contact.id)}
              />
            ))}
            <li>
              <button
                type="button"
                data-sp="contact"
                aria-label={collapsed ? pick(SPECIMEN_ROOM.name, locale) : undefined}
              >
                <span data-sp="room-stack" aria-hidden>
                  {SPECIMEN_ROOM.members.map((id) => (
                    <span key={id} data-ex-avatar-stage="">
                      <img src={neighbor(id).headshot.src} alt="" />
                    </span>
                  ))}
                </span>
                <span data-sp="contact-text">
                  <span data-sp="contact-name">{pick(SPECIMEN_ROOM.name, locale)}</span>
                  <span data-sp="contact-hint">{pick(SPECIMEN_ROOM.hint, locale)}</span>
                </span>
              </button>
            </li>
          </ul>
          <UtilityCluster locale={locale} onOpenSettings={() => setSettingsOpen(true)} />
        </nav>
        <main data-sp="activity">
          {children}
          <AnimatePresence>
            {settingsOpen ? (
              <SettingsOverlay context={context} onClose={() => setSettingsOpen(false)} />
            ) : null}
          </AnimatePresence>
        </main>
      </div>
    </div>
  );
}
