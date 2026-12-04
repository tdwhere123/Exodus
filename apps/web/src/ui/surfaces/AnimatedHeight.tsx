import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../cn";
import { observeResize } from "../dom/observeResize";
import { useExodusReducedMotion } from "../motion/motionTokens";

const HEIGHT_TRANSITION_FALLBACK_MS = 260;

export function AnimatedHeight({
  children,
  holdHeight = false,
}: {
  readonly children: ReactNode;
  readonly holdHeight?: boolean;
}) {
  const reducedMotion = useExodusReducedMotion();
  const contentRef = useRef<HTMLDivElement>(null);
  const [heightState, setHeightState] = useState<{
    readonly height: number | null;
    readonly isClipping: boolean;
  }>({ height: null, isClipping: false });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- fallback timer ending overflow clip when transitionend is skipped
  useEffect(() => {
    if (!heightState.isClipping) return;
    const timeoutId = window.setTimeout(() => {
      setHeightState((currentState) =>
        currentState.isClipping ? { ...currentState, isClipping: false } : currentState,
      );
    }, HEIGHT_TRANSITION_FALLBACK_MS);
    return () => window.clearTimeout(timeoutId);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- height change starts a new transition cycle
    heightState.height,
    heightState.isClipping,
  ]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- measures content DOM height before paint and observes resize changes
  useLayoutEffect(() => {
    if (holdHeight) return;
    const element = contentRef.current;
    if (!element) return;
    let firstFrameId: number | null = null;
    let secondFrameId: number | null = null;

    const updateHeight = () => {
      const nextHeight = Math.ceil(element.scrollHeight || element.getBoundingClientRect().height);
      setHeightState((currentState) => {
        if (currentState.height === nextHeight) return currentState;
        return {
          height: nextHeight,
          isClipping: !reducedMotion && currentState.height !== null,
        };
      });
    };
    const cancelPendingFrames = () => {
      if (firstFrameId !== null) {
        window.cancelAnimationFrame(firstFrameId);
        firstFrameId = null;
      }
      if (secondFrameId !== null) {
        window.cancelAnimationFrame(secondFrameId);
        secondFrameId = null;
      }
    };
    const scheduleUpdateHeight = () => {
      cancelPendingFrames();
      firstFrameId = window.requestAnimationFrame(() => {
        firstFrameId = null;
        updateHeight();
        secondFrameId = window.requestAnimationFrame(() => {
          secondFrameId = null;
          updateHeight();
        });
      });
    };

    updateHeight();
    scheduleUpdateHeight();
    const stopObserving = observeResize(element, scheduleUpdateHeight);
    return () => {
      stopObserving();
      cancelPendingFrames();
    };
  }, [holdHeight, reducedMotion]);

  return (
    <div
      data-slot="animated-height"
      className={cn(
        "transition-[height] duration-(--ex-duration-card) ease-(--ex-ease-smooth) motion-reduce:transition-none",
        reducedMotion && "transition-none",
      )}
      style={
        heightState.height === null
          ? undefined
          : {
              height: heightState.height,
              overflow: holdHeight || heightState.isClipping ? "clip" : "visible",
              overflowClipMargin: "2px",
            }
      }
      onTransitionEnd={(event) => {
        if (event.target !== event.currentTarget || event.propertyName !== "height") return;
        setHeightState((currentState) =>
          currentState.isClipping ? { ...currentState, isClipping: false } : currentState,
        );
      }}
    >
      <div ref={contentRef} style={holdHeight ? { height: "100%" } : undefined}>
        {children}
      </div>
    </div>
  );
}
