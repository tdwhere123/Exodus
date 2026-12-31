import { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { AnimatePresence, LayoutGroup } from "motion/react";
import {
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
} from "react";

import { useTheme } from "~/appearance/useTheme";
import {
  createInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import {
  isNativeCapacitorRuntime,
  setBackButtonHandler,
  subscribeCapacitorAppLinks,
} from "~/platform/capacitorRuntime";
import "../shell/workspaceAppearance.css";
import "./mobileChrome.css";
import "./mobileOverlays.css";
import "./mobileScreens.css";
import "./mobileR10.css";
import { MobileOverlayStage } from "./components/MobileMotion";
import { readMobilePairingDeepLink, useMobilePairingLink } from "./mobilePairing";
import {
  INITIAL_MOBILE_NAV_STATE,
  mobileNavReducer,
  resolveMobileBackAction,
  type MobileComposerState,
  type MobileNavAction,
  type MobileNavState,
  type MobileWorkspaceViewData,
} from "./mobileState";
import { MobileBotsScreen } from "./screens/MobileBotsScreen";
import { MobileChatScreen } from "./screens/MobileChatScreen";
import { MobileConnectionPairingScreen } from "./screens/MobileConnectionPairingScreen";
import { MobileInboxScreen } from "./screens/MobileInboxScreen";
import { MobileOnboardingPairingScreen } from "./screens/MobileOnboardingPairingScreen";
import { MobileModelPickerSheet, useMobileEffortOptions } from "./screens/MobileModelPickerSheet";
import { MobileSettingsMonitoringScreen } from "./screens/MobileSettingsMonitoringScreen";
import { MobileSettingsOverviewScreen } from "./screens/MobileSettingsOverviewScreen";
import { MobileWorkspaceMenuScreen } from "./screens/MobileWorkspaceMenuScreen";
import { useMobileWorkspaceData, type MobileWorkspaceActions } from "./useMobileWorkspaceData";

function MobileWorkspaceShell({
  nav,
  dispatch,
  data,
  actions,
  composerState,
  onChangeDraft,
  onSendMessage,
  swipePreviewOffset,
  themeId,
  onSubmitPairingLink,
  canPairRemotely,
  pairingLinkDraft,
}: {
  readonly nav: MobileNavState;
  readonly dispatch: Dispatch<MobileNavAction>;
  readonly data: MobileWorkspaceViewData;
  readonly actions: MobileWorkspaceActions;
  readonly composerState: MobileComposerState;
  readonly onChangeDraft: (draft: string) => void;
  readonly onSendMessage: () => void;
  readonly swipePreviewOffset?: number | undefined;
  readonly themeId: string;
  readonly onSubmitPairingLink?: ((link: string) => Promise<string | null>) | undefined;
  readonly canPairRemotely?: boolean | undefined;
  readonly pairingLinkDraft?: string | undefined;
}) {
  const navGroupId = useId();
  const root = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keep the shell height in sync with Android keyboards that only resize the visual viewport.
  useEffect(() => {
    const viewport = window.visualViewport;
    const shell = root.current;
    if (!viewport || !shell) return;
    const resize = () => {
      if (viewport.scale === 1) {
        const keyboardShrunk = viewport.height > 0 && viewport.height < window.innerHeight - 1;
        shell.style.height = keyboardShrunk ? `${viewport.height}px` : "100%";
      }
    };
    resize();
    viewport.addEventListener("resize", resize);
    return () => viewport.removeEventListener("resize", resize);
  }, []);
  const activeBot = nav.activeBotId
    ? (data.bots.find((b) => b.id === nav.activeBotId) ?? null)
    : null;

  const { effortOptions, activeEffort } = useMobileEffortOptions(data.reasoningEffort);

  const openBotChat = (botId: string) => {
    dispatch({ type: "open-bot-chat", botId });
  };

  const openRoomChat = (roomId: string) => {
    dispatch({ type: "open-room-chat", roomId });
    const matchedRoom = data.rooms.find((room) => room.id === roomId);
    if (matchedRoom?.conversationId) {
      actions.selectConversationTarget?.(ConversationId.make(matchedRoom.conversationId));
    }
  };

  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const showOnboarding =
    Boolean(canPairRemotely) &&
    Boolean(onSubmitPairingLink) &&
    data.hostConnectionState === "unpaired" &&
    !onboardingDismissed;

  const hasShellOverlay =
    nav.overlay === "workspace-menu" ||
    nav.overlay === "settings-overview" ||
    nav.overlay === "settings-model-picker" ||
    nav.overlay === "settings-connection" ||
    nav.overlay === "settings-monitoring";

  return (
    <div ref={root} data-mobile-slot="root" data-exodus-shell="" data-exodus-theme={themeId}>
      {showOnboarding && onSubmitPairingLink ? (
        <MobileOnboardingPairingScreen
          initialLink={pairingLinkDraft}
          bots={data.bots}
          workspaceName={data.workspaceName}
          onSubmitPairingLink={onSubmitPairingLink}
          onComplete={() => {
            setOnboardingDismissed(true);
            dispatch({ type: "select-tab", tab: "inbox" });
          }}
        />
      ) : (
        <>
          <LayoutGroup id={navGroupId}>
            <div
              data-mobile-part="base-stage"
              aria-hidden={hasShellOverlay || undefined}
              inert={hasShellOverlay ? true : undefined}
            >
              {nav.tab === "bots" ? (
                <MobileBotsScreen
                  data={data}
                  activeBot={activeBot}
                  onSelectTab={(tab) => dispatch({ type: "select-tab", tab })}
                  onOpenMenu={() => dispatch({ type: "open-overlay", overlay: "workspace-menu" })}
                  onOpenBotChat={openBotChat}
                  onOpenRoomChat={openRoomChat}
                />
              ) : nav.tab === "chat" ? (
                <MobileChatScreen
                  data={data}
                  activeBot={activeBot}
                  overlay={nav.overlay}
                  composerDraft={composerState.draftText}
                  controls={actions.composerControls}
                  sendPhase={composerState.sendPhase}
                  sendErrorReason={composerState.sendErrorReason}
                  canSend={composerState.canSend}
                  canRetryUnknown={composerState.canRetryUnknown}
                  roomCoordinatorHint={composerState.roomCoordinatorHint}
                  selectedArtifactIndex={nav.selectedArtifactIndex}
                  onSelectTab={(tab) => dispatch({ type: "select-tab", tab })}
                  onOpenOverlay={(overlay) => dispatch({ type: "open-overlay", overlay })}
                  onCloseOverlay={() => dispatch({ type: "close-overlay" })}
                  onSelectBot={openBotChat}
                  onSelectRoom={openRoomChat}
                  onSelectArtifact={(index) => dispatch({ type: "select-artifact", index })}
                  onChangeDraft={onChangeDraft}
                  onSendMessage={onSendMessage}
                  onRetryUnknownSend={actions.retryUnknownSend}
                  onDismissSendRecovery={actions.dismissSendRecovery}
                  onApproveDecision={actions.approveThreadDecision}
                  onSelectModel={(modelId, providerId) => {
                    actions.selectModel(modelId, providerId);
                    dispatch({ type: "close-overlay" });
                  }}
                  onSelectEffort={actions.selectEffort}
                />
              ) : (
                <MobileInboxScreen
                  data={data}
                  activeBot={activeBot}
                  viewMode={nav.inboxViewMode}
                  category={nav.inboxCategory}
                  expandedDeckIds={nav.expandedDeckIds}
                  swipePreviewOffset={swipePreviewOffset}
                  onSelectTab={(tab) => dispatch({ type: "select-tab", tab })}
                  onSelectViewMode={(viewMode) =>
                    dispatch({ type: "select-inbox-view-mode", viewMode })
                  }
                  onSelectCategory={(category) =>
                    dispatch({ type: "select-inbox-category", category })
                  }
                  onStepCategory={(delta) => dispatch({ type: "step-inbox-category", delta })}
                  onOpenMenu={() => dispatch({ type: "open-overlay", overlay: "workspace-menu" })}
                  onOpenBotChat={openBotChat}
                  onOpenRoomChat={openRoomChat}
                  onOpenDiff={() => {
                    dispatch({ type: "select-tab", tab: "chat" });
                    dispatch({ type: "open-overlay", overlay: "diff-stage" });
                  }}
                  onGrantDecision={actions.approveThreadDecision}
                  onApprovePending={actions.approvePending}
                  onRejectPending={actions.rejectPending}
                  onToggleDeck={(deckId) => dispatch({ type: "toggle-deck", deckId })}
                />
              )}
            </div>
          </LayoutGroup>

          <AnimatePresence initial={false}>
            {nav.overlay === "workspace-menu" ? (
              <MobileOverlayStage key="workspace-menu" direction="left">
                <MobileWorkspaceMenuScreen
                  data={data}
                  onClose={() => dispatch({ type: "close-overlay" })}
                  onSelectTab={(tab) => dispatch({ type: "select-tab", tab })}
                  onSelectInboxCategory={(category) =>
                    dispatch({ type: "select-inbox-category", category })
                  }
                  onOpenOverlay={(overlay) => dispatch({ type: "open-overlay", overlay })}
                />
              </MobileOverlayStage>
            ) : nav.overlay === "settings-overview" || nav.overlay === "settings-model-picker" ? (
              <MobileOverlayStage key="settings-overview" direction="right">
                <MobileSettingsOverviewScreen
                  data={data}
                  onBack={() => dispatch({ type: "close-overlay" })}
                  onOpenMonitoring={() =>
                    dispatch({ type: "open-overlay", overlay: "settings-monitoring" })
                  }
                  onCycleTheme={actions.cycleTheme}
                  {...(canPairRemotely
                    ? {
                        onOpenConnections: () =>
                          dispatch({ type: "open-overlay", overlay: "settings-connection" }),
                      }
                    : {})}
                  onOpenModelPicker={() =>
                    dispatch({ type: "open-overlay", overlay: "settings-model-picker" })
                  }
                />
                <AnimatePresence initial={false}>
                  {nav.overlay === "settings-model-picker" ? (
                    <MobileModelPickerSheet
                      key="settings-model-picker"
                      models={data.models}
                      reasoningEffort={data.reasoningEffort}
                      targetName={activeBot?.name ?? "Exodus"}
                      disabled={
                        actions.composerControls ? !actions.composerControls.model?.enabled : false
                      }
                      effortOptions={effortOptions}
                      activeEffort={activeEffort}
                      onCloseOverlay={() => dispatch({ type: "close-overlay" })}
                      onSelectModel={(modelId, providerId) => {
                        actions.selectModel(modelId, providerId);
                        dispatch({ type: "close-overlay" });
                      }}
                      onSelectEffort={actions.selectEffort}
                    />
                  ) : null}
                </AnimatePresence>
              </MobileOverlayStage>
            ) : nav.overlay === "settings-connection" ? (
              <MobileOverlayStage key="settings-connection" direction="right">
                <MobileConnectionPairingScreen
                  onBack={() => dispatch({ type: "close-overlay" })}
                  onSubmitPairingLink={onSubmitPairingLink ?? (async () => "配对不可用。")}
                  initialLink={pairingLinkDraft}
                  environments={data.environments}
                  selectedEnvironmentId={data.environmentId}
                  onSelectEnvironment={(id) => {
                    if (id === data.environmentId) return;
                    actions.selectEnvironment?.(id);
                    dispatch({ type: "clear-conversation-target" });
                  }}
                />
              </MobileOverlayStage>
            ) : nav.overlay === "settings-monitoring" ? (
              <MobileOverlayStage key="settings-monitoring" direction="right">
                <MobileSettingsMonitoringScreen
                  data={data}
                  onBack={() => dispatch({ type: "close-overlay" })}
                  onToggleSource={actions.toggleMonitoringSource}
                />
              </MobileOverlayStage>
            ) : null}
          </AnimatePresence>
        </>
      )}
    </div>
  );
}

export interface MobileAppWorkspaceViewProps {
  readonly data: MobileWorkspaceViewData;
  readonly actions: MobileWorkspaceActions;
  readonly initialNavState?: Partial<MobileNavState>;
  readonly initialComposerDraft?: string | undefined;
  readonly interactionStore?: InteractionTargetStore | undefined;
  readonly swipePreviewOffset?: number | undefined;
  readonly themeId?: string;
}

function createFixtureInteractionStore(
  conversationId: ConversationId,
  initialDraft: string | undefined,
): InteractionTargetStore {
  const store = createInteractionTargetStore({
    storage: null,
    session: {
      environmentId: EnvironmentId.make("mobile-view"),
      localSubjectId: "mobile-view-user",
      canSend: true,
    },
  });
  if (initialDraft && initialDraft.length > 0) {
    store.setDraftText(conversationId, initialDraft);
  }
  return store;
}

export function MobileAppWorkspaceView({
  data,
  actions,
  initialNavState,
  initialComposerDraft,
  interactionStore,
  swipePreviewOffset,
  themeId = "grove",
}: MobileAppWorkspaceViewProps) {
  const [nav, dispatch] = useReducer(mobileNavReducer, {
    ...INITIAL_MOBILE_NAV_STATE,
    ...initialNavState,
  });

  const activeConversationId = ConversationId.make(
    data.activeConversation?.conversationId ??
      (nav.activeRoomId
        ? `room:${nav.activeRoomId}`
        : `bot:${nav.activeBotId ?? data.bots[0]?.id ?? "default"}`),
  );

  const [fallbackStore] = useState(() =>
    createFixtureInteractionStore(activeConversationId, initialComposerDraft),
  );
  const store = interactionStore ?? fallbackStore;

  const storeDraft = useSyncExternalStore(
    (listener) =>
      store.subscribeDraft
        ? store.subscribeDraft(activeConversationId, listener)
        : store.subscribe(listener),
    () => store.getDraft(activeConversationId),
    () => undefined,
  );

  const composerState: MobileComposerState = data.composer ?? {
    conversationId: activeConversationId,
    draftText: storeDraft?.text ?? "",
    sendPhase: "idle",
    sendErrorReason: null,
    canSend: (storeDraft?.text ?? "").trim().length > 0,
    canRetryUnknown: false,
  };

  const handleChangeDraft = (draft: string) => {
    if (actions.setComposerDraft) {
      actions.setComposerDraft(draft);
    } else {
      store.setDraftText(activeConversationId, draft);
    }
  };

  const handleSendMessage = () => {
    const trimmed = composerState.draftText.trim();
    if (!composerState.canSend) return;
    actions.sendMessage(trimmed);
  };

  return (
    <MobileWorkspaceShell
      nav={nav}
      dispatch={dispatch}
      data={data}
      actions={actions}
      composerState={composerState}
      onChangeDraft={handleChangeDraft}
      onSendMessage={handleSendMessage}
      swipePreviewOffset={swipePreviewOffset}
      themeId={themeId}
    />
  );
}

export function MobileAppWorkspace() {
  const { theme } = useTheme();
  const [nav, dispatch] = useReducer(mobileNavReducer, INITIAL_MOBILE_NAV_STATE);
  // Registers the mounted mobile shell as the Android hardware-back handler (a native listener held until unmount).
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the native back-button handler pointed at the current nav state
  useEffect(() => {
    setBackButtonHandler(() => {
      const action = resolveMobileBackAction(nav);
      if (action === null) return false;
      dispatch(action);
      return true;
    });
    return () => setBackButtonHandler(null);
  }, [nav]);
  const pairing = useMobilePairingLink();
  const canPairRemotely = isNativeCapacitorRuntime();
  const [pairingLinkDraft, setPairingLinkDraft] = useState("");
  // Receives exodus://pair deep links delivered by the Android shell (native listener held until unmount).
  // A deep link only opens the pairing screen with the link filled in; pairing waits for the user to tap 连接.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to native deep links while the mobile shell is mounted
  useEffect(() => {
    if (!canPairRemotely) return;
    return subscribeCapacitorAppLinks((url) => {
      const link = readMobilePairingDeepLink(url);
      if (link === null) return;
      setPairingLinkDraft(link);
      dispatch({ type: "open-overlay", overlay: "settings-connection" });
    });
  }, [canPairRemotely]);

  const { data, actions } = useMobileWorkspaceData({
    activeBotId: nav.activeBotId,
    activeRoomId: nav.activeRoomId,
  });

  const defaultBotId = data.bots[0]?.id ?? null;
  // Auto-select the real default primary Bot when connected and entering chat without a selected Bot or Room.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds chat tab to an existing primary bot once host data loads
  useEffect(() => {
    if (
      nav.tab === "chat" &&
      nav.activeBotId === null &&
      nav.activeRoomId === null &&
      data.hostConnectionState === "connected" &&
      defaultBotId !== null
    ) {
      dispatch({ type: "open-bot-chat", botId: defaultBotId });
    }
  }, [nav.tab, nav.activeBotId, nav.activeRoomId, data.hostConnectionState, defaultBotId]);

  const composerState: MobileComposerState = data.composer ?? {
    conversationId: null,
    draftText: "",
    sendPhase: "idle",
    sendErrorReason: null,
    canSend: false,
    canRetryUnknown: false,
  };

  return (
    <MobileWorkspaceShell
      nav={nav}
      dispatch={dispatch}
      data={data}
      actions={actions}
      composerState={composerState}
      onChangeDraft={(draft) => actions.setComposerDraft?.(draft)}
      onSendMessage={() => actions.sendMessage()}
      themeId={theme}
      onSubmitPairingLink={pairing.pairWithLink}
      canPairRemotely={canPairRemotely}
      pairingLinkDraft={pairingLinkDraft}
    />
  );
}
