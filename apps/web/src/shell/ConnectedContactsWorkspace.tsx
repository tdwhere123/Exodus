import type { BotId } from "@exodus/contracts/protocol/identity";
import { useContext, useState, useSyncExternalStore } from "react";

import { ConnectedBotConfigModal } from "~/domains/relations/bot-config/ConnectedBotConfigModal";
import type { BotConfigModalProps } from "~/domains/relations/bot-config/botConfigTypes";
import ContactsView from "~/domains/relations/contacts/ContactsView";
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
import { focusWorkspaceConversation } from "./workspace/useExodusWorkspaceActions";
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

  return (
    <>
      <ContactsView
        resource={{ kind: "contacts" }}
        container={props.container}
        visible={props.visible}
        environmentId={environmentId}
        collapsed={collapsed}
        onRevealSearch={() => {
          if (props.container === "navigation" && compactNavigation) {
            compactNavigation.show();
            return;
          }
          if (defaultSpaceStore.getSnapshot().effectiveLayout.navigation.expanded) return;
          defaultSpaceStore.toggleNavigationExpanded();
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
