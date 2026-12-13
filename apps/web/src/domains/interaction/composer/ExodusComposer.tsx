import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import { FloatingComposerFrame } from "./placement/FloatingComposerFrame";
import { defaultSpaceStore } from "~/space/spaceStore";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { DEFAULT_COMPOSER_FLOATING_BOUNDS } from "~/space/spaceLayout";
import { useProjects } from "~/environments/entities";
import { useEnvironment } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import {
  ArrowsInSimple,
  ArrowsOutSimple,
  FolderSimple,
  GitFork,
  Monitor,
  UsersThree,
} from "~/ui/icons";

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
  moveComposer,
  readSavedComposer,
  useComposerMode,
  useSavedComposer,
} from "./placement/composerPlacement";
import "./composer.css";

export { ConnectedExodusComposer } from "./ConnectedExodusComposer";
export { ExodusComposer } from "./ExodusComposerView";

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
}: {
  readonly environmentId: EnvironmentId | null;
  readonly standalone?: boolean;
}) {
  const mode = useComposerMode();
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- toggles dock and float from the window shortcut
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !isComposerShortcut(event)) return;
      event.preventDefault();
      const mode = readSavedComposer().mode;
      changeComposerPlacement(mode === "floating" ? "docked" : "floating");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <InlineSelectionHost />
      {mode === "floating" && (
        <FloatingEditor environmentId={environmentId} standalone={standalone} />
      )}
    </>
  );
}

function FloatingEditor({
  environmentId,
  standalone,
}: {
  environmentId: EnvironmentId | null;
  standalone: boolean;
}) {
  const spaceId = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    () => defaultSpaceStore.getSnapshot().activeSpaceId,
  );
  const gt = useGT();
  const slot = useSavedComposer();
  const activeTarget = useActiveInteractionTarget();
  const domainState = useExodusDomainProjection(environmentId).state;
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
  const projectLabel = binding?.projectName ?? gt("No project");

  return (
    <FloatingComposerFrame
      spaceId={spaceId}
      saved={slot.floatingBounds ?? DEFAULT_COMPOSER_FLOATING_BOUNDS}
      onCommit={(bounds, viewport) => {
        if (defaultSpaceStore.getSnapshot().activeSpaceId === spaceId)
          moveComposer(bounds, viewport);
      }}
      header={
        <>
          <button
            type="button"
            data-slot="floating-composer-target"
            aria-expanded={targetsOpen}
            aria-haspopup="listbox"
            aria-label={gt("Switch conversation")}
            onClick={() => setTargetsOpen((open) => !open)}
          >
            <TargetGlyph target={current} />
            <span>{current?.label ?? binding?.targetLabel ?? gt("No conversation selected")}</span>
          </button>
          <span data-slot="floating-composer-meta">
            <Monitor size={12} aria-hidden="true" />
            <span>{hostLabel}</span>
          </span>
          <span data-slot="floating-composer-meta">
            <FolderSimple size={12} aria-hidden="true" />
            <span>{projectLabel}</span>
          </span>
          {standalone ? (
            <button
              type="button"
              data-slot="composer-placement-button"
              aria-label={gt("Dock composer")}
              onClick={() => changeComposerPlacement("docked")}
            >
              <ArrowsInSimple size={14} aria-hidden="true" />
              <T>Dock composer</T>
            </button>
          ) : null}
          {targetsOpen ? (
            <ul
              role="listbox"
              data-slot="floating-composer-targets"
              aria-label={gt("Switch conversation")}
            >
              {targets.map((target) => (
                <li key={target.conversationId}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={target.conversationId === activeTarget?.conversationId}
                    aria-current={
                      target.conversationId === activeTarget?.conversationId ? "true" : undefined
                    }
                    onClick={() => {
                      defaultInteractionTargetStore.setExplicitTarget(
                        { conversationId: target.conversationId },
                        "user-select",
                      );
                      setTargetsOpen(false);
                    }}
                  >
                    <TargetGlyph target={target} />
                    <span>{target.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      }
    >
      <ConnectedExodusComposer
        placement="float"
        environmentId={environmentId}
        showTargetStrip={false}
      />
    </FloatingComposerFrame>
  );
}
