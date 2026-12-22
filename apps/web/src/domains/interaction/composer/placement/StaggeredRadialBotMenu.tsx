import { AnimatePresence, motion } from "motion/react";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { GitFork, Plus, UsersThree } from "~/ui/icons";
import { INSTANT_TRANSITION, useExodusReducedMotion } from "~/ui/motion/motionTokens";
import type { ComposerSwitchTarget } from "../composerProjection";

const MAX_RADIAL_SLOTS = 6;

interface RadialNodePosition {
  readonly tx: number;
  readonly ty: number;
  readonly ox: number;
  readonly oy: number;
}

export function computeRadialSector(
  anchorX: number,
  anchorY: number,
  viewportWidth: number,
  viewportHeight: number,
): { readonly startDeg: number; readonly endDeg: number } {
  const nearRight = anchorX > viewportWidth * 0.62;
  const nearLeft = anchorX < viewportWidth * 0.38;
  const nearTop = anchorY < viewportHeight * 0.34;
  const nearBottom = anchorY > viewportHeight * 0.52;

  if (nearRight && nearBottom) return { startDeg: 185, endDeg: 280 };
  if (nearLeft && nearBottom) return { startDeg: 260, endDeg: 355 };
  if (nearRight && nearTop) return { startDeg: 100, endDeg: 195 };
  if (nearLeft && nearTop) return { startDeg: 5, endDeg: 100 };
  if (nearTop) return { startDeg: 20, endDeg: 160 };
  return { startDeg: 200, endDeg: 340 };
}

export function computeRadialPositions(
  count: number,
  startDeg: number,
  endDeg: number,
): readonly RadialNodePosition[] {
  if (count <= 0) return [];
  const radius = count >= 5 ? 76 : 66;
  const outerRadius = radius * 1.42;
  const step = count === 1 ? 0 : (endDeg - startDeg) / (count - 1);
  return Array.from({ length: count }, (_, index) => {
    const deg = count === 1 ? (startDeg + endDeg) / 2 : startDeg + step * index;
    const rad = (deg * Math.PI) / 180;
    return {
      tx: Math.round(Math.cos(rad) * radius),
      ty: Math.round(Math.sin(rad) * radius),
      ox: Math.round(Math.cos(rad) * outerRadius),
      oy: Math.round(Math.sin(rad) * outerRadius),
    };
  });
}

function RadialTargetGlyph({ target }: { readonly target: ComposerSwitchTarget }) {
  if (target.kind === "room") return <UsersThree size={18} weight="duotone" aria-hidden="true" />;
  if (target.kind === "fork" && !target.avatar) {
    return <GitFork size={18} aria-hidden="true" />;
  }
  return <NeighborAvatar name={target.label} avatar={target.avatar} size={36} decorative />;
}

function RadialBotNodeButton({
  target,
  position,
  index,
  slotCount,
  selected,
  isHovered,
  reducedMotion,
  onHoverChange,
  onSelect,
}: {
  readonly target: ComposerSwitchTarget;
  readonly position: RadialNodePosition;
  readonly index: number;
  readonly slotCount: number;
  readonly selected: boolean;
  readonly isHovered: boolean;
  readonly reducedMotion: boolean;
  readonly onHoverChange: (hovered: boolean) => void;
  readonly onSelect: () => void;
}) {
  return (
    <motion.button
      type="button"
      role="option"
      aria-selected={selected}
      aria-current={selected ? "true" : undefined}
      aria-label={target.label}
      data-slot="radial-bot-node"
      data-selected={selected ? "true" : undefined}
      initial={
        reducedMotion
          ? { x: position.tx, y: position.ty, opacity: 0 }
          : { x: position.ox, y: position.oy, scale: 0.56, opacity: 0, filter: "blur(6px)" }
      }
      animate={
        reducedMotion
          ? { x: position.tx, y: position.ty, opacity: 1 }
          : {
              x: position.tx,
              y: position.ty,
              scale: isHovered ? 1.15 : 1,
              opacity: 1,
              filter: "blur(0px)",
            }
      }
      exit={
        reducedMotion
          ? { x: position.tx, y: position.ty, opacity: 0 }
          : {
              x: Math.round(position.ox * 0.94),
              y: Math.round(position.oy * 0.94),
              scale: 0.62,
              opacity: 0,
              filter: "blur(6px)",
              transition: {
                duration: 0.18,
                ease: [0.32, 0, 0.67, 0],
                delay: (slotCount - 1 - index) * 0.022,
              },
            }
      }
      transition={
        reducedMotion
          ? INSTANT_TRANSITION
          : {
              type: "spring",
              stiffness: 360,
              damping: 24,
              mass: 0.72,
              delay: isHovered ? 0 : index * 0.032,
            }
      }
      onPointerEnter={() => onHoverChange(true)}
      onPointerLeave={() => onHoverChange(false)}
      onFocus={() => onHoverChange(true)}
      onBlur={() => onHoverChange(false)}
      onClick={onSelect}
    >
      <span data-slot="radial-bot-avatar">
        <RadialTargetGlyph target={target} />
      </span>
      {isHovered ? (
        <span data-slot="radial-bot-caption" aria-hidden="true">
          {target.label}
        </span>
      ) : null}
    </motion.button>
  );
}

export interface StaggeredRadialBotMenuProps {
  readonly open: boolean;
  readonly anchorEl: HTMLElement | null;
  readonly targets: readonly ComposerSwitchTarget[];
  readonly activeConversationId: string | null | undefined;
  readonly onSelect: (target: ComposerSwitchTarget) => void;
  readonly onClose: () => void;
}

export function StaggeredRadialBotMenu({
  open,
  anchorEl,
  targets,
  activeConversationId,
  onSelect,
  onClose,
}: StaggeredRadialBotMenuProps) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion() === true;
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const ringRef = useRef<HTMLDivElement | null>(null);

  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) {
      if (hoveredKey !== null) setHoveredKey(null);
      if (overflowOpen) setOverflowOpen(false);
    }
  }

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- dismisses radial ring on outside click or Escape
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (ringRef.current?.contains(target) || anchorEl?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchorEl, onClose, open]);

  const hasOverflow = targets.length > MAX_RADIAL_SLOTS;
  const radialTargets = hasOverflow ? targets.slice(0, MAX_RADIAL_SLOTS - 1) : targets;
  const slotCount = radialTargets.length + (hasOverflow ? 1 : 0);

  const rect = open ? anchorEl?.getBoundingClientRect() : null;
  const sector =
    rect && typeof window !== "undefined"
      ? computeRadialSector(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
          window.innerWidth,
          window.innerHeight,
        )
      : { startDeg: 185, endDeg: 280 };
  const positions = computeRadialPositions(slotCount, sector.startDeg, sector.endDeg);
  const overflowPosition = hasOverflow ? positions[radialTargets.length] : undefined;

  return (
    <div ref={ringRef} data-slot="radial-bot-ring-anchor">
      <AnimatePresence>
        {open && !overflowOpen ? (
          <div role="listbox" data-slot="radial-bot-ring" aria-label={gt("Switch conversation")}>
            {radialTargets.map((target, index) => (
              <RadialBotNodeButton
                key={target.conversationId}
                target={target}
                position={positions[index] ?? { tx: 0, ty: -64, ox: 0, oy: -90 }}
                index={index}
                slotCount={slotCount}
                selected={target.conversationId === activeConversationId}
                isHovered={hoveredKey === target.conversationId}
                reducedMotion={reducedMotion}
                onHoverChange={(hovered) => setHoveredKey(hovered ? target.conversationId : null)}
                onSelect={() => {
                  onSelect(target);
                  onClose();
                }}
              />
            ))}
            {hasOverflow && overflowPosition ? (
              <motion.button
                key="__overflow"
                type="button"
                data-slot="radial-bot-node"
                data-overflow="true"
                aria-label={gt("Show all {count} conversations", { count: targets.length })}
                initial={
                  reducedMotion
                    ? { x: overflowPosition.tx, y: overflowPosition.ty, opacity: 0 }
                    : {
                        x: overflowPosition.ox,
                        y: overflowPosition.oy,
                        scale: 0.56,
                        opacity: 0,
                        filter: "blur(6px)",
                      }
                }
                animate={
                  reducedMotion
                    ? { x: overflowPosition.tx, y: overflowPosition.ty, opacity: 1 }
                    : {
                        x: overflowPosition.tx,
                        y: overflowPosition.ty,
                        scale: 1,
                        opacity: 1,
                        filter: "blur(0px)",
                      }
                }
                exit={
                  reducedMotion
                    ? { x: overflowPosition.tx, y: overflowPosition.ty, opacity: 0 }
                    : {
                        x: Math.round(overflowPosition.ox * 0.94),
                        y: Math.round(overflowPosition.oy * 0.94),
                        scale: 0.62,
                        opacity: 0,
                        filter: "blur(6px)",
                      }
                }
                transition={
                  reducedMotion
                    ? INSTANT_TRANSITION
                    : {
                        type: "spring",
                        stiffness: 360,
                        damping: 24,
                        mass: 0.72,
                        delay: radialTargets.length * 0.032,
                      }
                }
                onClick={() => setOverflowOpen(true)}
              >
                <Plus size={16} weight="bold" aria-hidden="true" />
              </motion.button>
            ) : null}
          </div>
        ) : null}
      </AnimatePresence>

      {open && overflowOpen ? (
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
                aria-selected={target.conversationId === activeConversationId}
                aria-current={target.conversationId === activeConversationId ? "true" : undefined}
                onClick={() => {
                  onSelect(target);
                  onClose();
                }}
              >
                <RadialTargetGlyph target={target} />
                <span>{target.label}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
