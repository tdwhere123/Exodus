import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { SpaceStore } from "~/space/spaceStore";
import { CaretDown, X } from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { pick, type SpecimenLocale } from "../../specimen/i18n/localizedCopy";
import { ConversationScope, useDeskPeers } from "./DeskConversations";

export function DocumentChat({
  store,
  locale,
  islandId,
  island,
  children,
}: {
  store: SpaceStore;
  locale: SpecimenLocale;
  islandId: string;
  island: ReactNode;
  children: ReactNode;
}) {
  const { viewConversationId } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { chats: deskChats, forks } = useDeskPeers();
  // This chooses a message recipient only. Viewing the document never attaches it.
  const [recipient, setRecipient] = useState<string>();
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const switching = useRef(false);
  const activeFork = forks.find((fork) => fork.owner.conversationId === viewConversationId);
  const selected = recipient ?? activeFork?.origin.conversationId ?? viewConversationId;
  const chat = deskChats.find((c) => c.owner.conversationId === selected);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- opening the document panel mounts its own composer
  useEffect(() => {
    if (open)
      panel.current
        ?.querySelector<HTMLTextAreaElement>('[data-slot="composer-input"]')
        ?.focus({ preventScroll: true });
  }, [open]);
  function close() {
    setOpen(false);
    launcher.current?.focus({ preventScroll: true });
  }
  const choose = pick({ zh: "选择协作邻伴", en: "Choose a collaborator" }, locale);
  const switcher = (
    <Menu>
      <MenuTrigger data-chat-switch="" aria-label={choose}>
        {!chat && choose}
        <CaretDown size={12} aria-hidden />
      </MenuTrigger>
      <MenuPopup
        side="top"
        align="end"
        data-ex-glass="dropdown"
        finalFocus={() => {
          if (!switching.current) return true;
          switching.current = false;
          return (
            panel.current?.querySelector<HTMLTextAreaElement>('[data-slot="composer-input"]') ??
            true
          );
        }}
      >
        {deskChats.map((c) => (
          <MenuItem
            key={c.owner.botId}
            onClick={() => {
              switching.current = true;
              setRecipient(c.owner.conversationId);
              setOpen(true);
            }}
          >
            {c.owner.targetLabel}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
  if (!chat) return <div data-document-chat="closed">{switcher}</div>;
  const name = chat.owner.targetLabel;
  return (
    <div
      ref={panel}
      data-document-chat={open ? "open" : "closed"}
      onKeyDown={(event) => {
        if (
          !open ||
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <header>
        <ConversationScope conversationId={chat.owner.conversationId}>
          <button
            ref={launcher}
            type="button"
            data-chat-island=""
            aria-label={
              open
                ? pick({ zh: name + " 的伴侣小卡", en: name + " companion card" }, locale)
                : pick({ zh: "与 " + name + " 对话", en: "Chat with " + name }, locale)
            }
            popoverTarget={open ? islandId + "-" + chat.owner.botId : undefined}
            onClick={
              open
                ? undefined
                : (e) => {
                    e.preventDefault();
                    setRecipient(chat.owner.conversationId);
                    setOpen(true);
                  }
            }
          >
            {island}
          </button>
        </ConversationScope>
        {switcher}
        {open && (
          <button
            type="button"
            data-chat-close=""
            aria-label={pick({ zh: "收起小窗", en: "Close chat panel" }, locale)}
            onClick={close}
          >
            <X size={13} aria-hidden />
          </button>
        )}
      </header>
      {open && (
        <ConversationScope
          key={chat.owner.conversationId}
          conversationId={chat.owner.conversationId}
        >
          {children}
        </ConversationScope>
      )}
    </div>
  );
}
