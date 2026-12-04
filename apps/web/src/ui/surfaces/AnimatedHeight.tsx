import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "../cn";
import { observeResize } from "../dom/observeResize";
import { useExodusReducedMotion } from "../motion/motionTokens";

const HEIGHT_TRANSITION_FALLBACK_MS = 260;

/**
 * Ensures only the outermost `AnimatedHeight` transitions container height so nested instances
 * (e.g. `InboxCard` mounted inside `FloatingDetailsCard`) never fight with stacked ResizeObserver
 * loops and double-delayed height transitions.
 */
const AnimatedHeightParentContext = createContext(false);

export function AnimatedHeight({
  children,
  holdHeight = false,
}: {
  readonly children: ReactNode;
  readonly holdHeight?: boolean;
}) {
  const hasAnimatedAncestor = use(AnimatedHeightParentContext);
  if (hasAnimatedAncestor) {
    return <div data-slot="animated-height">{children}</div>;
  }
  return <AnimatedHeightBoundary holdHeight={holdHeight}>{children}</AnimatedHeightBoundary>;
}

function AnimatedHeightBoundary({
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
    let frameId: number | null = null;

    const updateHeight = () => {
      const nextHeight = Math.ceil(element.scrollHeight || element.getBoundingClientRect().height);
      if (nextHeight <= 0) return;
      setHeightState((currentState) => {
        if (currentState.height === nextHeight) return currentState;
        return {
          height: nextHeight,
          isClipping: !reducedMotion && currentState.height !== null,
        };
      });
    };
    const cancelPendingFrame = () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
        frameId = null;
      }
    };
    const scheduleUpdateHeight = () => {
      cancelPendingFrame();
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        updateHeight();
      });
    };

    updateHeight();
    const stopObserving = observeResize(element, scheduleUpdateHeight);
    return () => {
      stopObserving();
      cancelPendingFrame();
    };
  }, [holdHeight, reducedMotion]);

  return (
    <AnimatedHeightParentContext value={true}>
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
    </AnimatedHeightParentContext>
  );
}
