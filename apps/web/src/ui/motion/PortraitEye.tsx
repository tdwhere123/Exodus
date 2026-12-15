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
  imageRef,
  blink,
  playOnArrival,
}: {
  readonly imageRef: RefObject<HTMLImageElement | null>;
  readonly blink: boolean;
  readonly playOnArrival: boolean;
  readonly profile: PortraitDirection;
  readonly inkRef: RefObject<SVGGElement | null>;
  readonly patchRef: RefObject<SVGGElement | null>;
  readonly inkLid: boolean;
}) {
  const reducedMotion = useExodusReducedMotion();
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- viewport and tab visibility own this one-shot WAAPI animation; no provider/status/timer subscription
  useEffect(() => {
    const image = imageRef.current;
    const ink = inkRef.current;
    const patch = patchRef.current;
    if (
      reducedMotion ||
      !image ||
      typeof IntersectionObserver !== "function" ||
      typeof image.animate !== "function"
    )
      return;

    let playing: readonly Animation[] = [];
    let visible = !playOnArrival;
    let played = false;
    const cancel = () => {
      playing.forEach((animation) => animation.cancel());
      playing = [];
    };

    const play = (arrival: boolean) => {
      if (!visible || document.hidden || playing.some((a) => a.playState === "running")) return;
      if (blink) {
        // One local, lossless sprite: no network or rerender between eyelid positions.
        playing = [
          image.animate(
            [0, 50, 100, 50, 0].map((y, i) => ({
              objectPosition: `50% ${y}%`,
              offset: [0, 31 / 202, 76 / 202, 128 / 202, 1][i]!,
              easing: "steps(1, end)",
            })),
            { duration: 202, delay: arrival ? profile.delay : 0 },
          ),
        ];
        return;
      }
      if (!ink || !patch) return;
      const timing = {
        duration: profile.duration,
        delay: arrival ? profile.delay : 0,
        easing: "cubic-bezier(.45,0,.55,1)",
        fill: "none" as const,
      };
      const painting = image.parentElement;
      playing = [
        // Move the pigment and eyes as one; the hit target and layout remain still.
        ...(painting
          ? [
              painting.animate(
                profile.beats.map(([offset, aperture, x = 0, y = 0]) => ({
                  offset,
                  transform: `rotate(${(1 - aperture) * 2.8 + x * 0.85}deg) translateY(${y * 0.48}%)`,
                })),
                timing,
              ),
            ]
          : []),
        ink.animate(
          profile.beats.map(([offset, aperture, x = 0, y = 0]) => ({
            offset,
            // Move the eyelid relative to the painted face.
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
    const handleVisibility = () => {
      if (!visible || document.hidden) cancel();
      else if (playOnArrival && !played) {
        played = true;
        play(true);
      }
    };
    const host: HTMLElement | null = image.closest("button") ?? image.parentElement;
    const enter = (event: PointerEvent) => {
      if (event.pointerType === "mouse") play(false);
    };
    const focus = () => {
      if (host?.matches(":focus-visible")) play(false);
    };
    host?.addEventListener("pointerenter", enter);
    host?.addEventListener("focus", focus);
    const observer = playOnArrival
      ? new IntersectionObserver(
          ([entry]) => {
            visible = (entry?.intersectionRatio ?? 0) >= GESTURE_VISIBLE_FRACTION;
            handleVisibility();
          },
          { threshold: GESTURE_VISIBLE_FRACTION },
        )
      : null;
    observer?.observe(image);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancel();
      observer?.disconnect();
      host?.removeEventListener("pointerenter", enter);
      host?.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [blink, imageRef, inkLid, inkRef, patchRef, playOnArrival, profile, reducedMotion]);

  return null;
}

export function PortraitEye({
  profile,
  animated,
  blink,
  imageRef,
  playOnArrival,
}: {
  readonly imageRef: RefObject<HTMLImageElement | null>;
  readonly blink: boolean;
  readonly playOnArrival: boolean;
  readonly profile: PortraitDirection;
  readonly animated: boolean;
}) {
  const [x, y, angle, skin, closed] = profile.eye;
  const blend = useId();
  const ink = useRef<SVGGElement>(null);
  const patch = useRef<SVGGElement>(null);
  const inkLid = closed === true;
  const gesture = animated ? (
    <PortraitEyeGesture
      profile={profile}
      inkRef={ink}
      patchRef={patch}
      inkLid={inkLid}
      imageRef={imageRef}
      blink={blink}
      playOnArrival={playOnArrival}
    />
  ) : null;
  if (blink) return gesture;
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
      {gesture}
    </svg>
  );
}
