import { useRef, useState, useSyncExternalStore } from "react";
import type { SpaceStore } from "~/space/spaceStore";
import { DotsSixVertical, SidebarSimple } from "~/ui/icons";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import { pick, type SpecimenLocale } from "../../specimen/i18n/localizedCopy";
import "./deskNavigation.css";

type Side = "left" | "right";
interface Position {
  side: Side;
  hidden: boolean;
}

// Only preview preferences live here. The space layout owns list vs rail.
export function useDeskNavigation() {
  const [positions, setPositions] = useState<Record<string, Position>>({});
  const [inboxOpen, setInboxOpen] = useState(false);
  return {
    inboxOpen,
    setInboxOpen,
    get: (space: string): Position => positions[space] ?? { side: "left", hidden: false },
    set: (space: string, value: Position) =>
      setPositions((current) => ({ ...current, [space]: value })),
  };
}

interface Props {
  store: SpaceStore;
  navigation: ReturnType<typeof useDeskNavigation>;
  locale: SpecimenLocale;
}

export function DeskNavigationToggle({ store, navigation, locale }: Props) {
  const { activeSpaceId } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const position = navigation.get(activeSpaceId);
  const label = position.hidden
    ? pick({ zh: "显示邻伴栏", en: "Show neighbors" }, locale)
    : pick({ zh: "隐藏邻伴栏", en: "Hide neighbors" }, locale);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-ex-icon-btn=""
            data-ex-navigation-toggle=""
            aria-expanded={!position.hidden}
            aria-label={label}
            onClick={() => navigation.set(activeSpaceId, { ...position, hidden: !position.hidden })}
          >
            <SidebarSimple size={16} mirrored={position.side === "right"} />
          </button>
        }
      />
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function NavigationGrip({ store, navigation, locale }: Props) {
  const { activeSpaceId, effectiveLayout } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
  );
  const position = navigation.get(activeSpaceId);
  const gesture = useRef<{ id: number; x: number; mid: number; side?: Side }>(null);
  const [preview, setPreview] = useState<Side>();
  const label = effectiveLayout.navigation.expanded
    ? pick({ zh: "收为头像轨道", en: "Collapse to portraits" }, locale)
    : pick({ zh: "展开邻伴列表", en: "Expand neighbors" }, locale);
  function dock(side: Side) {
    navigation.set(activeSpaceId, { ...position, side });
  }
  function cancel() {
    gesture.current = null;
    setPreview(undefined);
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-desk-grip={position.side}
            data-hidden={position.hidden || undefined}
            data-preview={preview}
            aria-label={label}
            aria-keyshortcuts="ArrowLeft ArrowRight"
            onKeyDown={(event) => {
              if (event.key === "Escape") cancel();
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                dock(event.key === "ArrowLeft" ? "left" : "right");
              }
            }}
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              const rect = event.currentTarget
                .closest("[data-ex-space-workspace]")!
                .getBoundingClientRect();
              gesture.current = {
                id: event.pointerId,
                x: event.clientX,
                mid: rect.left + rect.width / 2,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const drag = gesture.current;
              if (
                !drag ||
                drag.id !== event.pointerId ||
                (!drag.side && Math.abs(event.clientX - drag.x) < 6)
              )
                return;
              drag.side = event.clientX < drag.mid ? "left" : "right";
              setPreview(drag.side);
            }}
            onPointerUp={(event) => {
              const drag = gesture.current;
              if (!drag || drag.id !== event.pointerId) return;
              if (drag.side) dock(drag.side);
              else store.toggleNavigationExpanded();
              cancel();
            }}
            onLostPointerCapture={cancel}
            onClick={(event) => {
              if (!event.detail) store.toggleNavigationExpanded();
            }}
          >
            <DotsSixVertical size={16} aria-hidden="true" />
          </button>
        }
      />
      <TooltipPopup>
        {label}
        {pick(
          { zh: " · 拖动或按左右键换边", en: " · Drag or use the arrow keys to switch sides" },
          locale,
        )}
      </TooltipPopup>
    </Tooltip>
  );
}
