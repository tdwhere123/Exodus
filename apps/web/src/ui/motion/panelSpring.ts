import { calcGeneratorDuration, spring } from "motion/react";

import { SPRING_SNAP } from "./motionTokens";

// Generate once per intent. Native playback lets Base UI observe exit completion
// and lets layout panels reverse without measuring geometry on every frame.
export function animatePanelSpring(
  element: HTMLElement,
  from: number,
  to: number,
  velocity: number,
  keyframe: (position: number) => Keyframe,
) {
  const trajectory = spring({ ...SPRING_SNAP, keyframes: [from, to], velocity });
  const samples: number[] = [];
  const duration = calcGeneratorDuration(trajectory, 8, undefined, samples);
  const animation = element.animate(samples.map(keyframe), { duration, fill: "both" });
  return {
    animation,
    interrupt() {
      const time = Number(animation.currentTime);
      animation.cancel();
      return {
        position: trajectory.next(time).value,
        velocity: time >= duration ? 0 : (trajectory.velocity?.(time) ?? 0),
      };
    },
  };
}
