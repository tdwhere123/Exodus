import { use } from "react";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import { InboxAnchor } from "~/domains/work/inbox/InboxAnchor";
import { CompactNavigation } from "~/shell/CompactNavigation";
import { findViewLocation } from "~/space/spaceLayout";
import { ChatCircleDots } from "~/ui/icons";
import { pick } from "../../specimen/i18n/localizedCopy";
import { labTarget, target } from "../LabComposer";
import { useDeskLayout, usePresence, useScene } from "../labScene";
import { openDeskChat, useDeskPeers } from "./DeskConversations";
import { DeskDirectory, useDeskInbox } from "./DeskInbox";
import { NavigationGrip } from "./DeskNavigation";
import { NewNeighbor } from "../neighbors/NewNeighbor";
import { NewRoom } from "./NewRoom";

export function PendingEntry() {
  const { slot, setSlot, pending } = useScene();
  return (
    <InboxAnchor
      pendingCount={Number(pending)}
      runningCount={0}
      open={slot === "inbox"}
      onToggle={() => setSlot(slot === "inbox" ? null : "inbox")}
    />
  );
}

export function Contacts() {
  const { chats: deskChats, sessions } = useDeskPeers();
  const {
    store,
    placement,
    pending,
    isReference,
    setSlot,
    islandId,
    directory,
    rooms,
    startDragRef,
    navigation,
    locale,
  } = useScene();
  const { effectiveLayout, selected, viewConversationId } = useDeskLayout(store);
  const activeRoom = rooms.views.find(
    (room) => room.resource.conversationId === viewConversationId,
  );
  const compact = use(CompactNavigation);
  const preview = usePresence().label;
  const desk = placement === "collage";
  const withInbox = desk && !isReference;
  const inbox = useDeskInbox(locale);
  const collapsed = !(compact?.open ?? effectiveLayout.navigation.expanded);
  function expand() {
    if (compact) compact.show();
    else if (collapsed) store.toggleNavigationExpanded();
  }
  const contacts = (
    <ContactsRail
      collapsed={collapsed}
      {...(withInbox && {
        onCreateRoom: () => {
          compact?.close();
          directory.setModal({ kind: "room" });
        },
        onCreateBot: () => {
          compact?.close();
          directory.setModal({ kind: "bot" });
        },
        onRevealSearch: () => {
          navigation.setInboxOpen(false);
          expand();
        },
      })}
      mainBotId={target.botId}
      selected={
        activeRoom ? { kind: "room", id: activeRoom.id } : { kind: "bot", id: selected.botId }
      }
      bots={directory.bots
        .filter(
          (bot) =>
            deskChats.some((chat) => chat.owner.botId === bot.id) &&
            (desk || bot.id === target.botId),
        )
        .map((bot) => {
          if (bot.id === target.botId) return { ...bot, latestMessagePreview: preview };
          const session = sessions.find(
            (s) => s.target.botId === bot.id && s.target.kind === "main",
          );
          if (session?.playback?.introduction)
            return {
              ...bot,
              latestMessagePreview:
                session.turns.at(-1)?.prompt ??
                pick({ zh: "初次见面", en: "First meeting" }, locale),
            };
          if (withInbox && bot.id === "ren" && inbox.access !== undefined)
            return {
              ...bot,
              blockingReason: null,
              latestMessagePreview: inbox.access
                ? pick({ zh: "已允许访问 Exodus", en: "Exodus access granted" }, locale)
                : pick({ zh: "已拒绝访问 Exodus", en: "Exodus access declined" }, locale),
            };
          return bot;
        })}
      rooms={withInbox ? rooms.views : []}
      onBotPointerDown={(id, event) => {
        if (!desk || compact?.open || event.pointerType === "touch") return;
        const chat = deskChats.find((c) => c.owner.botId === id);
        if (!chat) return;
        const location = findViewLocation(effectiveLayout, chat.ref.identityKey);
        if (location?.container === "navigation") return;
        startDragRef.current?.(
          {
            viewRef: chat.ref,
            title: chat.owner.targetLabel,
            icon: ChatCircleDots,
            source: location ?? { container: "new" },
          },
          event,
        );
      }}
      onSelectBot={(id) => {
        if (withInbox) navigation.setInboxOpen(false);
        const chat = deskChats.find((c) => c.owner.botId === id);
        if (desk && chat) openDeskChat(store, chat);
        compact?.close();
      }}
      onSelectRoom={(id) => {
        const room = rooms.views.find((r) => r.id === id);
        if (room) openDeskChat(store, room);
        navigation.setInboxOpen(false);
        compact?.close();
      }}
      onOpenCompanion={(id) => {
        if (desk) document.getElementById(islandId + "-" + id)?.showPopover();
        else setSlot("companion");
      }}
    />
  );
  return (
    <>
      {placement === "rail" && pending && <PendingEntry />}
      {desk && !compact && <NavigationGrip navigation={navigation} locale={locale} store={store} />}
      {!withInbox ? (
        contacts
      ) : (
        <DeskDirectory
          inbox={inbox}
          locale={locale}
          collapsed={collapsed}
          open={!collapsed && navigation.inboxOpen}
          onOpenChange={(open) => {
            if (open) expand();
            navigation.setInboxOpen(open);
          }}
        >
          {contacts}
        </DeskDirectory>
      )}
    </>
  );
}

export function DeskCreationDialogs() {
  const { directory, fixtures, rooms, navigation, store, locale } = useScene();
  const { chats: deskChats, add } = useDeskPeers();
  return (
    <>
      {directory.modal?.kind === "room" && (
        <NewRoom
          locale={locale}
          bots={directory.bots.filter(
            (bot) =>
              bot.lifecycle === "ready" && deskChats.some((chat) => chat.owner.botId === bot.id),
          )}
          projects={fixtures.projects}
          onCancel={() => directory.setModal(null)}
          onCreate={(draft) => {
            navigation.setInboxOpen(false);
            openDeskChat(store, rooms.create(draft));
          }}
        />
      )}
      {add && directory.modal?.kind === "bot" && (
        <NewNeighbor
          locale={locale}
          onCancel={() => directory.setModal(null)}
          onCreate={(name, avatar, modelId) => {
            const id = directory.createBot(
              { name, portrait: { kind: "neighbor", id: avatar.id }, modelId },
              avatar.headshot.src,
            );
            const chat = add(labTarget(id, name), avatar.halfBody.src, modelId);
            navigation.setInboxOpen(false);
            openDeskChat(store, chat);
          }}
        />
      )}
    </>
  );
}
