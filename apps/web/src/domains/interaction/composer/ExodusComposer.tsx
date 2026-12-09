import { composerFocusAdapter } from "../editor/composerFocusBridge";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import { observeResize } from "~/ui/dom/observeResize";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { defaultSpaceStore } from "~/space/spaceStore";
import { DEFAULT_COMPOSER_FLOATING_BOUNDS, type FloatingBounds } from "~/space/spaceLayout";
import { useProjects } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { useExodusDomainProjection } from "~/state/exodus";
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
import {
  composerWantsFocus,
  consumeComposerFocus,
  deriveComposerTargetBinding,
  listComposerSwitchTargets,
  moveComposer,
  readSavedComposer,
  setComposerMode,
  useComposerMode,
  useSavedComposer,
  type ComposerSwitchTarget,
} from "./composerProjection";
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

function visibleComposerInput(placement: "dock" | "float", conversationId: string) {
  const inputs = document.querySelectorAll<HTMLElement>(
    `[data-composer-placement="${placement}"] :is([data-slot="composer-input"], [data-testid="composer-editor"])`,
  );
  return Array.from(inputs).find(
    (input) =>
      input.closest<HTMLElement>("[data-composer-conversation]")?.dataset.composerConversation ===
        conversationId &&
      !(input instanceof HTMLTextAreaElement && input.disabled) &&
      input.getAttribute("aria-readonly") !== "true" &&
      input.getClientRects().length > 0 &&
      input.closest('[inert], [aria-hidden="true"]') === null,
  );
}

let latestPlacementChange = 0;

/** Move the editor without leaving keyboard users or the draft caret behind. */
function changeComposerPlacement(mode: "docked" | "floating") {
  const previousMode = readSavedComposer().mode;
  if (previousMode === mode) return;
  const revision = ++latestPlacementChange;
  const targetStore = defaultInteractionTargetStore;
  const conversationId = targetStore.getActiveTarget()?.conversationId;
  const previous = conversationId
    ? visibleComposerInput(previousMode === "docked" ? "dock" : "float", conversationId)
    : undefined;
  const richSelection = previous ? composerFocusAdapter(previous)?.capture() : undefined;
  const selection =
    previous instanceof HTMLTextAreaElement
      ? ([previous.selectionStart, previous.selectionEnd, previous.selectionDirection] as const)
      : undefined;
  setComposerMode(mode);
  if (!conversationId) return;

  // The two placements are alternate React trees. Wait for the destination to commit.
  const focus = (retry: boolean) => {
    if (
      revision !== latestPlacementChange ||
      targetStore.getActiveTarget()?.conversationId !== conversationId ||
      readSavedComposer().mode !== mode
    )
      return;
    const input = visibleComposerInput(mode === "docked" ? "dock" : "float", conversationId);
    if (!input) {
      if (retry) requestAnimationFrame(() => focus(false));
      return;
    }
    const adapter = composerFocusAdapter(input);
    if (adapter) adapter.focus(richSelection);
    else {
      input.focus({ preventScroll: true });
      if (selection && input instanceof HTMLTextAreaElement) input.setSelectionRange(...selection);
    }
  };
  requestAnimationFrame(() => focus(true));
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

function trackDrag(
  event: ReactPointerEvent<HTMLElement>,
  origin: FloatingBounds,
  onMove: (bounds: FloatingBounds, done: boolean) => void,
) {
  const startX = event.clientX;
  const startY = event.clientY;
  const handle = event.currentTarget;
  handle.setPointerCapture(event.pointerId);
  const update = (next: PointerEvent, done: boolean) => {
    onMove(
      { ...origin, x: origin.x + (next.clientX - startX), y: origin.y + (next.clientY - startY) },
      done,
    );
  };
  const move = (next: PointerEvent) => update(next, false);
  const finish = (next: PointerEvent) => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", finish);
    handle.removeEventListener("pointercancel", finish);
    update(next, true);
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("pointercancel", finish);
}

const readWorkspaceLayout = () => defaultSpaceStore.getSnapshot().effectiveLayout;

export function FloatingComposerOverlay({
  environmentId,
  standalone = false,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly standalone?: boolean;
}) {
  const gt = useGT();
  const space = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    defaultSpaceStore.getSnapshot,
    defaultSpaceStore.getSnapshot,
  );
  const slot = useSavedComposer();
  const activeTarget = useActiveInteractionTarget();
  const domainState = useExodusDomainProjection(environmentId).state;
  const environment = useEnvironment(environmentId);
  const projects = useProjects();
  const layerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [frame, setFrame] = useState<{ width: number; height: number; panelHeight: number } | null>(
    null,
  );
  const [draftBounds, setDraftBounds] = useState<FloatingBounds | null>(null);
  const [targetsOpen, setTargetsOpen] = useState(false);
  const floating = slot.mode === "floating";
  const storedBounds = draftBounds ?? slot.floatingBounds ?? DEFAULT_COMPOSER_FLOATING_BOUNDS;
  const width = frame
    ? Math.min(storedBounds.width, Math.max(1, frame.width - 16))
    : storedBounds.width;
  const bounds = frame
    ? {
        ...storedBounds,
        width,
        x: Math.min(Math.max(0, storedBounds.x), Math.max(0, frame.width - width)),
        y: Math.min(Math.max(0, storedBounds.y), Math.max(0, frame.height - frame.panelHeight)),
      }
    : storedBounds;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- fits the panel to the live viewport without overwriting its saved position
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const panel = panelRef.current;
    if (!floating || !layer || !panel) return;
    const measure = () => {
      const width = layer.clientWidth;
      const height = layer.clientHeight;
      const panelHeight = panel.offsetHeight;
      setFrame((prior) =>
        prior?.width === width && prior.height === height && prior.panelHeight === panelHeight
          ? prior
          : { width, height, panelHeight },
      );
    };
    measure();
    const stopLayer = observeResize(layer, measure);
    const stopPanel = observeResize(panel, measure);
    return () => {
      stopLayer();
      stopPanel();
    };
  }, [floating]);
  const envProjects =
    environmentId === null
      ? []
      : projects.filter(
          (project) => project.environmentId === environmentId && project.isScratch !== true,
        );
  const scratchIds = new Set(
    projects
      .filter((project) => project.environmentId === environmentId && project.isScratch === true)
      .map((project) => project.id),
  );
  const binding = deriveComposerTargetBinding({
    domainState,
    activeTarget,
    projects: envProjects,
    isInternalScratchProject: (projectId) => scratchIds.has(projectId),
  });
  const targets = listComposerSwitchTargets(domainState);
  const current =
    targets.find((target) => target.conversationId === activeTarget?.conversationId) ?? null;
  const hostLabel = environment?.label?.trim() || gt("Local host");
  const projectLabel = binding?.projectName ?? gt("No project");

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- toggles dock and float from the window shortcut
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isComposerShortcut(event)) return;
      event.preventDefault();
      const mode = readSavedComposer().mode;
      changeComposerPlacement(mode === "floating" ? "docked" : "floating");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- focuses the composer after a quick ask mounts it
  useLayoutEffect(() => {
    if (!floating || !composerWantsFocus()) return;
    const input = layerRef.current?.querySelector<HTMLElement>(
      "[data-slot='composer-input'], [data-testid='composer-editor']",
    );
    if (input) {
      const adapter = composerFocusAdapter(input);
      if (adapter) adapter.focus();
      else input.focus();
    }
    if (input && document.activeElement === input) consumeComposerFocus();
  });

  const viewport = () => {
    const rect = layerRef.current?.getBoundingClientRect();
    return {
      width: rect?.width ?? window.innerWidth,
      height: rect?.height ?? window.innerHeight,
    };
  };

  return (
    <>
      <InlineSelectionHost layout={space.effectiveLayout} readLayout={readWorkspaceLayout} />
      {floating ? (
        <div ref={layerRef} data-slot="floating-composer-layer">
          <section
            ref={panelRef}
            data-slot="floating-composer"
            data-composer-placement="float"
            style={{ transform: `translate(${bounds.x}px, ${bounds.y}px)`, width: bounds.width }}
          >
            <header
              data-slot="floating-composer-header"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const target = event.target;
                if (target instanceof Element && target.closest("button")) return;
                trackDrag(event, bounds, (next, done) => {
                  if (done) {
                    setDraftBounds(null);
                    moveComposer(next, viewport());
                  } else {
                    setDraftBounds(next);
                  }
                });
              }}
            >
              <button
                type="button"
                data-slot="floating-composer-target"
                aria-expanded={targetsOpen}
                aria-haspopup="listbox"
                aria-label={gt("Switch conversation")}
                onClick={() => setTargetsOpen((open) => !open)}
              >
                <TargetGlyph target={current} />
                <span>
                  {current?.label ?? binding?.targetLabel ?? gt("No conversation selected")}
                </span>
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
                          target.conversationId === activeTarget?.conversationId
                            ? "true"
                            : undefined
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
            </header>
            <ConnectedExodusComposer
              placement="float"
              environmentId={environmentId}
              showTargetStrip={false}
            />
          </section>
        </div>
      ) : null}
    </>
  );
}
