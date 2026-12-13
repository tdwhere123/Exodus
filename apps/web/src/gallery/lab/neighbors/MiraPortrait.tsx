import { useId } from "react";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";

// The eye positions and the adjacent brushwork used for the lids belong to this illustration.
const { width, height, src } = getNeighborAvatarById("mira")!.headshot;

export function MiraPortrait({ pose }: { pose: "think" | "read" | "wait" | undefined }) {
  const id = useId();
  return (
    <svg
      data-island-portrait=""
      data-pose={pose}
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
    >
      <image id={id} href={src} width={width} height={height} />
      <clipPath id={`${id}-lids`}>
        <ellipse cx="137.5" cy="73" rx="5.5" ry="10" transform="rotate(-29 137.5 73)" />
        <ellipse cx="166" cy="63" rx="5" ry="8.4" transform="rotate(-29 166 63)" />
      </clipPath>
      <g clipPath={`url(#${id}-lids)`}>
        <use href={`#${id}`} x="15" />
      </g>
      <g data-island-gaze="">
        <use clipPath={`url(#${id}-lids)`} href={`#${id}`} />
        <g data-island-blink="">
          <g clipPath={`url(#${id}-lids)`}>
            <use href={`#${id}`} x="15" />
          </g>
          <path
            d="M131 75q7 4 13-4m16-5q6 2 11-4"
            stroke="var(--ex-shadow-ink)"
            strokeWidth="3.8"
            strokeLinecap="round"
            fill="none"
          />
        </g>
      </g>
    </svg>
  );
}
