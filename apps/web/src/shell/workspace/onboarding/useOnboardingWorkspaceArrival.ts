import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { ONBOARDING_PORTRAIT_DURATION_MS } from "~/ui/motion/motionTokens";
import { animatePortraitFromRect } from "~/ui/motion/portraitHandoff";

/** Visual owner of the first creation handoff. The domain receipt is handled separately. */
export function useOnboardingWorkspaceArrival({
  shellRef,
  preparing,
  preparingConversationId,
  activeConversationId,
  reducedMotion,
  onConversationPrepared,
}: {
  readonly shellRef: RefObject<HTMLDivElement | null>;
  readonly preparing: boolean;
  readonly preparingConversationId?: ConversationId | null | undefined;
  readonly activeConversationId?: ConversationId | null | undefined;
  readonly reducedMotion: boolean;
  readonly onConversationPrepared?: ((conversationId: ConversationId) => void) | undefined;
}) {
  const arrival = useRef<{
    destination: HTMLElement;
    origin: DOMRect;
    conversationId: ConversationId;
  } | null>(null);
  const arrivalAnimation = useRef<Animation | null>(null);
  const publishPrepared = useEffectEvent((conversationId: ConversationId) => {
    onConversationPrepared?.(conversationId);
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- visual readiness comes from the mounted, exact conversation timeline, not a timer or a synthetic entity
  useLayoutEffect(() => {
    if (!preparing || preparingConversationId == null) return;
    const body = shellRef.current?.querySelector("[data-ex-shell-body]");
    if (!body) return;
    let settled = false;
    const inspect = () => {
      const timeline = body.querySelector(
        `[data-ex-space-workspace] [data-slot="conversation-timeline"][data-timeline-conversation-id="${CSS.escape(preparingConversationId)}"]`,
      );
      const status = timeline?.getAttribute("data-timeline-source-status");
      if (settled || !status || status === "loading") return;
      settled = true;
      observer.disconnect();
      if (!reducedMotion) {
        const from = body.querySelector<HTMLElement>(
          '[data-slot="onboarding-flow"] :is([data-slot="look-preview"], [data-slot="onboarding-stage"]) [data-slot="neighbor-avatar"][data-variant="half-body"][data-neighbor-look]',
        );
        const to = timeline?.querySelector<HTMLElement>(
          '[data-empty-kind="main"] [data-slot="neighbor-avatar"][data-neighbor-look]',
        );
        const origin = from
          ?.querySelector<HTMLElement>('[data-slot="neighbor-avatar-stage"]')
          ?.getBoundingClientRect();
        const destination = to?.querySelector<HTMLElement>('[data-slot="neighbor-avatar-stage"]');
        if (
          from?.dataset.neighborLook &&
          from.dataset.neighborLook === to?.dataset.neighborLook &&
          destination &&
          origin &&
          origin.width &&
          origin.height &&
          origin.bottom > 0 &&
          origin.top < window.innerHeight &&
          origin.right > 0 &&
          origin.left < window.innerWidth
        ) {
          arrival.current = { destination, origin, conversationId: preparingConversationId };
        }
      }
      publishPrepared(preparingConversationId);
    };
    const observer = new MutationObserver(inspect);
    observer.observe(body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-timeline-source-status", "data-timeline-conversation-id"],
    });
    inspect();
    return () => observer.disconnect();
  }, [preparing, preparingConversationId, reducedMotion, shellRef]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- transform the already mounted exact welcome portrait as the onboarding sheet leaves
  useLayoutEffect(() => {
    if (preparing) return;
    const pending = arrival.current;
    arrival.current = null;
    if (
      !pending ||
      reducedMotion ||
      !pending.destination.isConnected ||
      pending.conversationId !== activeConversationId
    )
      return;
    arrivalAnimation.current?.cancel();
    const animation = animatePortraitFromRect(
      pending.destination,
      pending.origin,
      ONBOARDING_PORTRAIT_DURATION_MS,
    );
    if (animation) animation.id = "exodus-onboarding-portrait-handoff";
    arrivalAnimation.current = animation;
    return () => {
      animation?.cancel();
      if (arrivalAnimation.current === animation) arrivalAnimation.current = null;
    };
  }, [preparing, activeConversationId, reducedMotion]);
}
