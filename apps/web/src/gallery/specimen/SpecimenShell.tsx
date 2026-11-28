import { motion } from "motion/react";
import { useRef, type ReactNode } from "react";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import {
  ChatCircle,
  CheckCircle,
  CircleNotch,
  type Icon,
  PushPin,
  SidebarSimple,
} from "~/ui/icons";
import { ShellTopBar } from "~/shell/ShellTopBar";
import { ShellBottomCluster } from "~/shell/ShellBottomCluster";
import { InboxAnchor } from "~/domains/work/inbox/InboxAnchor";
import { SpecimenDock } from "./conversation/SpecimenDock";
import "~/shell/shell.css";
import "~/space/space.css";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import {
  COPY,
  neighbor,
  PRESENCE_DIMENSIONS,
  type PresenceTone,
  SPECIMEN_CONTACTS,
  SPECIMEN_ROOM,
  type SpecimenContact,
  type SpecimenContext,
} from "./specimenData";
import { pick } from "./i18n/localizedCopy";

const PILL_SPRING = { type: "spring", duration: 0.22, bounce: 0 } as const;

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
          {active ? (
            <motion.span
              aria-hidden
              layoutId="specimen-contact-pill"
              data-sp="contact-pill"
              transition={PILL_SPRING}
            />
          ) : null}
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
  const activity = useRef<HTMLElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const collapsed = !context.spaceSnapshot.effectiveLayout.navigation.expanded;
  return (
    <div data-sp="shell">
      <ShellTopBar
        store={context.spaceStore}
        snapshot={context.spaceSnapshot}
        pendingCount={context.pendingCount}
        wordmarkVariant={context.wordmarkVariant}
        trailingSlot={
          <InboxAnchor
            ref={anchor}
            open={context.slot === "inbox"}
            onToggle={context.toggleInbox}
            pendingCount={context.pendingCount}
            runningCount={context.fixtures.runningTasks.length}
          />
        }
      />
      <div data-sp="shell-body">
        <nav
          data-sp="rail"
          aria-label={pick(COPY.contacts, locale)}
          data-collapsed={collapsed || undefined}
        >
          <div data-sp="rail-head">
            <button
              type="button"
              data-sp="icon-btn"
              aria-label={pick(collapsed ? COPY.expandRail : COPY.collapseRail, locale)}
              aria-expanded={!collapsed}
              data-testid="specimen-rail-toggle"
              onClick={() => context.spaceStore.toggleNavigationExpanded()}
            >
              <SidebarSimple aria-hidden size={15} />
            </button>
          </div>
          <ul data-sp="contacts">
            {SPECIMEN_CONTACTS.map((contact) => (
              <ContactRow
                key={contact.id}
                contact={contact}
                active={context.scene !== "settings" && contact.id === contactId}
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
          <ShellBottomCluster
            expanded={!collapsed}
            onOpenSettings={() => context.onOpenSettingsSection("profile")}
          />
        </nav>
        <main ref={activity} data-sp="activity" data-card-open={context.slot || undefined}>
          {children}
          <SpecimenDock
            context={context}
            contactId={contactId}
            container={activity}
            anchor={anchor}
          />
        </main>
      </div>
    </div>
  );
}
