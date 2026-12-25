import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";

import {
  selectActiveRoomMembers,
  selectRoomById,
  selectForkById,
} from "@exodus/client-runtime/conversation";
import {
  FloatingComposerOverlay,
  ConnectedExodusComposer,
} from "~/domains/interaction/composer/ExodusComposer";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { RoomAvatarStack } from "~/domains/relations/avatar/RoomAvatarStack";
import { ConnectedInboxHost } from "~/domains/work/inbox/ConnectedInboxHost";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { ChatCircle, Minus } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { FocusRunControls } from "./FocusRunControls";
import { openWorkspaceInboxTarget } from "../useExodusWorkspaceActions";
import "./documentFocus.css";

interface DocumentFocusProps {
  readonly floating: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly conversationId: ConversationId | null;
  readonly state: DomainProjectionState;
  readonly islandHost: HTMLElement | null;
  readonly activeSlot: RightDockSlot;
  readonly onActiveSlotChange: (slot: RightDockSlot) => void;
  readonly companionContent: ReactNode;
  readonly outlet: "focus" | "activity";
  readonly onExit: () => void;
}

export function DocumentFocusComposer({
  floating,
  environmentId,
  conversationId,
  state,
  islandHost,
  activeSlot,
  onActiveSlotChange,
  companionContent,
  outlet,
  onExit,
}: DocumentFocusProps) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const editor = useRef<HTMLDivElement>(null);
  const island = useRef<HTMLDivElement>(null);
  const id = useId();
  const conversation = conversationId && state.conversations[conversationId];
  const room = conversation?.kind === "room" ? selectRoomById(state, conversation.roomId) : null;
  const bot =
    conversation?.kind === "main" || conversation?.kind === "fork"
      ? state.bots[conversation.botId]
      : null;
  const label =
    room?.name ??
    (conversation?.kind === "fork"
      ? selectForkById(state, conversation.conversationId)?.title
      : null) ??
    bot?.name;
  function collapse() {
    setCollapsed(true);
    const panel = document.querySelector<HTMLElement>(`[data-ex-outlet="${outlet}"]:not([inert])`);
    const field = panel?.querySelector<HTMLElement>(
      '[data-slot="project-file-editor-source"] textarea, .cm-content, [contenteditable="true"]',
    );
    (field ?? panel)?.focus({ preventScroll: true });
  }
  function summon() {
    flushSync(() => setCollapsed(false));
    const input = editor.current?.querySelector<HTMLElement>(
      floating
        ? '[data-slot="floating-composer"] [data-slot="composer-input"]:not([disabled])'
        : '[data-focus-composer] [data-slot="composer-input"]:not([disabled])',
    );
    (input ?? editor.current)?.focus({ preventScroll: true });
  }
  const action = collapsed ? gt("Open composer") : gt("Collapse composer");
  return (
    <>
      {islandHost &&
        createPortal(
          <div
            data-focus-island=""
            ref={island}
            onKeyDown={(event) => {
              if (
                event.key !== "Escape" ||
                event.defaultPrevented ||
                event.nativeEvent.isComposing ||
                event.repeat ||
                activeSlot ||
                !(event.target instanceof Element) ||
                !event.currentTarget.contains(event.target)
              )
                return;
              event.preventDefault();
              if (collapsed) onExit();
              else collapse();
            }}
          >
            {label && companionContent && (
              <Button
                size="sm-pill"
                variant="ghost"
                aria-label={gt("Companion Card")}
                title={label}
                aria-expanded={activeSlot === "companion"}
                onClick={() => onActiveSlotChange(activeSlot === "companion" ? null : "companion")}
              >
                {room ? (
                  <RoomAvatarStack
                    members={selectActiveRoomMembers(state, room.roomId).map(({ botId }) => ({
                      id: botId,
                      name: state.bots[botId]?.name ?? botId,
                      avatar: state.bots[botId]?.avatar ?? null,
                    }))}
                    coordinatorId={room.coordinatorBotId}
                    size={22}
                    maxVisible={2}
                  />
                ) : (
                  <NeighborAvatar
                    name={label}
                    avatar={bot?.avatar ?? null}
                    size={22}
                    surface="island"
                    decorative
                  />
                )}
                <span data-focus-name="">{label}</span>
              </Button>
            )}
            {collapsed && environmentId && conversation && (
              <FocusRunControls
                environmentId={environmentId}
                state={state}
                conversation={conversation}
              />
            )}
            <ConnectedInboxHost
              activeSlot={activeSlot}
              onActiveSlotChange={onActiveSlotChange}
              companionContent={companionContent}
              environmentId={environmentId}
              onOpenResource={openWorkspaceInboxTarget}
              dock={{ mode: "popover", anchor: island, popoverSideOffset: 6 }}
              renderAnchor={(anchor) => <span data-focus-decisions="">{anchor}</span>}
            />
            <Button
              size="icon-sm-pill"
              variant="ghost"
              aria-label={action}
              title={action}
              aria-expanded={!collapsed}
              aria-controls={id}
              onMouseDown={(event) => event.preventDefault()}
              onClick={collapsed ? summon : collapse}
            >
              {collapsed ? <ChatCircle aria-hidden /> : <Minus aria-hidden />}
            </Button>
          </div>,
          islandHost,
        )}
      <div
        ref={editor}
        id={id}
        data-focus-overlay=""
        data-show-floating={(floating && !collapsed) || undefined}
        tabIndex={-1}
        onClickCapture={(event) => {
          // Reveal the same input before Quick ask resolves the target. Otherwise
          // the selection host falls back to changing the saved placement.
          if (
            collapsed &&
            event.target instanceof Element &&
            event.target.closest('[data-slot="inline-selection-popover"] button')
          )
            flushSync(() => setCollapsed(false));
        }}
        onKeyDown={(event) => {
          if (
            event.key !== "Escape" ||
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.repeat ||
            activeSlot ||
            !(event.target instanceof Element) ||
            !event.currentTarget.contains(event.target) ||
            event.target.closest(
              '[role="dialog"],[role="menu"],[role="listbox"],[data-slot="inline-selection-popover"]',
            )
          )
            return;
          event.preventDefault();
          collapse();
        }}
      >
        <FloatingComposerOverlay environmentId={environmentId} />
        {!floating && (
          <div data-focus-composer="" hidden={collapsed} inert={collapsed}>
            <ConnectedExodusComposer
              environmentId={environmentId}
              conversationId={conversationId}
              placement="float"
              ephemeralFloat
              showTargetStrip
            />
          </div>
        )}
      </div>
    </>
  );
}
