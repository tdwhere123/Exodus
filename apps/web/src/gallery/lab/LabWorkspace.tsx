import { msg, useMessages } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { lazy, Suspense, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { DockDragController } from "~/space/dock/useDockDrag";
import { MotionConfig } from "motion/react";
import type { SettingsSectionId } from "~/domains/settings/settingsTypes";
import { useSpecimenSettings } from "../specimen/settings/useSpecimenSettings";
import { WorkbenchToggle } from "~/shell/ShellTopBar";
import { useWorkspaceSettingsShortcut } from "~/shell/workspace/useExodusWorkspaceActions";
import { ConversationHeader } from "~/domains/conversation/header/ConversationHeader";
import { toggleWorkspaceResources } from "~/shell/workspace/workspaceViewPool";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { CompanionCard, ContextRing } from "~/domains/relations/companion/CompanionCard";
import { InboxCard } from "~/domains/work/inbox/InboxCard";
import { ExodusShell } from "~/shell/ExodusShell";
import { NAV_COMPACT_WIDTH } from "~/shell/CompactNavigation";
import { RESOURCES_DEFAULT_WIDTH_PX } from "~/space/layout/layoutSizing";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { ActivityColumnContext, createActivityColumn } from "~/space/layout/activityColumn";
import { bindActivityDock, useActivityRightDock } from "~/domains/work/inbox/ConnectedInboxHost";
import { RightDockCardHost } from "~/domains/work/inbox/RightDockCardHost";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { createSpaceStore } from "~/space/spaceStore";
import type { AnyViewManifest, ViewProps } from "~/space/viewRegistry";
import { ArrowBendUpLeft, BookOpen, ChatCircleDots, IdentificationCard } from "~/ui/icons";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { pick } from "../specimen/i18n/localizedCopy";
import { resolveModelBySlug } from "../specimen/composer/modelCatalog";
import { LabConversation } from "./LabConversation";
import { IslandDetails } from "./neighbors/IslandDetails";
import { NeighborProfile } from "./neighbors/NeighborProfile";
import { MiraPortrait } from "./neighbors/MiraPortrait";
import { useSpecimenDirectory } from "../specimen/conversation/useSpecimenDirectory";
import {
  arrangeReadingDesk,
  readingDocuments,
  readingDocumentTitle,
  ReadingDocument,
} from "./Collage";
import {
  ConversationScope,
  useDeskPeers,
  openDeskChat,
  pinDeskProfile,
  openDeskFork,
  useConversationClock,
} from "./desk/DeskConversations";
import { DeskNavigationToggle, useDeskNavigation } from "./desk/DeskNavigation";
import { Contacts, DeskCreationDialogs, PendingEntry } from "./desk/DeskContacts";
import { DocumentChat } from "./desk/DocumentChat";
import { useDeskRooms, type DeskRooms } from "./desk/deskRooms";
import { RoomConversation } from "./desk/RoomConversation";
import { LabPreferences, target, useLabConversation } from "./LabComposer";
import { FirstMeeting } from "./neighbors/NewNeighbor";
import { useLabClockValue } from "./labClock";
import type { LabRenderContext } from "./labExperiment";
import { IslandActivity } from "./streaming/WorkReplay";
import { SceneContext, useScene, useDeskLayout, usePresence, type Placement } from "./labScene";

const mira = getNeighborAvatarById(target.botId)!;
const notes = { zh: "同步设计笔记", en: "Sync notes" };
const notesResource = {
  kind: "file",
  projectId: target.projectId,
  path: "docs/sync-notes.md",
} as const;
const LabSettings = lazy(() => import("./LabSettings"));

function ConversationIsland({ compact = false }: { readonly compact?: boolean }) {
  const scene = useScene();
  const clock = useConversationClock(scene.clock);
  const { target } = useLabConversation();
  const { replying, label, pose } = usePresence();
  const playing = useLabClockValue(clock, (state) => state.playing);
  const reduced = useExodusReducedMotion();
  const animate = (!reduced && playing && replying) || undefined;
  if (compact) {
    return (
      <Tooltip>
        <TooltipTrigger render={<span data-island-tab="" data-playing={animate} />}>
          {target.targetLabel}
          {replying && <i aria-hidden="true" />}
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <span data-lab-island="" data-playing={animate} data-reduced={reduced || undefined}>
      {target.botId === "mira" ? (
        <MiraPortrait pose={pose} />
      ) : (
        <img
          data-island-portrait=""
          src={scene.directory.profiles[target.botId]?.portraitSrc}
          alt=""
        />
      )}
      <span data-island-caption="">
        <span>{target.targetLabel}</span>
        <span data-island-status="" aria-live="polite">
          <IslandActivity replying={replying} />
          {label}
        </span>
      </span>
    </span>
  );
}

function Conversation({ resource, visible }: ViewProps<"conversation">) {
  const { views: conversationViews } = useDeskPeers();
  const { placement, rooms, locale, fixtures } = useScene();
  const chat = conversationViews.find((c) => c.owner.conversationId === resource.conversationId);
  if (placement !== "collage") return <ConversationBody visible={visible} />;
  const room = rooms.views.find((r) => r.resource.conversationId === resource.conversationId);
  if (room)
    return (
      <RoomConversation
        key={room.id}
        room={room}
        locale={locale}
        onSend={rooms.send}
        projectName={fixtures.projects.find((p) => p.id === room.projectId)?.name}
      />
    );
  if (!chat) return null;
  return (
    <ConversationScope conversationId={resource.conversationId}>
      <div data-desk-conversation={chat.owner.botId} style={{ display: "contents" }}>
        <ConversationBody visible={visible} />
      </div>
    </ConversationScope>
  );
}

function ConversationBody({
  visible,
  documentPanel = false,
}: {
  visible: boolean;
  documentPanel?: boolean;
}) {
  const scene = useScene();
  const { chats: deskChats, forks, branch, setReveal } = useDeskPeers();
  const { target: owner, firstMeeting } = useLabConversation();
  const markRead = useEffectEvent((id: string) => scene.directory.markRead(id));
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- record a fixture read only when the timeline is shown, including after a drop
  useEffect(() => {
    if (visible && owner.kind === "main") markRead(owner.botId);
  }, [visible, owner.botId, owner.kind]);
  const clock = useConversationClock(scene.clock);
  const translate = useMessages();
  const { store, placement, locale } = scene;
  const desk = placement === "collage" && !scene.isReference;
  const fork = forks.find((f) => f.owner.conversationId === owner.conversationId);
  const origin = deskChats.find((c) => c.owner.conversationId === fork?.origin.conversationId);
  const presence = usePresence().label;
  if (firstMeeting)
    return <FirstMeeting locale={locale} islandId={scene.islandId} documentPanel={documentPanel} />;
  return (
    <LabConversation
      context={{ ...scene, clock }}
      visible={visible}
      desk={desk}
      documentPanel={documentPanel}
      onBranch={
        desk && !documentPanel && owner.kind === "main" && branch
          ? (order, text) => {
              const next = branch(owner, order, text);
              if (openDeskFork(store, next, translate))
                setReveal?.({ destination: "branch", fork: next });
            }
          : undefined
      }
      forkHeader={
        fork &&
        origin && (
          <button
            type="button"
            data-fork-origin=""
            aria-label={pick(
              {
                zh: "返回 " + owner.targetLabel + " 的原对话",
                en: "Return to the conversation with " + owner.targetLabel,
              },
              locale,
            )}
            onClick={() => {
              if (openDeskChat(store, origin)) setReveal?.({ destination: "origin", fork });
            }}
          >
            <ArrowBendUpLeft size={13} aria-hidden />
            <strong>{owner.targetLabel}</strong>
            <span>{fork.source[locale].replaceAll("**", "")}</span>
          </button>
        )
      }
      panelIdentity={
        <button
          type="button"
          data-chat-island=""
          aria-label={pick(
            { zh: owner.targetLabel + " 的伴侣小卡", en: owner.targetLabel + " companion card" },
            locale,
          )}
          popoverTarget={scene.islandId + "-" + owner.botId}
        >
          <ConversationIsland compact />
        </button>
      }
      leftToolbarSlot={
        placement === "collage" && scene.isReference ? (
          <ContextRing usage={{ usedTokens: 56420, limitTokens: 200000 }} />
        ) : null
      }
      header={
        placement === "collage" ? null : placement === "page" || placement === "corner" ? (
          <header data-slot="conversation-header" data-lab-heading={placement}>
            <button
              type="button"
              onClick={() => scene.setSlot(scene.slot === "companion" ? null : "companion")}
            >
              <img src={mira.headshot.src} width={34} height={34} alt="" />
              <span>
                {target.targetLabel}
                <small>{presence}</small>
              </span>
            </button>
            <button
              type="button"
              aria-label={pick(notes, locale)}
              onClick={() => store.addViewToResources(notesResource)}
            >
              <BookOpen size={16} />
              <span>{pick(notes, locale)}</span>
            </button>
          </header>
        ) : (
          <ConversationHeader
            subject={{ kind: "bot", name: target.targetLabel, avatar: mira.headshot.src }}
            projectName={target.projectName}
            onOpenCompanion={() => scene.setSlot(scene.slot === "companion" ? null : "companion")}
          />
        )
      }
    />
  );
}

function Notes({ resource, container, visible }: ViewProps<"file">) {
  const { locale, placement, store, islandId, isReference } = useScene();
  if (placement === "collage")
    return (
      <>
        <ReadingDocument path={resource.path} />
        {visible && container === "focus" && !isReference && (
          <DocumentChat
            store={store}
            locale={locale}
            islandId={islandId}
            island={<ConversationIsland />}
          >
            <ConversationBody visible documentPanel />
          </DocumentChat>
        )}
      </>
    );
  return (
    <article data-lab-notes="">
      <h1>{pick(notes, locale)}</h1>
      <p>
        {pick(
          {
            zh: "平板和桌面各自离线工作，回到网络后按段落对齐。对齐依据是每条批注的时间戳和所在段落。",
            en: "The tablet and desktop can work offline. Match annotations by timestamp and paragraph when both reconnect.",
          },
          locale,
        )}
      </p>
      <p>
        {pick(
          {
            zh: "同一段落出现离线分歧时，并排保留两份原文，由你决定保留哪一份。",
            en: "When offline edits conflict, keep both versions side by side for review.",
          },
          locale,
        )}
      </p>
    </article>
  );
}

function Companion() {
  const { openSettings } = useScene();
  const { models } = useLabConversation();
  const model = resolveModelBySlug(models.catalog, models.activeSlug);
  return (
    <CompanionCard
      onSelectModel={() => openSettings("models")}
      onSelectProject={() => openSettings("projects")}
      bot={{
        id: target.botId,
        displayName: target.targetLabel,
        statusSubtitle: usePresence().label,
        portraitSrc: mira.headshot.src,
        modelLabel: model.name,
        effortLabel: models.effortId,
        contextUsage: null,
        project: { id: target.projectId, name: target.projectName },
        runningWorkers: [],
        skills: [],
        persona: null,
      }}
    />
  );
}

function Inbox() {
  const { pending, resolve, locale, setSlot } = useScene();
  return (
    <InboxCard
      pendingItems={
        pending
          ? [
              {
                id: "notes",
                kind: "approval",
                summary: pick({ zh: "是否保留两份批注？", en: "Keep both annotations?" }, locale),
                sourceLabel: target.targetLabel,
                timestampLabel: "09:42",
              },
            ]
          : []
      }
      runningTasks={[]}
      activityEntries={[]}
      onApproveItem={resolve}
      onDismissItem={resolve}
      onClose={() => setSlot(null)}
    />
  );
}

function PinnedProfile({ resource }: ViewProps<"bot-profile">) {
  const { chats: deskChats } = useDeskPeers();
  const { directory, fixtures, locale, openSettings } = useScene();
  const chat = deskChats.find(({ owner }) => owner.botId === resource.botId);
  if (!chat) return null;
  return (
    <ConversationScope conversationId={chat.owner.conversationId}>
      <NeighborProfile {...{ directory, fixtures, locale, openSettings }} />
    </ConversationScope>
  );
}

// Keep production identity, container constraints and docking. Only replace the connected views.
const manifests = EXODUS_VIEW_MANIFESTS.flatMap<AnyViewManifest>((manifest) => {
  switch (manifest.kind) {
    case "contacts":
      return [{ ...manifest, load: async () => ({ default: Contacts }) }];
    case "conversation":
      return [{ ...manifest, load: async () => ({ default: Conversation }) }];
    case "bot-profile":
      return [{ ...manifest, load: async () => ({ default: PinnedProfile }) }];
    case "file":
      return [{ ...manifest, load: async () => ({ default: Notes }) }];
    default:
      return [];
  }
});

// Only this experiment makes the conversation a movable view instead of a permanent anchor.
const deskManifests = (peers: ReturnType<typeof useDeskPeers>, roomTitle: DeskRooms["title"]) =>
  manifests.map<AnyViewManifest>((manifest) => {
    if (manifest.kind === "bot-profile")
      return {
        ...manifest,
        title: (resource: ViewProps<"bot-profile">["resource"], translate: MessageResolver) =>
          (peers.title(resource.botId) ??
            getNeighborAvatarById(resource.botId)?.displayName ??
            resource.botId) +
          " · " +
          translate(msg("Profile")),
      };
    if (manifest.kind === "conversation")
      return {
        ...manifest,
        containers: ["activity", "resources"],
        title: (resource: ViewProps<"conversation">["resource"], translate: MessageResolver) => {
          const chat = peers.views.find((c) => c.owner.conversationId === resource.conversationId);
          return (
            chat?.title(translate) ??
            peers.title(resource.conversationId) ??
            roomTitle(resource.conversationId) ??
            resource.conversationId
          );
        },
      };
    if (manifest.kind === "file")
      return {
        ...manifest,
        containers: [...manifest.containers, "activity"],
        title: (resource: ViewProps<"file">["resource"], translate: MessageResolver) =>
          readingDocumentTitle(resource.path, translate),
        widthHint: { preferredPx: RESOURCES_DEFAULT_WIDTH_PX },
      };
    return manifest;
  });

function LabDock() {
  const { chats: deskChats } = useDeskPeers();
  const {
    slot,
    setSlot,
    locale,
    placement,
    store,
    islandId,
    directory,
    fixtures,
    openSettings,
    isReference,
  } = useScene();
  const island = placement === "collage";
  const sidebarInbox = island && !isReference;
  const { effectiveLayout, selected } = useDeskLayout(store);
  const dock = useActivityRightDock(slot !== null);
  return (
    <>
      {!sidebarInbox && (
        <>
          {placement !== "rail" && <PendingEntry />}
          <button
            type="button"
            data-ex-topbar-btn=""
            aria-label={pick({ zh: "伴侣小卡", en: "Companion card" }, locale)}
            popoverTarget={island ? islandId + "-" + selected.botId : undefined}
            aria-expanded={island ? undefined : slot === "companion"}
            onClick={island ? undefined : () => setSlot(slot === "companion" ? null : "companion")}
          >
            <IdentificationCard size={16} />
          </button>
        </>
      )}
      {island &&
        deskChats.map(({ owner }) => (
          <ConversationScope key={owner.botId} conversationId={owner.conversationId}>
            <IslandDetails
              id={islandId + "-" + owner.botId}
              locale={locale}
              directory={directory}
              fixtures={fixtures}
              openSettings={openSettings}
              onPin={() => pinDeskProfile(store, owner)}
              onOpen={() => setSlot(null)}
            >
              <ConversationIsland />
            </IslandDetails>
          </ConversationScope>
        ))}
      <WorkbenchToggle
        open={!effectiveLayout.resources.collapsed}
        onToggle={() =>
          toggleWorkspaceResources(
            store,
            placement === "collage" ? [] : [{ resource: notesResource }],
          )
        }
      />
      {!sidebarInbox && (
        <RightDockCardHost
          {...bindActivityDock(dock)}
          activeSlot={slot}
          onDismissDock={() => setSlot(null)}
          companionContent={island ? null : <Companion />}
          inboxContent={<Inbox />}
        />
      )}
    </>
  );
}

export default function LabWorkspace({
  context,
  placement,
}: {
  readonly context: LabRenderContext;
  readonly placement: Placement;
}) {
  const translate = useMessages();
  const [column] = useState(createActivityColumn);
  const directory = useSpecimenDirectory(context.locale);
  const rooms = useDeskRooms(directory, context.locale);
  const peers = useDeskPeers();
  const { chats: deskChats } = peers;
  const islandId = useId();
  const startDragRef = useRef<DockDragController["startTabDrag"]>(null);
  const [slot, setSlot] = useState<RightDockSlot>(null);
  const [store] = useState(() => {
    const workspace = createSpaceStore({
      storage: null,
      viewManifests: placement === "collage" ? deskManifests(peers, rooms.title) : manifests,
    });
    if (placement === "collage") {
      arrangeReadingDesk(
        workspace,
        translate,
        context.comparing || window.innerWidth < NAV_COMPACT_WIDTH + RESOURCES_DEFAULT_WIDTH_PX,
      );
    }
    return workspace;
  });
  const navigation = useDeskNavigation();
  const freeformDocking =
    placement === "collage"
      ? {
          startDragRef,
          textOnly: !context.isReference,
          featuredTabs: deskChats
            .filter(
              ({ owner }) =>
                !peers.sessions.some(
                  (s) => s.target.conversationId === owner.conversationId && s.firstMeeting,
                ),
            )
            .map(({ owner, ref }) => {
              const popoverId = islandId + "-" + owner.botId;
              const island = (compact = false) => (
                <ConversationScope conversationId={owner.conversationId}>
                  <ConversationIsland compact={compact} />
                </ConversationScope>
              );
              return {
                id: ref.identityKey,
                soloContent: island(),
                compactContent: island(true),
                activeAccessory: (
                  <button
                    type="button"
                    data-island-opener=""
                    popoverTarget={popoverId}
                    aria-haspopup="dialog"
                  >
                    {island()}
                  </button>
                ),
                popoverId,
              };
            }),
          views: [
            ...deskChats.map(({ ref, owner }) => ({
              ref,
              label: owner.targetLabel,
              icon: ChatCircleDots,
            })),
            ...(!context.isReference
              ? rooms.views.map(({ ref, displayName }) => ({
                  ref,
                  label: displayName,
                  icon: ChatCircleDots,
                }))
              : []),
            ...readingDocuments(translate),
          ],
          moveLabel: pick({ zh: "移到这里", en: "Move here" }, context.locale),
          mergeLabel: pick({ zh: "并入", en: "Merge into" }, context.locale),
          focusLabel: pick({ zh: "专注阅读", en: "Focus" }, context.locale),
          exitFocusLabel: pick({ zh: "退出专注", en: "Exit focus" }, context.locale),
          closeLabel: pick({ zh: "关闭分区", en: "Close pane" }, context.locale),
          emptyHint: pick(
            { zh: "拖到这里，或点 ＋ 添加视图", en: "Drop a view here or use + to add one" },
            context.locale,
          ),
        }
      : undefined;
  const { resolvedRun, setResolvedRun } = useLabConversation();
  const run = useLabClockValue(context.clock, (s) => s.runId);
  const pending = resolvedRun !== run && (placement === "rail" || placement === "topbar");
  const [section, setSection] = useState<SettingsSectionId | "extensions" | null>(null);
  const fixtures = useSpecimenSettings(context.locale, pending, []);
  const closeSettings = () => setSection(null);
  function openSettings(next: SettingsSectionId | "extensions") {
    for (const { owner } of deskChats)
      document.getElementById(islandId + "-" + owner.botId)?.hidePopover();
    setSlot(null);
    setSection(next);
  }
  // A global accelerator must never open two modal focus boundaries at once.
  useWorkspaceSettingsShortcut(
    () => openSettings(section ?? "profile"),
    !context.comparing && !directory.modal,
  );
  return (
    <MotionConfig reducedMotion={fixtures.reduced ? "always" : "user"}>
      <LabPreferences value={fixtures.general}>
        <ActivityColumnContext value={column}>
          <SceneContext
            value={{
              ...context,
              placement,
              islandId,
              startDragRef,
              navigation,
              fixtures,
              directory,
              rooms,
              store,
              slot,
              setSlot,
              openSettings,
              pending,
              resolve: () => setResolvedRun(run),
            }}
          >
            <DeskCreationDialogs />
            <ExodusShell
              layoutMenu={
                placement === "collage" && !context.isReference
                  ? {
                      create: pick(
                        { zh: "将当前布局存为新空间", en: "Save layout as new space" },
                        context.locale,
                      ),
                      pin: pick(
                        { zh: "更新当前空间布局", en: "Update current layout" },
                        context.locale,
                      ),
                      back: pick(
                        { zh: "返回上一布局", en: "Back to previous layout" },
                        context.locale,
                      ),
                    }
                  : undefined
              }
              navigationToggleSlot={
                placement === "collage" ? (
                  <DeskNavigationToggle
                    navigation={navigation}
                    store={store}
                    locale={context.locale}
                  />
                ) : undefined
              }
              theme={context.theme}
              textScale={fixtures.scale}
              settingsOpen={section !== null}
              onSettingsOpenChange={(open) => (open ? openSettings("profile") : closeSettings())}
              renderSettingsOverlay={() => (
                <Suspense fallback={null}>
                  <LabSettings
                    context={context}
                    store={store}
                    fixtures={fixtures}
                    directory={directory}
                    section={section ?? "profile"}
                    onSelect={setSection}
                    onClose={closeSettings}
                    onInbox={() => {
                      closeSettings();
                      if (placement === "collage" && !context.isReference) {
                        const { activeSpaceId, effectiveLayout } = store.getSnapshot();
                        navigation.set(activeSpaceId, {
                          ...navigation.get(activeSpaceId),
                          hidden: false,
                        });
                        if (!effectiveLayout.navigation.expanded) store.toggleNavigationExpanded();
                        navigation.setInboxOpen(true);
                      } else setSlot("inbox");
                    }}
                  />
                </Suspense>
              )}
              store={store}
              freeformDocking={freeformDocking}
              activeConversationId={placement === "collage" ? null : target.conversationId}
              topBarTrailingSlot={<LabDock />}
              windowControlsSlot={context.windowControlsSlot}
            />
          </SceneContext>
        </ActivityColumnContext>
      </LabPreferences>
    </MotionConfig>
  );
}
