import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useAtomValue } from "@effect/atom-react";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthOrchestrationOperateScope,
} from "@exodus/contracts/access";
import { Var, T, useGT } from "gt-react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { documentNavigationQuery } from "~/domains/environment/observation/observationQueries";
import { useEnvironmentScope } from "~/environments/access";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { DEFAULT_NAVIGATION_SECTIONS, type ExtensionNavigationRef } from "~/space/spaceLayout";
import { Button } from "~/ui/primitives/button";
import { PuzzlePiece } from "~/ui/icons";
import { Popover, PopoverTrigger, PopoverPopup, PopoverTitle } from "~/ui/overlays/popover";

import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { ConnectedBotConfigModal } from "~/domains/relations/bot-config/ConnectedBotConfigModal";
import type { BotConfigModalProps } from "~/domains/relations/bot-config/botConfigTypes";
import ContactsView from "~/domains/relations/contacts/ContactsView";
import { ConnectedNavigationInbox } from "~/domains/work/inbox/ConnectedInboxHost";
import { SpaceStoreContext } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { useEnvironment, usePrimaryEnvironmentId } from "~/environments/environments";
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
  const store = useContext(SpaceStoreContext);
  const spaceSnapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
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
    else store.toggleNavigationExpanded();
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
              if (!openWorkspaceInboxTarget(resource, store)) return false;
              compactNavigation?.close();
              return true;
            }}
          />
        )}
        <div data-relation="contacts-content" hidden={inboxOpen}>
          {props.container === "navigation" &&
            props.visible &&
            !collapsed &&
            !inboxOpen &&
            environmentId !== null &&
            spaceSnapshot.effectiveLayout.navigation.extensionSections && (
              <DocumentNavigation
                environmentId={environmentId}
                sections={spaceSnapshot.effectiveLayout.navigation.extensionSections}
              />
            )}
          <ContactsView
            navigation={
              props.container === "navigation"
                ? {
                    sections:
                      spaceSnapshot.effectiveLayout.navigation.sections ??
                      DEFAULT_NAVIGATION_SECTIONS,
                    onToggle: (id) => store.editNavigation({ action: "toggleExpanded", id }),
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
              const result = focusWorkspaceConversation(conversationId, store);
              if (props.container === "navigation") compactNavigation?.close();
              return result;
            }}
            onOpenResource={(resource) => openWorkspaceResource(store, resource)}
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
function DocumentNavigation({
  environmentId,
  sections,
}: {
  readonly environmentId: EnvironmentId;
  readonly sections: readonly ExtensionNavigationRef[];
}) {
  const store = useContext(SpaceStoreContext);
  const gt = useGT();
  const generation = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const local = sections.filter((ref) => ref.environmentId === environmentId);
  const query = useEnvironmentQuery(
    !connected || !generation || !read || !local.length
      ? null
      : documentNavigationQuery({ environmentId, input: { environmentId, generation } }),
  );
  const catalog = query.isSuccess && query.data?.kind === "catalog" ? query.data.extensions : null;
  const visible = local.flatMap((ref) => {
    const item = catalog?.find((entry) => entry.id === ref.extensionId && entry.enabled);
    const release = item?.releases.find(
      (release) =>
        release.digest === item.installedDigest &&
        !release.withdrawn &&
        release.navigation &&
        release.provides.name === ref.sectionId,
    );
    return release && item ? [{ ref, item, release }] : [];
  });
  const unavailable = sections.filter((ref) => !visible.some((item) => item.ref === ref));
  if (!sections.length) return null;
  const reason = (ref: ExtensionNavigationRef) => {
    if (ref.environmentId !== environmentId)
      return gt("This navigation section belongs to another Host.");
    if (!connected) return gt("Host disconnected. Availability is unknown.");
    if (!read) return gt("Host read access is required to check this section.");
    if (!catalog) return gt("Availability is unknown. The Host catalog could not be checked.");
    const item = catalog.find((entry) => entry.id === ref.extensionId);
    if (!item?.installedDigest) return gt("Extension is not installed.");
    if (!item.enabled) return gt("Extension is disabled.");
    if (item.releases.find((release) => release.digest === item.installedDigest)?.withdrawn)
      return gt("Installed version is withdrawn.");
    return gt("The installed version no longer provides this section.");
  };
  return (
    <div className="grid max-h-32 min-w-0 shrink-0 gap-1 overflow-auto px-2 py-1">
      {visible.map(({ ref, item, release }) => (
        <Popover key={release.digest}>
          <PopoverTrigger render={<Button variant="ghost" size="compact" />}>
            <PuzzlePiece size={14} aria-hidden="true" />
            <span className="truncate">{release.title}</span>
          </PopoverTrigger>
          <PopoverPopup align="start" width="sm" padding="compact">
            <PopoverTitle>{release.title}</PopoverTitle>
            <div className="grid gap-2 text-xs wrap-anywhere">
              <p>
                {item.id} · {release.version}
              </p>
              {write && operate && (
                <p>
                  <T>
                    Authorized Bots: <Var>{item.botIds.length}</Var>
                  </T>
                </p>
              )}
              <p>
                <T>
                  Select text in an editor and open File on disk to use this extractor with an
                  authorized Bot.
                </T>
              </p>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => store.setExtensionSection(ref, false)}
              >
                <T>Remove from this space</T>
              </Button>
            </div>
          </PopoverPopup>
        </Popover>
      ))}
      {unavailable.length > 0 && (
        <details>
          <summary>
            {gt("Unavailable navigation sections ({count})", { count: unavailable.length })}
          </summary>
          {unavailable.map((ref) => (
            <div
              key={`${ref.environmentId}:${ref.extensionId}:${ref.sectionId}`}
              className="grid gap-1 text-xs wrap-anywhere"
            >
              <span>
                {ref.extensionId} · {ref.sectionId}
              </span>
              <p>{reason(ref)}</p>
              <Button
                variant="ghost-muted"
                size="xs"
                onClick={() => store.setExtensionSection(ref, false)}
              >
                <T>Remove from this space</T>
              </Button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
