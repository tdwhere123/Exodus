import { DEFAULT_NAVIGATION_SECTIONS } from "~/space/spaceLayout";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { ConnectedBotConfigModal } from "~/domains/relations/bot-config/ConnectedBotConfigModal";
import type { BotConfigModalProps } from "~/domains/relations/bot-config/botConfigTypes";
import ContactsView from "~/domains/relations/contacts/ContactsView";
import { ConnectedNavigationInbox } from "~/domains/work/inbox/ConnectedInboxHost";
import { defaultSpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { CompactNavigation } from "./CompactNavigation";
import { WorkspaceBotAutomations } from "./workspace/WorkspaceBotAutomations";
import {
  WorkspaceContactActions,
  WorkspaceCreationDialogs,
  type WorkspaceCreationKind,
} from "./workspace/WorkspaceCreationDialogs";
import {
  focusWorkspaceConversation,
  openWorkspaceInboxTarget,
} from "./workspace/useExodusWorkspaceActions";
import { openWorkspaceResource } from "./workspace/workspaceViewPool";

interface BotConfigModalState {
  readonly botId: BotId;
  readonly initialSection: BotConfigModalProps["initialSection"];
}

export function ConnectedContactsWorkspace(props: ViewProps<"contacts">) {
  const environmentId = usePrimaryEnvironmentId();
  const contactActions = useContext(WorkspaceContactActions);
  const compactNavigation = useContext(CompactNavigation);
  const spaceSnapshot = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    defaultSpaceStore.getSnapshot,
    defaultSpaceStore.getSnapshot,
  );
  const [createDialog, setCreateDialog] = useState<WorkspaceCreationKind | null>(null);
  const [configModal, setConfigModal] = useState<BotConfigModalState | null>(null);
  const openCreate = contactActions?.onCreate ?? setCreateDialog;
  const collapsed =
    props.container === "navigation" &&
    !(compactNavigation?.open ?? spaceSnapshot.effectiveLayout.navigation.expanded);
  const inbox =
    props.container === "navigation" && props.visible ? contactActions?.inbox : undefined;
  const inboxOpen = inbox?.open === true;
  const wasOpen = useRef(false);

  function expandNavigation() {
    if (!collapsed) return;
    if (compactNavigation) compactNavigation.show();
    else defaultSpaceStore.toggleNavigationExpanded();
  }

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Companion can open Inbox from outside the rail, while the drawer and rail can close independently.
  useLayoutEffect(() => {
    if (inbox?.open && collapsed) {
      if (wasOpen.current) inbox.onOpenChange(false);
      else expandNavigation();
    }
    wasOpen.current = inboxOpen;
  }, [collapsed, inbox, inboxOpen, expandNavigation]);

  return (
    <>
      <div data-relation="contacts-directory" data-collapsed={collapsed}>
        {inbox && (
          <ConnectedNavigationInbox
            key={environmentId}
            environmentId={environmentId}
            open={inboxOpen && !collapsed}
            onOpenChange={inbox.onOpenChange}
            onOpenResource={(resource) => {
              if (!openWorkspaceInboxTarget(resource)) return false;
              compactNavigation?.close();
              return true;
            }}
          />
        )}
        <div data-relation="contacts-content" hidden={inboxOpen}>
          <ContactsView
            navigation={
              props.container === "navigation"
                ? {
                    sections:
                      spaceSnapshot.effectiveLayout.navigation.sections ??
                      DEFAULT_NAVIGATION_SECTIONS,
                    onToggle: (id) =>
                      defaultSpaceStore.editNavigation({ action: "toggleExpanded", id }),
                  }
                : undefined
            }
            onConversationPointerDown={
              props.container === "navigation" && !compactNavigation?.open
                ? contactActions?.onConversationPointerDown
                : undefined
            }
            resource={{ kind: "contacts" }}
            container={props.container}
            visible={props.visible}
            environmentId={environmentId}
            collapsed={collapsed || inboxOpen}
            onRevealSearch={() => {
              if (inboxOpen) inbox?.onOpenChange(false);
              expandNavigation();
            }}
            onSelectConversation={(conversationId) => {
              const result = focusWorkspaceConversation(conversationId);
              if (props.container === "navigation") compactNavigation?.close();
              return result;
            }}
            onOpenResource={(resource) => openWorkspaceResource(defaultSpaceStore, resource)}
            onCreateBot={() => openCreate("bot")}
            onCreateRoom={() => openCreate("room")}
            {...(contactActions
              ? {
                  onOpenCompanion: contactActions.onOpenBotCompanion,
                  onOpenRoomCompanion: contactActions.onOpenRoomCompanion,
                  onOpenRoomConfig: contactActions.onOpenRoomConfig,
                }
              : {})}
            onRenameBot={(botId) => setConfigModal({ botId, initialSection: "general" })}
            onOpenConfig={(botId) => setConfigModal({ botId, initialSection: "general" })}
            onOpenPersona={(botId) => setConfigModal({ botId, initialSection: "persona" })}
            onArchiveBot={(botId) => setConfigModal({ botId, initialSection: "more" })}
            onRestoreBot={(botId) => setConfigModal({ botId, initialSection: "more" })}
            onDeleteBot={(botId) => setConfigModal({ botId, initialSection: "more" })}
          />
        </div>
      </div>

      {contactActions === null ? (
        <WorkspaceCreationDialogs open={createDialog} onOpenChange={setCreateDialog} />
      ) : null}

      <ConnectedBotConfigModal
        open={configModal !== null}
        onOpenChange={(open) => {
          if (!open) setConfigModal(null);
        }}
        environmentId={environmentId}
        botId={configModal?.botId ?? null}
        automationsSlot={
          configModal && (
            <WorkspaceBotAutomations
              botId={configModal.botId}
              environmentId={environmentId}
              onNavigate={() => setConfigModal(null)}
            />
          )
        }
        {...(configModal?.initialSection === undefined
          ? {}
          : { initialSection: configModal.initialSection })}
      />
    </>
  );
}
