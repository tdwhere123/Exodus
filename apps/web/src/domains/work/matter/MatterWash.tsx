import { useId } from "react";

// Stable pigments and wet edges for the same paper in a thread and in the dock.
export function MatterWash({ id }: { id: string }) {
  const uid = useId();
  let seed = 0;
  for (const letter of id) seed = (Math.imul(seed, 31) + letter.charCodeAt(0)) >>> 0;
  const pigments = ["teal", "violet", "blue", "ochre", "rose", "moss"];
  const shift = (seed % 43) - 21;
  return (
    <svg
      aria-hidden="true"
      data-slot="matter-wash"
      data-pigment={pigments[seed % pigments.length]}
      viewBox="0 0 480 165"
      preserveAspectRatio="none"
    >
      <defs>
        <radialGradient id={uid + "-light"}>
          <stop stopColor="var(--ex-matter-sun)" />
          <stop offset=".85" stopColor="var(--ex-matter-sun)" stopOpacity=".37" />
          <stop offset="1" stopColor="var(--ex-matter-sun)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={uid + "-bleed"}>
          <stop stopColor="currentColor" />
          <stop offset=".66" stopColor="currentColor" stopOpacity=".61" />
          <stop offset=".89" stopColor="currentColor" stopOpacity=".34" />
          <stop offset=".94" stopColor="currentColor" stopOpacity=".4" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
        <filter
          id={uid + "-water"}
          x="-15%"
          y="-40%"
          width="130%"
          height="180%"
          colorInterpolationFilters="sRGB"
        >
          <feTurbulence baseFrequency=".016 .024" numOctaves="4" seed={seed % 137} result="flow" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="flow"
            scale="64"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
      <g filter={`url(#${uid}-water)`} fill={`url(#${uid}-bleed)`}>
        <ellipse
          fill={`url(#${uid}-light)`}
          cx={265 + shift}
          cy="55"
          rx="147"
          ry="64"
          transform="rotate(-17 265 55)"
          opacity=".48"
        />
        <ellipse cx="378" cy={94 - shift} rx="179" ry="68" opacity=".55" />
        <ellipse cx="453" cy="133" rx="161" ry="73" transform="rotate(-22 453 133)" opacity=".85" />
        <ellipse
          cx={373 + shift}
          cy="136"
          rx="119"
          ry="39"
          transform="rotate(-32 373 136)"
          opacity=".65"
        />
      </g>
    </svg>
  );
}
