import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { pendingAttentionItems } from "@exodus/client-runtime/work";
import { useGT, useMessages } from "gt-react";

import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { useProjects, useQuietThreadShells } from "~/environments/entities";
import { useEnvironmentProviders } from "~/environments/environments";
import {
  useExodusDomainProjection,
  useExodusObservationProjection,
  useExodusPassivePhysicalResource,
} from "~/environments/exodus";
import { MagnifyingGlass, Tray, UsersThree } from "~/ui/icons";
import { neighborActivity } from "../avatar/neighborPresence";
import { observeBreathDot } from "~/ui/motion/syncedBreath";
import { PortraitStage, type PortraitActivity } from "~/ui/motion/PortraitStage";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { botNameLines } from "./contactsTypes";
import { mapDomainProjectionToContacts } from "./contactsProjection";
import "./contacts.css";

interface IslandEntry {
  readonly key: string;
  readonly kind: "bot" | "room";
  readonly conversationId: ConversationId;
  readonly label: string;
  readonly portraitSrc?: string | undefined;
  readonly opticalCenter?: { readonly x: number; readonly y: number } | undefined;
  readonly active: boolean;
  readonly running: boolean;
  readonly attention: boolean;
  readonly unread: boolean;
  readonly activity?: PortraitActivity | null;
  readonly statusLabel?: string | undefined;
}

const MAX_ISLAND_AVATARS = 4;
const MAX_DOCK_AVATARS = 6;

export interface ContactsIslandStripProps {
  readonly variant?: "island" | "dock";
  readonly environmentId: EnvironmentId | null;
  readonly expanded: boolean;
  readonly onSelectConversation: (conversationId: ConversationId) => void;
  readonly onOpenInbox: () => void;
  readonly onToggleExpand: () => void;
}

function buildIslandEntries(
  projected: ReturnType<typeof mapDomainProjectionToContacts>,
  activeConversationId: ConversationId | null,
): readonly IslandEntry[] {
  const entries: IslandEntry[] = [];
  for (const bot of projected.activeBots) {
    const conversationId = projected.conversationIdByBotId.get(bot.id as never);
    if (!conversationId) continue;
    entries.push({
      key: `bot:${bot.id}`,
      kind: "bot",
      conversationId,
      label: botNameLines(bot.displayName).name,
      portraitSrc: bot.portraitSrc,
      opticalCenter: bot.opticalCenter,
      active: conversationId === activeConversationId,
      running: bot.running,
      attention: bot.blockingReason !== null || Boolean(bot.failedReason),
      unread: (bot.unreadCount ?? 0) > 0,
      activity: neighborActivity(bot.presence, "neighbor"),
      statusLabel: bot.blockingReason ?? bot.failedReason ?? bot.runningPreview,
    });
  }
  for (const room of projected.rooms) {
    const conversationId = projected.conversationIdByRoomId.get(room.id as never);
    if (!conversationId) continue;
    entries.push({
      key: `room:${room.id}`,
      kind: "room",
      conversationId,
      label: room.displayName,
      active: conversationId === activeConversationId,
      running: room.running,
      attention: room.blockingReason !== null || Boolean(room.failedReason),
      unread: (room.unreadCount ?? 0) > 0,
    });
  }
  return entries.toSorted((a, b) => {
    const score = (item: IslandEntry) =>
      (item.active ? 8 : 0) +
      (item.running ? 4 : 0) +
      (item.attention ? 2 : 0) +
      (item.unread ? 1 : 0);
    return score(b) - score(a);
  });
}

function ContactsDockStrip({
  ranked,
  pendingCount,
  expanded,
  onSelectConversation,
  onOpenInbox,
  onToggleExpand,
}: {
  readonly ranked: readonly IslandEntry[];
  readonly pendingCount: number;
  readonly expanded: boolean;
  readonly onSelectConversation: (conversationId: ConversationId) => void;
  readonly onOpenInbox: () => void;
  readonly onToggleExpand: () => void;
}) {
  const gt = useGT();
  const visible = ranked.slice(0, MAX_DOCK_AVATARS);
  const overflowCount = Math.max(0, ranked.length - visible.length);
  const searchLabel = gt("Contacts");
  const inboxLabel =
    pendingCount > 0 ? gt("{count} pending", { count: pendingCount }) : gt("Inbox");

  return (
    <div data-relation="dock-strip" data-expanded={expanded ? "true" : "false"}>
      <div data-relation="dock-avatars" role="list" aria-label={gt("Conversations")}>
        {visible.map((entry) => (
          <Tooltip key={entry.key}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-relation="dock-avatar-btn"
                  data-active={entry.active ? "true" : undefined}
                  data-running={entry.running ? "true" : undefined}
                  aria-label={entry.label}
                  aria-description={entry.statusLabel}
                  aria-current={entry.active ? "page" : undefined}
                  onClick={() => onSelectConversation(entry.conversationId)}
                />
              }
            >
              <span data-relation="dock-avatar-frame">
                {entry.kind === "bot" ? (
                  <PortraitStage
                    src={entry.portraitSrc ?? null}
                    size={46}
                    shape="soft-round"
                    surface="island"
                    activity={entry.activity ?? "static"}
                    gesture={entry.activity != null && entry.active}
                    {...(entry.opticalCenter ? { opticalCenter: entry.opticalCenter } : {})}
                    fallbackLabel={entry.label}
                  />
                ) : (
                  <span data-relation="dock-room-badge" aria-hidden="true">
                    <UsersThree size={17} weight="duotone" />
                  </span>
                )}
              </span>
              {entry.running || entry.attention || entry.unread ? (
                <span
                  data-relation="island-status-dot"
                  ref={entry.running ? observeBreathDot : undefined}
                  data-tone={entry.running ? "running" : entry.attention ? "attention" : "unread"}
                  aria-hidden="true"
                />
              ) : null}
              <span data-relation="dock-active-dot" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup side="top" sideOffset={8}>
              {entry.label}
              {entry.statusLabel ? ` · ${entry.statusLabel}` : null}
            </TooltipPopup>
          </Tooltip>
        ))}
        {overflowCount > 0 ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-relation="dock-overflow-btn"
                  aria-label={gt("Show all {count} conversations", { count: ranked.length })}
                  onClick={onToggleExpand}
                />
              }
            >
              +{overflowCount}
            </TooltipTrigger>
            <TooltipPopup side="top" sideOffset={8}>
              {gt("Show all {count} conversations", { count: ranked.length })}
            </TooltipPopup>
          </Tooltip>
        ) : null}
      </div>

      <span data-relation="dock-divider" aria-hidden="true" />

      <div data-relation="dock-tools">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-relation="dock-tool-btn"
                data-active={expanded ? "true" : undefined}
                aria-expanded={expanded}
                aria-label={searchLabel}
                onClick={onToggleExpand}
              />
            }
          >
            <MagnifyingGlass size={17} weight="regular" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipPopup side="top" sideOffset={8}>
            {searchLabel}
          </TooltipPopup>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-relation="dock-tool-btn"
                aria-label={inboxLabel}
                onClick={onOpenInbox}
              />
            }
          >
            <Tray size={17} weight={pendingCount > 0 ? "fill" : "regular"} aria-hidden="true" />
            {pendingCount > 0 ? (
              <span data-relation="dock-inbox-badge" aria-hidden="true">
                {pendingCount > 9 ? "9+" : pendingCount}
              </span>
            ) : null}
          </TooltipTrigger>
          <TooltipPopup side="top" sideOffset={8}>
            {inboxLabel}
          </TooltipPopup>
        </Tooltip>
      </div>
    </div>
  );
}

export function ContactsIslandStrip({
  variant = "island",
  environmentId,
  expanded,
  onSelectConversation,
  onOpenInbox,
  onToggleExpand,
}: ContactsIslandStripProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const domain = useExodusDomainProjection(environmentId, [
    "bots",
    "botReadiness",
    "conversations",
    "bindings",
    "currentBindings",
    "rooms",
    "roomMembers",
    "conversationReadStates",
    "projectGrantRequests",
    "workItems",
    "workAttempts",
    "workDeliveries",
    "automationReports",
  ]);
  const observation = useExodusObservationProjection(environmentId, undefined, [
    "subscriptions",
    "rules",
    "automationGrants",
  ]);
  const physicalResource = useExodusPassivePhysicalResource(environmentId);
  const providersByEnvironment = useEnvironmentProviders();
  const allProjects = useProjects();
  const allThreadShells = useQuietThreadShells();
  const activeTarget = useActiveInteractionTarget();

  const providers = environmentId === null ? undefined : providersByEnvironment.get(environmentId);
  const projects =
    environmentId === null
      ? []
      : allProjects.filter((project) => project.environmentId === environmentId);
  const threads =
    environmentId === null
      ? []
      : allThreadShells.filter((thread) => thread.environmentId === environmentId);

  const projected = mapDomainProjectionToContacts({
    domainState: domain.state,
    observationState: observation.state,
    providers,
    threads,
    physicalResourceWait: physicalResource.waitSummary,
    physicalResourceAdmission: physicalResource.admission.state,
    projects,
    resolve: resolveMessage,
  });

  const ranked = buildIslandEntries(projected, activeTarget?.conversationId ?? null);
  const pendingCount = pendingAttentionItems({
    domainState: domain.state,
    observationState: observation.state,
    threads,
    resolve: resolveMessage,
  }).length;

  if (variant === "dock") {
    return (
      <ContactsDockStrip
        ranked={ranked}
        pendingCount={pendingCount}
        expanded={expanded}
        onSelectConversation={onSelectConversation}
        onOpenInbox={onOpenInbox}
        onToggleExpand={onToggleExpand}
      />
    );
  }

  const visible = ranked.slice(0, MAX_ISLAND_AVATARS);
  const overflowCount = Math.max(0, ranked.length - visible.length);
  const runningEntry = ranked.find((entry) => entry.running) ?? null;
  const activeEntry = ranked.find((entry) => entry.active) ?? visible[0] ?? null;

  return (
    <div data-relation="island-strip" data-expanded={expanded ? "true" : "false"}>
      <div data-relation="island-avatars" role="list" aria-label={gt("Conversations")}>
        {visible.map((entry) => (
          <Tooltip key={entry.key}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-relation="island-avatar-btn"
                  data-active={entry.active ? "true" : undefined}
                  data-running={entry.running ? "true" : undefined}
                  aria-label={entry.label}
                  aria-description={entry.statusLabel}
                  aria-current={entry.active ? "page" : undefined}
                  onClick={() => onSelectConversation(entry.conversationId)}
                />
              }
            >
              {entry.kind === "bot" ? (
                <PortraitStage
                  src={entry.portraitSrc ?? null}
                  size={28}
                  shape="soft-round"
                  surface="island"
                  activity={entry.activity ?? "static"}
                  gesture={entry.activity != null && entry.active}
                  {...(entry.opticalCenter ? { opticalCenter: entry.opticalCenter } : {})}
                  fallbackLabel={entry.label}
                />
              ) : (
                <span data-relation="island-room-badge" aria-hidden="true">
                  <UsersThree size={13} weight="duotone" />
                </span>
              )}
              {entry.running || entry.attention || entry.unread ? (
                <span
                  data-relation="island-status-dot"
                  ref={entry.running ? observeBreathDot : undefined}
                  data-tone={entry.running ? "running" : entry.attention ? "attention" : "unread"}
                  aria-hidden="true"
                />
              ) : null}
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              {entry.label}
              {entry.statusLabel ? ` · ${entry.statusLabel}` : null}
            </TooltipPopup>
          </Tooltip>
        ))}
        {overflowCount > 0 ? (
          <button
            type="button"
            data-relation="island-overflow"
            aria-label={gt("Show all {count} conversations", { count: ranked.length })}
            onClick={onToggleExpand}
          >
            +{overflowCount}
          </button>
        ) : null}
      </div>

      <span data-relation="island-divider" aria-hidden="true" />

      {runningEntry ? (
        <button
          type="button"
          data-relation="island-live-pill"
          data-tone="running"
          onClick={() => onSelectConversation(runningEntry.conversationId)}
        >
          <span data-relation="island-live-pulse" ref={observeBreathDot} aria-hidden="true" />
          <span data-relation="island-live-label">
            {gt("{name} replying", { name: runningEntry.label })}
          </span>
        </button>
      ) : pendingCount > 0 ? (
        <button
          type="button"
          data-relation="island-live-pill"
          data-tone="pending"
          onClick={onOpenInbox}
        >
          <Tray size={12} weight="fill" aria-hidden="true" />
          <span data-relation="island-live-label">
            {gt("{count} pending", { count: pendingCount })}
          </span>
        </button>
      ) : (
        <button type="button" data-relation="island-title-btn" onClick={onToggleExpand}>
          <span data-relation="island-live-label">{activeEntry?.label ?? gt("Contacts")}</span>
        </button>
      )}
    </div>
  );
}
