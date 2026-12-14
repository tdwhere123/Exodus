import { useEffect, useId, useRef, type RefObject } from "react";

import type { describePortraitDirection } from "~/assets/avatars/portraitDirection";

import { useExodusReducedMotion } from "./motionTokens";

type PortraitDirection = NonNullable<ReturnType<typeof describePortraitDirection>>;
const GESTURE_VISIBLE_FRACTION = 0.45;

function PortraitEyeGesture({
  profile,
  inkRef,
  patchRef,
  inkLid,
}: {
  readonly profile: PortraitDirection;
  readonly inkRef: RefObject<SVGGElement | null>;
  readonly patchRef: RefObject<SVGGElement | null>;
  readonly inkLid: boolean;
}) {
  const reducedMotion = useExodusReducedMotion();
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- viewport and tab visibility own this one-shot WAAPI animation; no provider/status/timer subscription
  useEffect(() => {
    const ink = inkRef.current;
    const patch = patchRef.current;
    if (
      reducedMotion ||
      !ink ||
      !patch ||
      typeof IntersectionObserver !== "function" ||
      typeof ink.animate !== "function"
    )
      return;

    let playing: readonly Animation[] = [];
    let visible = false;
    let played = false;
    const cancel = () => {
      playing.forEach((animation) => animation.cancel());
      playing = [];
    };

    const handleVisibility = () => {
      if (!visible || document.hidden) {
        cancel();
        return;
      }
      if (played) return;
      played = true;
      const timing = {
        duration: profile.duration,
        delay: profile.delay,
        easing: "cubic-bezier(.45,0,.55,1)",
        fill: "none" as const,
      };
      playing = [
        ink.animate(
          profile.beats.map(([offset, aperture, x = 0, y = 0]) => ({
            offset,
            // A real eyelid has an aperture; the painting and its frame never move.
            transform: `translate(${x}px, ${y}px) scaleY(${aperture})`,
          })),
          timing,
        ),
        ...(inkLid
          ? []
          : [
              patch.animate(
                [
                  { opacity: 0, offset: 0 },
                  { opacity: 1, offset: 0.13 },
                  { opacity: 1, offset: 0.87 },
                  { opacity: 0, offset: 1 },
                ],
                timing,
              ),
            ]),
      ];
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = (entry?.intersectionRatio ?? 0) >= GESTURE_VISIBLE_FRACTION;
        handleVisibility();
      },
      { threshold: GESTURE_VISIBLE_FRACTION },
    );
    observer.observe(patch.ownerSVGElement ?? patch);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancel();
      observer.disconnect();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [inkLid, inkRef, patchRef, profile, reducedMotion]);

  return null;
}

export function PortraitEye({
  profile,
  animated,
}: {
  readonly profile: PortraitDirection;
  readonly animated: boolean;
}) {
  const [x, y, angle, skin, closed] = profile.eye;
  const blend = useId();
  const ink = useRef<SVGGElement>(null);
  const patch = useRef<SVGGElement>(null);
  const inkLid = closed === true;
  return (
    <svg
      data-slot="portrait-eye-art"
      data-person={profile.id}
      data-ink-lid={inkLid || undefined}
      viewBox={`0 0 ${profile.width} ${profile.height}`}
      aria-hidden="true"
      focusable="false"
    >
      {!inkLid && (
        <defs>
          <radialGradient id={blend}>
            <stop offset=".68" stopColor={skin} />
            <stop offset="1" stopColor={skin} stopOpacity="0" />
          </radialGradient>
        </defs>
      )}
      <g transform={`translate(${x} ${y})`}>
        <g ref={patch} opacity={inkLid ? 1 : 0}>
          {!inkLid && <ellipse rx="14" ry="13" fill={`url(#${blend})`} />}
          <g ref={ink} data-slot="portrait-eye-ink">
            <ellipse
              cx={inkLid ? 1.2 : 0}
              cy={inkLid ? 3.7 : 0}
              rx={inkLid ? 3.0 : 2.8}
              ry={inkLid ? 4.5 : 5.9}
              fill={profile.ink}
              transform={`rotate(${angle})`}
            />
          </g>
        </g>
      </g>
      {animated ? (
        <PortraitEyeGesture profile={profile} inkRef={ink} patchRef={patch} inkLid={inkLid} />
      ) : null}
    </svg>
  );
}
