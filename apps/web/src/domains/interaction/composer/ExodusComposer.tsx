import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import { BotAvatarComposerFab } from "./placement/BotAvatarComposerFab";
import { FloatingComposerFrame } from "./placement/FloatingComposerFrame";
import { StaggeredRadialBotMenu } from "./placement/StaggeredRadialBotMenu";
import { defaultSpaceStore } from "~/space/spaceStore";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { DEFAULT_COMPOSER_FLOATING_BOUNDS, type FloatingBounds } from "~/space/spaceLayout";
import { useProjects } from "~/environments/entities";
import { useEnvironment } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { ArrowsInSimple, ArrowsOutSimple, GitFork, Minus, Monitor, UsersThree } from "~/ui/icons";

import { InlineSelectionHost } from "../selection/InlineSelectionHost";
import { defaultInteractionTargetStore } from "../target/interactionTargetStore";
import { useActiveInteractionTarget } from "../target/useInteractionTarget";
import { ConnectedExodusComposer } from "./ConnectedExodusComposer";
import { changeComposerPlacement } from "./placement/composerFocus";
import {
  deriveComposerTargetBinding,
  listComposerSwitchTargets,
  type ComposerSwitchTarget,
} from "./composerProjection";
import {
  initialFullscreenComposerBounds,
  moveComposer,
  readCurrentComposer,
  useComposerMode,
  useCurrentComposer,
} from "./placement/composerPlacement";
import "./composer.css";

export { ConnectedExodusComposer } from "./ConnectedExodusComposer";
export { ExodusComposer } from "./ExodusComposerView";
export { MainMatterMenu } from "../target/MainMatterMenu";

function isComposerShortcut(event: KeyboardEvent) {
  return (
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "u" &&
    !event.repeat
  );
}

export function ComposerPlacementToggle() {
  const gt = useGT();
  const floating = useComposerMode() === "floating";
  const label = floating ? gt("Dock composer") : gt("Float composer");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-ex-topbar-btn=""
            data-slot="composer-placement-button"
            aria-keyshortcuts="Meta+Shift+U Control+Shift+U"
            aria-label={label}
            onClick={() => changeComposerPlacement(floating ? "docked" : "floating")}
          />
        }
      >
        {floating ? (
          <ArrowsInSimple size={16} aria-hidden="true" />
        ) : (
          <ArrowsOutSimple size={16} aria-hidden="true" />
        )}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function TargetGlyph({ target }: { readonly target: ComposerSwitchTarget | null }) {
  if (target?.kind === "room") return <UsersThree size={16} aria-hidden="true" />;
  if (target?.kind === "fork" && !target.avatar) return <GitFork size={16} aria-hidden="true" />;
  if (target) {
    return <NeighborAvatar name={target.label} avatar={target.avatar} size={20} decorative />;
  }
  return <UsersThree size={16} aria-hidden="true" />;
}

export function FloatingComposerOverlay({
  environmentId,
  standalone = false,
  fullscreenResourceActive = false,
  onSendAccepted,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly standalone?: boolean;
  readonly fullscreenResourceActive?: boolean;
  readonly onSendAccepted?: (() => void) | undefined;
}) {
  const mode = useComposerMode();
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [ephemeralBounds, setEphemeralBounds] = useState<FloatingBounds | null>(null);
  const [prevFullscreen, setPrevFullscreen] = useState(fullscreenResourceActive);
  if (prevFullscreen !== fullscreenResourceActive) {
    setPrevFullscreen(fullscreenResourceActive);
    if (!fullscreenResourceActive && fullscreenOpen) {
      setFullscreenOpen(false);
      setEphemeralBounds(null);
    }
  }
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- toggles dock and float from the window shortcut
  useLayoutEffect(() => {
    if (standalone) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !isComposerShortcut(event)) return;
      event.preventDefault();
      const currentMode = readCurrentComposer().mode;
      changeComposerPlacement(currentMode === "floating" ? "docked" : "floating");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [standalone]);

  const showFullscreenFab =
    !standalone && fullscreenResourceActive && mode !== "floating" && !fullscreenOpen;
  const showEphemeralEditor =
    !standalone && fullscreenResourceActive && mode !== "floating" && fullscreenOpen;

  return (
    <>
      <InlineSelectionHost />
      {(standalone || mode === "floating") && (
        <FloatingEditor
          environmentId={environmentId}
          standalone={standalone}
          {...(standalone && {
            ephemeralBounds: ephemeralBounds ?? DEFAULT_COMPOSER_FLOATING_BOUNDS,
            onCommitEphemeralBounds: setEphemeralBounds,
          })}
          onSendAccepted={onSendAccepted}
        />
      )}
      {showFullscreenFab && (
        <FullscreenBotFabHost
          environmentId={environmentId}
          onOpen={() => {
            setEphemeralBounds(
              typeof window === "undefined"
                ? DEFAULT_COMPOSER_FLOATING_BOUNDS
                : initialFullscreenComposerBounds(window.innerWidth, window.innerHeight),
            );
            setFullscreenOpen(true);
          }}
        />
      )}
      {showEphemeralEditor && (
        <FloatingEditor
          environmentId={environmentId}
          standalone={false}
          ephemeralBounds={ephemeralBounds ?? DEFAULT_COMPOSER_FLOATING_BOUNDS}
          onCommitEphemeralBounds={setEphemeralBounds}
          onCollapseEphemeral={() => setFullscreenOpen(false)}
        />
      )}
    </>
  );
}

function FullscreenBotFabHost({
  environmentId,
  onOpen,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly onOpen: () => void;
}) {
  const activeTarget = useActiveInteractionTarget();
  const domainState = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "rooms",
    "forks",
  ]).state;
  const targets = listComposerSwitchTargets(domainState);
  const current =
    targets.find((target) => target.conversationId === activeTarget?.conversationId) ??
    targets[0] ??
    null;
  return <BotAvatarComposerFab target={current} onOpen={onOpen} />;
}

function FloatingEditorHeader({
  current,
  fallbackLabel,
  hostLabel,
  targets,
  activeConversationId,
  targetsOpen,
  isEphemeral,
  standalone,
  onToggleTargets,
  onSelectTarget,
  onCloseTargets,
  onCollapseEphemeral,
}: {
  readonly current: ComposerSwitchTarget | null;
  readonly fallbackLabel: string;
  readonly hostLabel: string;
  readonly targets: readonly ComposerSwitchTarget[];
  readonly activeConversationId: string | null | undefined;
  readonly targetsOpen: boolean;
  readonly isEphemeral: boolean;
  readonly standalone: boolean;
  readonly onToggleTargets: () => void;
  readonly onSelectTarget: (target: ComposerSwitchTarget) => void;
  readonly onCloseTargets: () => void;
  readonly onCollapseEphemeral?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <div data-slot="floating-composer-pill-group">
        <div data-slot="floating-composer-avatar-wrap">
          <button
            ref={setAnchorEl}
            type="button"
            data-slot="floating-composer-target"
            data-open={targetsOpen ? "true" : undefined}
            aria-expanded={targetsOpen}
            aria-haspopup="listbox"
            aria-label={gt("Switch conversation")}
            onClick={onToggleTargets}
          >
            <TargetGlyph target={current} />
            <span>{current?.label ?? fallbackLabel}</span>
          </button>
          <StaggeredRadialBotMenu
            open={targetsOpen}
            anchorEl={anchorEl}
            targets={targets}
            activeConversationId={activeConversationId}
            onSelect={onSelectTarget}
            onClose={onCloseTargets}
          />
        </div>
        <span data-slot="floating-composer-meta">
          <Monitor size={12} aria-hidden="true" />
          <span>{hostLabel}</span>
        </span>
      </div>
      {standalone ? null : isEphemeral ? (
        <button
          type="button"
          data-slot="composer-placement-button"
          aria-label={gt("Collapse composer")}
          onClick={onCollapseEphemeral}
        >
          <Minus size={14} aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          data-slot="composer-placement-button"
          aria-label={gt("Dock composer")}
          onClick={() => changeComposerPlacement("docked")}
        >
          <ArrowsInSimple size={14} aria-hidden="true" />
        </button>
      )}
    </>
  );
}

function FloatingEditor({
  environmentId,
  standalone,
  ephemeralBounds,
  onCommitEphemeralBounds,
  onCollapseEphemeral,
  onSendAccepted,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly standalone: boolean;
  readonly ephemeralBounds?: FloatingBounds | undefined;
  readonly onCommitEphemeralBounds?: ((bounds: FloatingBounds) => void) | undefined;
  readonly onCollapseEphemeral?: (() => void) | undefined;
  readonly onSendAccepted?: (() => void) | undefined;
}) {
  const spaceId = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    () => defaultSpaceStore.getSnapshot().activeSpaceId,
  );
  const gt = useGT();
  const slot = useCurrentComposer();
  const activeTarget = useActiveInteractionTarget();
  const domainState = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "currentBindings",
    "bindings",
    "rooms",
    "roomMembers",
    "grants",
    "forks",
  ]).state;
  const environment = useEnvironment(environmentId);
  const projects = useProjects();
  const [targetsOpen, setTargetsOpen] = useState(false);
  const binding = deriveComposerTargetBinding({
    domainState,
    activeTarget,
    projects: projects.filter((project) => project.environmentId === environmentId),
  });
  const targets = listComposerSwitchTargets(domainState);
  const current =
    targets.find((target) => target.conversationId === activeTarget?.conversationId) ?? null;
  const hostLabel = environment?.label?.trim() || gt("Local host");
  const isEphemeral = ephemeralBounds !== undefined && onCollapseEphemeral !== undefined;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Escape tucks an ephemeral fullscreen composer back into its Bot avatar
  useEffect(() => {
    if (!isEphemeral || !onCollapseEphemeral) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat)
        return;
      if (targetsOpen) {
        event.preventDefault();
        setTargetsOpen(false);
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest('[data-slot="floating-composer"]')) {
        event.preventDefault();
        onCollapseEphemeral();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isEphemeral, onCollapseEphemeral, targetsOpen]);

  return (
    <FloatingComposerFrame
      spaceId={spaceId}
      saved={ephemeralBounds ?? slot.floatingBounds ?? DEFAULT_COMPOSER_FLOATING_BOUNDS}
      onCommit={(bounds, viewport) => {
        if (onCommitEphemeralBounds) {
          onCommitEphemeralBounds(bounds);
          return;
        }
        if (defaultSpaceStore.getSnapshot().activeSpaceId === spaceId)
          moveComposer(bounds, viewport);
      }}
      onSnapDock={!standalone && !isEphemeral ? () => changeComposerPlacement("docked") : undefined}
      header={
        <FloatingEditorHeader
          current={current}
          fallbackLabel={binding?.targetLabel ?? gt("No conversation selected")}
          hostLabel={hostLabel}
          targets={targets}
          activeConversationId={activeTarget?.conversationId}
          targetsOpen={targetsOpen}
          isEphemeral={isEphemeral}
          standalone={standalone}
          onToggleTargets={() => setTargetsOpen((open) => !open)}
          onSelectTarget={(target) => {
            defaultInteractionTargetStore.setExplicitTarget(
              { conversationId: target.conversationId },
              "user-select",
            );
            setTargetsOpen(false);
          }}
          onCloseTargets={() => setTargetsOpen(false)}
          onCollapseEphemeral={onCollapseEphemeral}
        />
      }
    >
      <ConnectedExodusComposer
        placement="float"
        ephemeralFloat={standalone || isEphemeral}
        environmentId={environmentId}
        showTargetStrip={false}
        onSendAccepted={onSendAccepted}
      />
    </FloatingComposerFrame>
  );
}
