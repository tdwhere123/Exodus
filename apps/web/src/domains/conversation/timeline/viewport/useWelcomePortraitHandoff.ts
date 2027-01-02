import { useLayoutEffect, useRef, type RefObject } from "react";
import { observeResize } from "~/ui/dom/observeResize";
import { EXODUS_EASE_SPATIAL, PANEL_TRANSITION } from "~/ui/motion/motionTokens";
import type { TimelineSourceStatus } from "./TimelineViewport";

interface WelcomePortrait {
  readonly rect: DOMRect;
  readonly identity: string;
  readonly scope: string | null;
}

const avatarSelector = '[data-slot="neighbor-avatar"][data-catalog-id]';
const stageSelector = '[data-slot="neighbor-avatar-stage"]';

/** The mounted, conversation-keyed timeline owns both ends of the first-send motion.
 * Only a real accepted Main receipt can consume a previously visible welcome. */
export function useWelcomePortraitHandoff(
  stageRef: RefObject<HTMLElement | null>,
  status: TimelineSourceStatus,
  acceptedMessageId: string | null,
  visible: boolean,
  reducedMotion: boolean,
  scope: string | null = null,
) {
  const welcome = useRef<WelcomePortrait | null>(null);
  const animation = useRef<Animation | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- owns a visual resource, not conversational state
  useLayoutEffect(() => {
    if (!visible || reducedMotion) welcome.current = null;
    return () => {
      if (welcome.current?.scope === scope) welcome.current = null;
      animation.current?.cancel();
      animation.current = null;
    };
  }, [scope, visible, reducedMotion]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- capture actual layout and animate the existing destination only
  useLayoutEffect(() => {
    if (!visible || reducedMotion) return;
    const stage = stageRef.current;
    const timeline = stage?.parentElement;
    if (!stage || !timeline) return;
    if (status === "valid-empty" || status === "unbound") {
      const avatar = stage.querySelector<HTMLElement>(`[data-empty-kind="main"] ${avatarSelector}`);
      const portrait = avatar?.querySelector<HTMLElement>(stageSelector);
      const identity = avatar?.dataset.catalogId;
      if (!portrait || !identity) {
        welcome.current = null;
        return;
      }
      const capture = () => {
        const rect = portrait.getBoundingClientRect();
        if (rect.width && rect.height) welcome.current = { rect, identity, scope };
      };
      capture();
      return observeResize([stage, portrait], capture);
    }
    if (status === "error") welcome.current = null;
    if (status !== "ready") return;
    const origin = welcome.current;
    welcome.current = null;
    if (!acceptedMessageId || !origin || origin.scope !== scope) return;
    const avatar = timeline.querySelector<HTMLElement>(
      `:scope > :is([data-companion-island], [data-welcome-portrait-target]) ${avatarSelector}`,
    );
    const destination = avatar?.querySelector<HTMLElement>(stageSelector);
    if (!destination || avatar?.dataset.catalogId !== origin.identity) return;
    const rect = destination.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = origin.rect.left + origin.rect.width / 2 - rect.left - rect.width / 2;
    const dy = origin.rect.top + origin.rect.height / 2 - rect.top - rect.height / 2;
    animation.current?.cancel();
    // Transform only the decorative portrait. The header controls, text layout,
    // composer focus, and virtual scroll position never move with it.
    animation.current = destination.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${origin.rect.width / rect.width})` },
        { transform: "none" },
      ],
      {
        duration: PANEL_TRANSITION.duration * 1000,
        easing: `cubic-bezier(${EXODUS_EASE_SPATIAL.join(",")})`,
      },
    );
  }, [stageRef, status, acceptedMessageId, visible, reducedMotion, scope]);
}
