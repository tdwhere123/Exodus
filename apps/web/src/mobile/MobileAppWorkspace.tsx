import { useEffect, useReducer, useState, type Dispatch } from "react";

import { useTheme } from "~/appearance/useTheme";
import "./mobileR10.css";
import {
  INITIAL_MOBILE_NAV_STATE,
  mobileNavReducer,
  resolveMobileBackAction,
  type MobileNavAction,
  type MobileNavState,
  type MobileWorkspaceViewData,
} from "./mobileState";
import { MobileBotsScreen } from "./screens/MobileBotsScreen";
import { MobileChatScreen } from "./screens/MobileChatScreen";
import { MobileInboxScreen } from "./screens/MobileInboxScreen";
import { MobileConnectionPairingScreen } from "./screens/MobileConnectionPairingScreen";
import {
  MobileSettingsMonitoringScreen,
  MobileSettingsOverviewScreen,
  MobileWorkspaceMenuScreen,
} from "./screens/MobileWorkspaceAndSettingsScreens";
import { setBackButtonHandler, subscribeCapacitorAppLinks } from "~/platform/capacitorRuntime";
import { isNativeCapacitorRuntime } from "~/platform/capacitorRuntime";
import { readMobilePairingDeepLink, useMobilePairingLink } from "./mobilePairing";
import { useMobileWorkspaceData, type MobileWorkspaceActions } from "./useMobileWorkspaceData";

function MobileWorkspaceShell({
  nav,
  dispatch,
  data,
  actions,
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
  readonly swipePreviewOffset?: number | undefined;
  readonly themeId: string;
  readonly onSubmitPairingLink?: ((link: string) => Promise<string | null>) | undefined;
  readonly canPairRemotely?: boolean | undefined;
  readonly pairingLinkDraft?: string | undefined;
}) {
  const activeBot =
    (nav.activeBotId ? data.bots.find((b) => b.id === nav.activeBotId) : null) ??
    data.bots[0] ??
    null;

  const handleSend = () => {
    const trimmed = nav.composerDraft.trim();
    if (!trimmed) return;
    actions.sendMessage(trimmed);
    dispatch({ type: "set-composer-draft", draft: "" });
  };

  return (
    <div data-mobile-slot="root" data-exodus-shell="" data-exodus-theme={themeId}>
      {nav.overlay === "workspace-menu" ? (
        <MobileWorkspaceMenuScreen
          data={data}
          onClose={() => dispatch({ type: "close-overlay" })}
          onSelectTab={(tab) => dispatch({ type: "select-tab", tab })}
          onSelectInboxCategory={(category) =>
            dispatch({ type: "select-inbox-category", category })
          }
          onOpenOverlay={(overlay) => dispatch({ type: "open-overlay", overlay })}
        />
      ) : nav.overlay === "settings-overview" ? (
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
          onOpenModelPicker={() => {
            dispatch({ type: "select-tab", tab: "chat" });
            dispatch({ type: "open-overlay", overlay: "model-picker" });
          }}
        />
      ) : nav.overlay === "settings-connection" ? (
        <MobileConnectionPairingScreen
          onBack={() => dispatch({ type: "close-overlay" })}
          onSubmitPairingLink={onSubmitPairingLink ?? (async () => "配对不可用。")}
          initialLink={pairingLinkDraft}
        />
      ) : nav.overlay === "settings-monitoring" ? (
        <MobileSettingsMonitoringScreen
          data={data}
          onBack={() => dispatch({ type: "close-overlay" })}
          onToggleSource={actions.toggleMonitoringSource}
        />
      ) : nav.tab === "bots" ? (
        <MobileBotsScreen
          data={data}
          activeBot={activeBot}
          onSelectTab={(tab) => dispatch({ type: "select-tab", tab })}
          onOpenMenu={() => dispatch({ type: "open-overlay", overlay: "workspace-menu" })}
          onOpenBotChat={(botId) => dispatch({ type: "open-bot-chat", botId })}
          onOpenRoomChat={(roomId) => dispatch({ type: "open-room-chat", roomId })}
        />
      ) : nav.tab === "chat" ? (
        <MobileChatScreen
          data={data}
          activeBot={activeBot}
          overlay={nav.overlay}
          composerDraft={nav.composerDraft}
          selectedArtifactIndex={nav.selectedArtifactIndex}
          onSelectTab={(tab) => dispatch({ type: "select-tab", tab })}
          onOpenOverlay={(overlay) => dispatch({ type: "open-overlay", overlay })}
          onCloseOverlay={() => dispatch({ type: "close-overlay" })}
          onSelectBot={(botId) => dispatch({ type: "open-bot-chat", botId })}
          onSelectArtifact={(index) => dispatch({ type: "select-artifact", index })}
          onChangeDraft={(draft) => dispatch({ type: "set-composer-draft", draft })}
          onSendMessage={handleSend}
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
          category={nav.inboxCategory}
          expandedDeckIds={nav.expandedDeckIds}
          swipePreviewOffset={swipePreviewOffset}
          onSelectTab={(tab) => dispatch({ type: "select-tab", tab })}
          onSelectCategory={(category) => dispatch({ type: "select-inbox-category", category })}
          onStepCategory={(delta) => dispatch({ type: "step-inbox-category", delta })}
          onOpenMenu={() => dispatch({ type: "open-overlay", overlay: "workspace-menu" })}
          onOpenBotChat={(botId) => dispatch({ type: "open-bot-chat", botId })}
          onOpenDiff={() => {
            dispatch({ type: "select-tab", tab: "chat" });
            dispatch({ type: "open-overlay", overlay: "diff-stage" });
          }}
          onApprovePending={actions.approvePending}
          onRejectPending={actions.rejectPending}
          onToggleDeck={(deckId) => dispatch({ type: "toggle-deck", deckId })}
        />
      )}
    </div>
  );
}

export interface MobileAppWorkspaceViewProps {
  readonly data: MobileWorkspaceViewData;
  readonly actions: MobileWorkspaceActions;
  readonly initialNavState?: Partial<MobileNavState>;
  readonly swipePreviewOffset?: number | undefined;
  readonly themeId?: string;
}

export function MobileAppWorkspaceView({
  data,
  actions,
  initialNavState,
  swipePreviewOffset,
  themeId = "grove",
}: MobileAppWorkspaceViewProps) {
  const [nav, dispatch] = useReducer(mobileNavReducer, {
    ...INITIAL_MOBILE_NAV_STATE,
    ...initialNavState,
  });

  return (
    <MobileWorkspaceShell
      nav={nav}
      dispatch={dispatch}
      data={data}
      actions={actions}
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

  return (
    <MobileWorkspaceShell
      nav={nav}
      dispatch={dispatch}
      data={data}
      actions={actions}
      themeId={theme}
      onSubmitPairingLink={pairing.pairWithLink}
      canPairRemotely={canPairRemotely}
      pairingLinkDraft={pairingLinkDraft}
    />
  );
}
