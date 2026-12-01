const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const WINDOWS_ICON_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;

export type ExodusIconBrand = "development" | "production";

export type ExodusIconMark = "full" | "ex";

export interface PngIconImage {
  readonly size: number;
  readonly contents: Buffer;
}

export interface BuildExodusIconSvgOptions {
  readonly brand: ExodusIconBrand;
  readonly mark: ExodusIconMark;
  readonly macosInset?: boolean;
}

// Canonical L2 · Cursiva wordmark geometry (0° horizontal signet source).
export const EXODUS_WORDMARK_FULL_PATH =
  "M1 26.9l2.7-.8q6-2.7 10.6-7.3 1-1.1 1.5-2.5.6-1.5-.1-2.9-.3-.6-1-.8-3.1-.5-5.6 1.5l-1.3 1.2q-4.4 4.8-4.8 11.4 0 .9.4 1.8.5 1.3 1.9 1.7 3 .7 5.7-1 3.2-2.5 5.5-5.9 2.4-3.6 5.1-6.9l1.1-1.1q.5-.4 1.1-.5.3.1.4.4l-.2.7q.5 2.8.6 5.7 0 3.5 1.2 6.8.2.6.7 1.1 1.6 1.3 3.6.9 1.1-.2 2-.9 4.7-3.9 7-9.7l-.3-.2q-1.8 2-3.2 4.3-.8 1.3-1.9 2.6l-1.3 1.3q-.4.5-1 .8l-.6.4l-.6.2q-1 .3-1.2-.7l0-.6l-.1-.7l-.3-1.3l-.3-2.5l-.3-4.8q-.1-2.3-1.4-4.2-.4-.5-1-.7-3-.5-4.8 1.9l-1.4 1.6l-1.3 1.9q-1.9 2.8-4 5.5-1.2 1.5-2.7 2.8-.7.7-1.6 1.2-1.3.8-2.8.6-.3-.2-.4-.5-.1-1.9.1-3.9l.7-2.8q.8-2.4 2.1-4.6 1.5-2.2 3.8-3.6.3-.2.7-.2.5 0 .8.4.4 1.4-.5 2.8-.5.9-1.2 1.7-4.4 4.1-9.9 6.6l-2.3 1.5zM17.3 29.9q1.8 0 3.2-1.2 1-.8 1.9-1.8l8.9-10.4q1.3-1.3 2.8-2.3.5-.4 1.2-.4.1 0 .1.2l.7-.5q-1.6-.7-3.2.2-1.3.9-2.4 2-1.3 1.3-2.3 2.7l.1-.1q-3.9 4.6-7.8 8.9-1.4 1.6-3.2 2.4zM46.4 13.8q-4.8-.1-7.9 3.7-1.8 2.3-2.4 5.2-.6 2.1-.1 4.3.4 1.4 1.6 2.3.6.5 1.4.8 3.8.8 7.1-1.3.8-.6 1.6-1.4 2.4-2.9 3.1-6.6.2-1.1.2-2.2l-.3-1.6q-1-3.1-4.3-3.2l0 1.1q2.5.1 3.2 2.4.2.7.2 1.4.1.9-.1 1.9-.5 3-2.4 5.4-1 1.4-2.5 2.3-.9.5-1.9.7-1 .3-1.9.1-.5-.1-.9-.6-.9-1.5-.8-3.4 0-1.3.3-2.6.5-2.1 1.7-4 1.7-3.1 5.1-3.6zM49.8 17.3q-.6 1.3.5 2.2 1.3.5 2.7.2 1.1-.3 2-.9 3-2.4 6.5-3.9l0-.3q-2.7-.1-4.9 1.7l-1.2 1l-1.4.8q-.9.5-1.9.6l-.4-.2q-.3-.7-.9-1.3zM66.5 18.4q.2-1.4-.2-2.8-.5-.8-1.3-1.2l-.9-.3q-3.2-.4-6 1.1-3.6 1.9-5.7 5.3-1.2 1.9-1.8 4.1-.4 1.7 0 3.5.3 1.1 1.1 1.8.5.4 1.2.5 3.8.8 7-1.6 2.5-2 4.3-4.6 3.5-4.9 7.1-9.6 3.3-4.1 5.4-8.7.3-1 .4-2 0-1.2-.8-2.1-.5-.5-1.1-.7-2.6-.7-4.4 1.2l-.9 1.1l-1.3 2q-.8 1.6-1.4 3.2-2.8 8.3-4.4 16.9-.2 1.5-.1 2.9.1 1.4 1.3 2.1 1.8.4 3.6-.5 1.9-1.1 3.5-2.7 1.4-1.4 2.6-3l1.2-1.7q2.5-4.1 5.7-7.7l-.2-.3q-1.1.6-2.1 1.4-2.4 2.8-4.3 6l-1.2 1.6q-1.3 1.8-3 3.3-1.6 1.8-3.9 2.5-.5-.4.2-.8.2-.1.1-.3 0-1.6.2-3.3 1.7-9.5 5.2-18.6 1-2.1 2.4-4 .6-.6 1.3 0 .7.5.7 1.5-.1.8-.4 1.6-2.3 4.9-5.7 9.1l-6 8.1q-1.5 2.2-3.4 4-1 1.1-2.3 1.8l-1.4.7l-1.1.3l-.7 0q-1.2-.3-1-1.6l0-.7q-.1-.7 0-1.3.1-1 .4-2 .5-1.8 1.5-3.3 1.7-2.9 4.5-4.6.8-.5 1.6-.7l1-.2q2.1 0 2.8 2l.4 1.3zM80 14.6l-1.7 1.8l-1.7 3.7q-1.5 3.3-2.3 6.8-.1.7 0 1.4.2 1 .9 1.7 1.5.9 3.2.4 2.3-.9 4-2.8 2.1-2.1 3.8-4.4 2.1-2.9 3.7-6l.8-2.4l-.3-.1l-4.6 7.1q-1.5 2.1-3.1 3.9-1.8 2.2-4.2 3.5-.4.2-.9.1-.2-.1-.2-.4l.4-.7l.1-1.5q.7-3.3 2.2-6.4 1.4-2.5.9-5.4zM90.1 14.6l-2.1 2q-2.2 4.9-3.5 10.1-.1.9 0 1.8.2 1.2 1.3 1.7l.6.2q2.6.1 4.6-1.5.8-.6 1.6-1.4l1.7-1.6q2.4-2.5 4.6-5.2l2.5-3.1q1.4-2 3.1-3.8-.4.8-1.2.3-.2-.2-.1-.4-.4 1.5-.6 3.1.2 1.9 1 3.6l.5 1.3q1.3 2.5.8 5.2-.4.8-1 1.5-.6.6-1.3.9-2.1.4-3.6-1.2l-.5-.9l-.3.1q0 1.1.7 2 .4.5.9.8 3.2 1.1 6.2-.5.5-.3.2-.3 2.6-1.6 2.4-4.6-.2-1.1-.6-2.2l-.9-2.1l-.5-1.5q-.9-2.3 0-4.5l.1-.7q0-.7-.7-1.1l-.6-.1q-1.9.2-2.9 1.9l-.7.9l-1.3 1.6l-2 2.5l-3.3 3.9q-2.7 3.3-6.3 5.6-.6.3-1.3.3-.3-.7.4-1l.1-1.7q1.1-4.5 3-8.7l-.1-2.9zM103.7 29.4q1.4.4 2.8.3 4.4-.9 8-3.6.9-.9 1.7-2l-.3-.2l-2.1 1.3q-4.5 3.4-10 3.8z";

// Subpaths 0+1 from the exact same L2 · Cursiva geometry: pointed-pen 'ex' ligature for micro icons.
export const EXODUS_WORDMARK_EX_PATH =
  "M1 26.9l2.7-.8q6-2.7 10.6-7.3 1-1.1 1.5-2.5.6-1.5-.1-2.9-.3-.6-1-.8-3.1-.5-5.6 1.5l-1.3 1.2q-4.4 4.8-4.8 11.4 0 .9.4 1.8.5 1.3 1.9 1.7 3 .7 5.7-1 3.2-2.5 5.5-5.9 2.4-3.6 5.1-6.9l1.1-1.1q.5-.4 1.1-.5.3.1.4.4l-.2.7q.5 2.8.6 5.7 0 3.5 1.2 6.8.2.6.7 1.1 1.6 1.3 3.6.9 1.1-.2 2-.9 4.7-3.9 7-9.7l-.3-.2q-1.8 2-3.2 4.3-.8 1.3-1.9 2.6l-1.3 1.3q-.4.5-1 .8l-.6.4l-.6.2q-1 .3-1.2-.7l0-.6l-.1-.7l-.3-1.3l-.3-2.5l-.3-4.8q-.1-2.3-1.4-4.2-.4-.5-1-.7-3-.5-4.8 1.9l-1.4 1.6l-1.3 1.9q-1.9 2.8-4 5.5-1.2 1.5-2.7 2.8-.7.7-1.6 1.2-1.3.8-2.8.6-.3-.2-.4-.5-.1-1.9.1-3.9l.7-2.8q.8-2.4 2.1-4.6 1.5-2.2 3.8-3.6.3-.2.7-.2.5 0 .8.4.4 1.4-.5 2.8-.5.9-1.2 1.7-4.4 4.1-9.9 6.6l-2.3 1.5zM17.3 29.9q1.8 0 3.2-1.2 1-.8 1.9-1.8l8.9-10.4q1.3-1.3 2.8-2.3.5-.4 1.2-.4.1 0 .1.2l.7-.5q-1.6-.7-3.2.2-1.3.9-2.4 2-1.3 1.3-2.3 2.7l.1-.1q-3.9 4.6-7.8 8.9-1.4 1.6-3.2 2.4z";

const DEV_BADGE_VECTOR_PATHS = `
  <path d="M-57 -17 H-43 C-32 -17 -26 -10.5 -26 0 C-26 10.5 -32 17 -43 17 H-57 Z M-49.5 -10.5 V10.5 H-43.5 C-37 10.5 -33.8 6.8 -33.8 0 C-33.8 -6.8 -37 -10.5 -43.5 -10.5 Z" fill="#FAF8F3" fill-rule="evenodd"/>
  <path d="M-15 -17 H10 V-10.5 H-7.5 V-3.2 H7.5 V3.1 H-7.5 V10.5 H10.5 V17 H-15 Z" fill="#FAF8F3" fill-rule="evenodd"/>
  <path d="M18 -17 H26.2 L35.2 8.2 L44.2 -17 H52.2 L39.2 17 H31.2 Z" fill="#FAF8F3" fill-rule="evenodd"/>
`;

export function buildExodusSuperellipsePath(
  cx: number,
  cy: number,
  radius: number,
  exponent = 4.2,
  steps = 192,
): string {
  const points: Array<string> = [];
  for (let index = 0; index < steps; index++) {
    const theta = (2 * Math.PI * index) / steps;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const x = cx + radius * Math.sign(cos) * Math.pow(Math.abs(cos), 2 / exponent);
    const y = cy + radius * Math.sign(sin) * Math.pow(Math.abs(sin), 2 / exponent);
    points.push(`${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return `${points.join("")}Z`;
}

export function buildExodusIconSvg(options: BuildExodusIconSvgOptions): string {
  const cx = 512;
  const cy = 512;
  const macosInset = options.macosInset ?? false;
  const r = macosInset ? 412 : 512;
  const k = r / 512;
  const outerSquircle = buildExodusSuperellipsePath(cx, cy, r, 4.2);
  const innerRimSquircle = buildExodusSuperellipsePath(cx, cy, r - 2.2 * k, 4.2);
  const innerWellSquircle = buildExodusSuperellipsePath(cx, cy, r - 26 * k, 4.2);

  const markTransform =
    options.mark === "full"
      ? `translate(${cx} ${(cy + 14 * k).toFixed(2)}) scale(${(6.9 * k).toFixed(4)} ${(9.25 * k).toFixed(4)}) translate(-58.51 -19.35)`
      : `translate(${cx} ${(cy + 8 * k).toFixed(2)}) scale(${(17.4 * k).toFixed(4)} ${(20.5 * k).toFixed(4)}) translate(-19.88 -21.5)`;
  const markPath = options.mark === "full" ? EXODUS_WORDMARK_FULL_PATH : EXODUS_WORDMARK_EX_PATH;
  const markStrokeWidth = options.mark === "full" ? 0.94 : 1.12;

  const macShadowFilter = macosInset
    ? `<filter id="macShadow" x="-15%" y="-15%" width="130%" height="135%">
         <feDropShadow dx="0" dy="13" stdDeviation="15" flood-color="#000000" flood-opacity="0.34" />
         <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#000000" flood-opacity="0.18" />
       </filter>`
    : "";

  if (options.brand === "production") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" fill="none">
  <defs>
    ${macShadowFilter}
    <clipPath id="tileClip"><path d="${outerSquircle}" /></clipPath>
    <linearGradient id="obsidianCore" x1="512" y1="${cy - r}" x2="512" y2="${cy + r}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#191816" />
      <stop offset="0.18" stop-color="#0E0D0C" />
      <stop offset="0.58" stop-color="#070707" />
      <stop offset="1" stop-color="#030303" />
    </linearGradient>
    <radialGradient id="crownLiquid" cx="50%" cy="0%" r="65%" fx="44%" fy="0%">
      <stop offset="0" stop-color="#FFFDF8" stop-opacity="0.22" />
      <stop offset="0.24" stop-color="#F2ECE1" stop-opacity="0.09" />
      <stop offset="0.56" stop-color="#1A1917" stop-opacity="0.02" />
      <stop offset="1" stop-color="#070707" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="bottomCaustic" cx="50%" cy="102%" r="60%">
      <stop offset="0" stop-color="#82BA9C" stop-opacity="0.26" />
      <stop offset="0.35" stop-color="#6B9E83" stop-opacity="0.09" />
      <stop offset="0.72" stop-color="#09110D" stop-opacity="0.02" />
      <stop offset="1" stop-color="#030303" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="liquidCushionGrad" x1="${cx - r * 0.65}" y1="${cy - r}" x2="${cx + r * 0.65}" y2="${cy + r}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.82" />
      <stop offset="0.22" stop-color="#F3EEE4" stop-opacity="0.34" />
      <stop offset="0.5" stop-color="#3A3835" stop-opacity="0.08" />
      <stop offset="0.78" stop-color="#82BA9C" stop-opacity="0.22" />
      <stop offset="1" stop-color="#E4F2EA" stop-opacity="0.56" />
    </linearGradient>
    <linearGradient id="crispRimGrad" x1="${cx - r * 0.5}" y1="${cy - r}" x2="${cx + r * 0.5}" y2="${cy + r}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.82" />
      <stop offset="0.26" stop-color="#FAF6EE" stop-opacity="0.32" />
      <stop offset="0.52" stop-color="#FFFFFF" stop-opacity="0.07" />
      <stop offset="0.82" stop-color="#8FC4A8" stop-opacity="0.28" />
      <stop offset="1" stop-color="#EAF5EF" stop-opacity="0.58" />
    </linearGradient>
    <filter id="cushionBlur" x="-12%" y="-12%" width="124%" height="124%">
      <feGaussianBlur stdDeviation="${(15 * k).toFixed(2)}" />
    </filter>
    <filter id="wellFeather" x="-12%" y="-12%" width="124%" height="124%">
      <feGaussianBlur stdDeviation="${(18 * k).toFixed(2)}" />
    </filter>
    <linearGradient id="liquidSilverBody" x1="512" y1="${cy - 170 * k}" x2="512" y2="${cy + 145 * k}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FAF8F3" />
      <stop offset="0.34" stop-color="#EAE5DA" />
      <stop offset="0.72" stop-color="#C9C3B7" />
      <stop offset="0.9" stop-color="#ABA498" />
      <stop offset="1" stop-color="#DED8CC" />
    </linearGradient>
    <filter id="sculptedCrystal" x="-18%" y="-28%" width="136%" height="165%" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="${(14 * k).toFixed(2)}" stdDeviation="${(14 * k).toFixed(2)}" flood-color="#000000" flood-opacity="0.82" in="SourceGraphic" result="dropDeep" />
      <feDropShadow dx="0" dy="${(3.5 * k).toFixed(2)}" stdDeviation="${(3 * k).toFixed(2)}" flood-color="#000000" flood-opacity="0.55" in="SourceGraphic" result="dropTight" />
      <feGaussianBlur in="SourceAlpha" stdDeviation="${(3.6 * k).toFixed(2)}" result="innerBlur" />
      <feOffset in="innerBlur" dx="${(-2.8 * k).toFixed(2)}" dy="${(-4.8 * k).toFixed(2)}" result="innerShift" />
      <feComposite in="SourceAlpha" in2="innerShift" operator="out" result="bottomInnerMask" />
      <feFlood flood-color="#4A453E" flood-opacity="0.58" result="darkTint" />
      <feComposite in="darkTint" in2="bottomInnerMask" operator="in" result="bottomInnerBevel" />
      <feComposite in="bottomInnerBevel" in2="SourceAlpha" operator="in" result="bottomInnerClipped" />
      <feGaussianBlur in="SourceAlpha" stdDeviation="${(2.2 * k).toFixed(2)}" result="hiBlur" />
      <feOffset in="hiBlur" dx="${(3.2 * k).toFixed(2)}" dy="${(4.6 * k).toFixed(2)}" result="hiShift" />
      <feComposite in="SourceAlpha" in2="hiShift" operator="out" result="topRidgeMask" />
      <feFlood flood-color="#FFFFFF" flood-opacity="0.96" result="whiteTint" />
      <feComposite in="whiteTint" in2="topRidgeMask" operator="in" result="topRidgeRaw" />
      <feComposite in="topRidgeRaw" in2="SourceAlpha" operator="in" result="topRidgeClipped" />
      <feGaussianBlur in="SourceAlpha" stdDeviation="${(4.5 * k).toFixed(2)}" result="domeAlpha" />
      <feSpecularLighting in="domeAlpha" surfaceScale="${(6.5 * k).toFixed(2)}" specularConstant="0.9" specularExponent="22" lighting-color="#FFFFFF" result="domeSpec">
        <feDistantLight azimuth="240" elevation="58" />
      </feSpecularLighting>
      <feComposite in="domeSpec" in2="SourceAlpha" operator="in" result="domeClipped" />
      <feComponentTransfer in="domeClipped" result="domeSoft">
        <feFuncA type="linear" slope="0.42" />
      </feComponentTransfer>
      <feMerge>
        <feMergeNode in="dropDeep" />
        <feMergeNode in="dropTight" />
        <feMergeNode in="SourceGraphic" />
        <feMergeNode in="bottomInnerClipped" />
        <feMergeNode in="domeSoft" />
        <feMergeNode in="topRidgeClipped" />
      </feMerge>
    </filter>
  </defs>
  ${macosInset ? `<path d="${outerSquircle}" fill="#050505" filter="url(#macShadow)" />` : ""}
  <g clip-path="url(#tileClip)">
    <path d="${outerSquircle}" fill="url(#obsidianCore)" />
    <path d="${outerSquircle}" fill="url(#crownLiquid)" />
    <path d="${outerSquircle}" fill="url(#bottomCaustic)" />
    <path d="${outerSquircle}" fill="none" stroke="url(#liquidCushionGrad)" stroke-width="${(42 * k).toFixed(2)}" filter="url(#cushionBlur)" />
    <path d="${innerWellSquircle}" fill="#060606" fill-opacity="0.58" filter="url(#wellFeather)" />
    <path d="${innerRimSquircle}" fill="none" stroke="url(#crispRimGrad)" stroke-width="${(3.8 * k).toFixed(2)}" />
    <g filter="url(#sculptedCrystal)">
      <g transform="${markTransform}" fill="url(#liquidSilverBody)" stroke="url(#liquidSilverBody)" stroke-width="${markStrokeWidth}" stroke-linejoin="round" stroke-linecap="round">
        <path d="${markPath}" fill-rule="nonzero" />
      </g>
    </g>
  </g>
</svg>
`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" fill="none">
  <defs>
    ${macShadowFilter}
    <clipPath id="tileClip"><path d="${outerSquircle}" /></clipPath>
    <linearGradient id="emberCore" x1="512" y1="${cy - r}" x2="512" y2="${cy + r}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFDF9" />
      <stop offset="0.5" stop-color="#F6F1E6" />
      <stop offset="1" stop-color="#E4DBD0" />
    </linearGradient>
    <radialGradient id="emberCrown" cx="48%" cy="4%" r="64%">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.88" />
      <stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0.18" />
      <stop offset="1" stop-color="#F6F1E6" stop-opacity="0" />
    </radialGradient>
    <pattern id="devGrid" width="${(64 * k).toFixed(2)}" height="${(64 * k).toFixed(2)}" patternUnits="userSpaceOnUse">
      <path d="M ${(64 * k).toFixed(2)} 0 H 0 V ${(64 * k).toFixed(2)}" fill="none" stroke="#9A5234" stroke-width="${(2.1 * k).toFixed(2)}" stroke-opacity="0.115" />
    </pattern>
    <linearGradient id="devCushion" x1="${cx - r * 0.65}" y1="${cy - r}" x2="${cx + r * 0.65}" y2="${cy + r}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.96" />
      <stop offset="0.45" stop-color="#FFFFFF" stop-opacity="0.2" />
      <stop offset="1" stop-color="#8A5236" stop-opacity="0.34" />
    </linearGradient>
    <linearGradient id="devRim" x1="512" y1="${cy - r}" x2="512" y2="${cy + r}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.98" />
      <stop offset="0.5" stop-color="#9A5234" stop-opacity="0.2" />
      <stop offset="1" stop-color="#9A5234" stop-opacity="0.42" />
    </linearGradient>
    <filter id="devBlur" x="-12%" y="-12%" width="124%" height="124%">
      <feGaussianBlur stdDeviation="${(15 * k).toFixed(2)}" />
    </filter>
    <linearGradient id="wetInkBody" x1="512" y1="${cy - 160 * k}" x2="512" y2="${cy + 140 * k}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#38312A" />
      <stop offset="0.45" stop-color="#211D18" />
      <stop offset="1" stop-color="#120F0D" />
    </linearGradient>
    <filter id="wetInkBevel" x="-15%" y="-25%" width="130%" height="155%" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="${(10 * k).toFixed(2)}" stdDeviation="${(10 * k).toFixed(2)}" flood-color="#221E19" flood-opacity="0.2" in="SourceGraphic" result="inkDrop" />
      <feGaussianBlur in="SourceAlpha" stdDeviation="${(2.0 * k).toFixed(2)}" result="hiBlur" />
      <feOffset in="hiBlur" dx="${(2.6 * k).toFixed(2)}" dy="${(3.8 * k).toFixed(2)}" result="hiShift" />
      <feComposite in="SourceAlpha" in2="hiShift" operator="out" result="ridgeMask" />
      <feFlood flood-color="#8C7E70" flood-opacity="0.55" result="ridgeTint" />
      <feComposite in="ridgeTint" in2="ridgeMask" operator="in" result="ridgeRaw" />
      <feComposite in="ridgeRaw" in2="SourceAlpha" operator="in" result="ridgeClipped" />
      <feMerge>
        <feMergeNode in="inkDrop" />
        <feMergeNode in="SourceGraphic" />
        <feMergeNode in="ridgeClipped" />
      </feMerge>
    </filter>
    <linearGradient id="devPillFill" x1="0" y1="-44" x2="0" y2="44" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#B06140" />
      <stop offset="1" stop-color="#864327" />
    </linearGradient>
  </defs>
  ${macosInset ? `<path d="${outerSquircle}" fill="#D6CEC0" filter="url(#macShadow)" />` : ""}
  <g clip-path="url(#tileClip)">
    <path d="${outerSquircle}" fill="url(#emberCore)" />
    <rect x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" fill="url(#devGrid)" />
    <path d="M ${cx - r} ${(cy + 108 * k).toFixed(1)} H ${cx + r} M ${cx} ${cy - r} V ${cy + r}" stroke="#9A5234" stroke-width="${(3 * k).toFixed(2)}" stroke-dasharray="${(15 * k).toFixed(1)} ${(15 * k).toFixed(1)}" opacity="0.22" />
    <path d="${outerSquircle}" fill="url(#emberCrown)" />
    <path d="${outerSquircle}" fill="none" stroke="url(#devCushion)" stroke-width="${(42 * k).toFixed(2)}" filter="url(#devBlur)" />
    <path d="${innerRimSquircle}" fill="none" stroke="url(#devRim)" stroke-width="${(4 * k).toFixed(2)}" />
    <g filter="url(#wetInkBevel)">
      <g transform="${markTransform}" fill="url(#wetInkBody)" stroke="url(#wetInkBody)" stroke-width="${markStrokeWidth}" stroke-linejoin="round" stroke-linecap="round">
        <path d="${markPath}" fill-rule="nonzero" />
      </g>
    </g>
    ${
      options.mark === "full"
        ? `<g transform="translate(${(cx + 236 * k).toFixed(1)} ${(cy + 276 * k).toFixed(1)}) scale(${k.toFixed(4)})">
             <rect x="-98" y="-40" width="196" height="80" rx="24" fill="url(#devPillFill)" />
             <rect x="-96" y="-38" width="192" height="76" rx="22" fill="none" stroke="#FFF6EE" stroke-opacity="0.42" stroke-width="3" />
             ${DEV_BADGE_VECTOR_PATHS}
           </g>`
        : `<circle cx="${(cx + 318 * k).toFixed(1)}" cy="${(cy + 318 * k).toFixed(1)}" r="${(76 * k).toFixed(1)}" fill="#9A5234" />`
    }
  </g>
</svg>
`;
}

export function buildExodusFaviconSvg(brand: ExodusIconBrand): string {
  const outer = buildExodusSuperellipsePath(32, 32, 32, 4.2, 96);
  const innerRim = buildExodusSuperellipsePath(32, 32, 31, 4.2, 96);

  if (brand === "production") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <defs>
    <clipPath id="clip"><path d="${outer}" /></clipPath>
    <linearGradient id="bg" x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#23211E" />
      <stop offset="0.35" stop-color="#0E0D0C" />
      <stop offset="1" stop-color="#050505" />
    </linearGradient>
    <radialGradient id="crown" cx="46%" cy="4%" r="65%">
      <stop offset="0" stop-color="#FFFDF8" stop-opacity="0.28" />
      <stop offset="1" stop-color="#070707" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="sage" cx="50%" cy="100%" r="58%">
      <stop offset="0" stop-color="#82BA9C" stop-opacity="0.28" />
      <stop offset="1" stop-color="#050505" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="rim" x1="8" y1="0" x2="56" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.65" />
      <stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0.1" />
      <stop offset="1" stop-color="#9ACBB0" stop-opacity="0.45" />
    </linearGradient>
    <linearGradient id="ink" x1="32" y1="14" x2="32" y2="50" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFFFF" />
      <stop offset="0.65" stop-color="#EAE4D8" />
      <stop offset="1" stop-color="#C8C1B4" />
    </linearGradient>
  </defs>
  <g clip-path="url(#clip)">
    <path d="${outer}" fill="url(#bg)" />
    <path d="${outer}" fill="url(#crown)" />
    <path d="${outer}" fill="url(#sage)" />
    <path d="${innerRim}" stroke="url(#rim)" stroke-width="1.5" />
    <g transform="translate(32 32.5) scale(1.12 1.32) translate(-19.88 -21.5)" fill="url(#ink)" stroke="url(#ink)" stroke-width="1.15" stroke-linejoin="round" stroke-linecap="round">
      <path d="${EXODUS_WORDMARK_EX_PATH}" fill-rule="nonzero" />
    </g>
  </g>
</svg>
`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <defs>
    <clipPath id="clip"><path d="${outer}" /></clipPath>
    <linearGradient id="bg" x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFDF9" />
      <stop offset="0.55" stop-color="#F6F1E6" />
      <stop offset="1" stop-color="#E5DDD0" />
    </linearGradient>
    <linearGradient id="rim" x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#221E19" stop-opacity="0.18" />
      <stop offset="1" stop-color="#9A5234" stop-opacity="0.34" />
    </linearGradient>
  </defs>
  <g clip-path="url(#clip)">
    <path d="${outer}" fill="url(#bg)" />
    <path d="M0 38.5H64M32 0V64" stroke="#9A5234" stroke-width="0.8" stroke-dasharray="2.5 2.5" opacity="0.24" />
    <path d="${innerRim}" stroke="url(#rim)" stroke-width="1.5" />
    <g transform="translate(32 32.5) scale(1.12 1.32) translate(-19.88 -21.5)" fill="#221E19" stroke="#221E19" stroke-width="1.15" stroke-linejoin="round" stroke-linecap="round">
      <path d="${EXODUS_WORDMARK_EX_PATH}" fill-rule="nonzero" />
    </g>
    <circle cx="51.5" cy="51.5" r="5" fill="#9A5234" />
  </g>
</svg>
`;
}

export function buildExodusIconComposerWordmarkSvg(fillColor: string): string {
  return `<svg width="128" height="128" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg">
  <g transform="translate(64 65.75) scale(0.8625 1.156) translate(-58.51 -19.35)" fill="${fillColor}" stroke="${fillColor}" stroke-width="0.94" stroke-linejoin="round" stroke-linecap="round">
    <path d="${EXODUS_WORDMARK_FULL_PATH}" fill-rule="nonzero" />
  </g>
</svg>
`;
}

export function buildExodusIconComposerDevBackgroundSvg(): string {
  return `<svg width="128" height="128" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="emberPaper" x1="64" y1="0" x2="64" y2="128" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFDF9" />
      <stop offset="0.5" stop-color="#F6F1E6" />
      <stop offset="1" stop-color="#E4DBD0" />
    </linearGradient>
    <pattern id="grid" width="8" height="8" patternUnits="userSpaceOnUse">
      <path d="M8 0H0V8" fill="none" stroke="#9A5234" stroke-width="0.28" stroke-opacity="0.14" />
    </pattern>
    <clipPath id="frame"><rect width="128" height="128" rx="10" /></clipPath>
  </defs>
  <g clip-path="url(#frame)">
    <rect width="128" height="128" fill="url(#emberPaper)" />
    <rect width="128" height="128" fill="url(#grid)" />
    <path d="M0 77.5H128M64 0V128" stroke="#9A5234" stroke-width="0.4" stroke-dasharray="2 2" opacity="0.24" />
  </g>
</svg>
`;
}

export function buildExodusAndroidForegroundSvg(
  size: number,
  brand: ExodusIconBrand = "production",
): string {
  // Fit comfortably inside Android's 72dp/108dp (66.7%) circular safe zone.
  const k = size / 1024;
  const cx = size / 2;
  const cy = size / 2;
  const sx = 4.95 * k;
  const sy = 6.65 * k;
  const fill = brand === "production" ? "#F7F4EC" : "#221E19";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none">
  <g transform="translate(${cx.toFixed(2)} ${(cy + 8 * k).toFixed(2)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(-58.51 -19.35)" fill="${fill}" stroke="${fill}" stroke-width="0.96" stroke-linejoin="round" stroke-linecap="round">
    <path d="${EXODUS_WORDMARK_FULL_PATH}" fill-rule="nonzero" />
  </g>
</svg>
`;
}

export function buildExodusAndroidBackgroundSvg(size: number, brand: ExodusIconBrand): string {
  const k = size / 1024;
  if (brand === "production") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none">
  <defs>
    <linearGradient id="bg" x1="${size / 2}" y1="0" x2="${size / 2}" y2="${size}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#1D1B19" />
      <stop offset="0.45" stop-color="#0C0B0A" />
      <stop offset="1" stop-color="#050505" />
    </linearGradient>
    <radialGradient id="sage" cx="50%" cy="95%" r="60%">
      <stop offset="0" stop-color="#82BA9C" stop-opacity="0.2" />
      <stop offset="1" stop-color="#050505" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="${size}" height="${size}" fill="url(#bg)" />
  <rect width="${size}" height="${size}" fill="url(#sage)" />
</svg>
`;
  }

  const cell = (64 * k).toFixed(2);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none">
  <defs>
    <linearGradient id="bg" x1="${size / 2}" y1="0" x2="${size / 2}" y2="${size}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFDF9" />
      <stop offset="0.55" stop-color="#F6F1E6" />
      <stop offset="1" stop-color="#E4DBD0" />
    </linearGradient>
    <pattern id="grid" width="${cell}" height="${cell}" patternUnits="userSpaceOnUse">
      <path d="M ${cell} 0 H 0 V ${cell}" fill="none" stroke="#9A5234" stroke-width="${(2 * k).toFixed(2)}" stroke-opacity="0.12" />
    </pattern>
  </defs>
  <rect width="${size}" height="${size}" fill="url(#bg)" />
  <rect width="${size}" height="${size}" fill="url(#grid)" />
  <path d="M 0 ${(size * 0.6).toFixed(1)} H ${size} M ${size / 2} 0 V ${size}" stroke="#9A5234" stroke-width="${(2.6 * k).toFixed(2)}" stroke-dasharray="${(14 * k).toFixed(1)} ${(14 * k).toFixed(1)}" opacity="0.22" />
</svg>
`;
}

export function buildExodusAndroidMonochromeSvg(size: number): string {
  const k = size / 1024;
  const cx = size / 2;
  const cy = size / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none">
  <g transform="translate(${cx.toFixed(2)} ${(cy + 8 * k).toFixed(2)}) scale(${(4.95 * k).toFixed(4)} ${(6.65 * k).toFixed(4)}) translate(-58.51 -19.35)" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="1.0" stroke-linejoin="round" stroke-linecap="round">
    <path d="${EXODUS_WORDMARK_FULL_PATH}" fill-rule="nonzero" />
  </g>
</svg>
`;
}

export function buildExodusAndroidNotificationSvg(size: number): string {
  const k = size / 96;
  const cx = size / 2;
  const cy = size / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none">
  <g transform="translate(${cx.toFixed(2)} ${(cy + 1 * k).toFixed(2)}) scale(${(1.95 * k).toFixed(4)} ${(2.32 * k).toFixed(4)}) translate(-19.88 -21.5)" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="1.15" stroke-linejoin="round" stroke-linecap="round">
    <path d="${EXODUS_WORDMARK_EX_PATH}" fill-rule="nonzero" />
  </g>
</svg>
`;
}

export function readPngDimensions(contents: Buffer): {
  readonly width: number;
  readonly height: number;
} {
  if (
    contents.length < 24 ||
    !contents.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ||
    contents.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new Error("Icon renderer produced an invalid PNG.");
  }

  return {
    width: contents.readUInt32BE(16),
    height: contents.readUInt32BE(20),
  };
}

export function encodePngIco(images: ReadonlyArray<PngIconImage>): Buffer {
  if (images.length === 0) {
    throw new Error("An ICO file requires at least one PNG rendition.");
  }

  const seenSizes = new Set<number>();
  for (const image of images) {
    if (!Number.isInteger(image.size) || image.size < 1 || image.size > 256) {
      throw new Error(`ICO rendition size must be an integer from 1 to 256, got ${image.size}.`);
    }
    if (seenSizes.has(image.size)) {
      throw new Error(`ICO rendition size ${image.size} was provided more than once.`);
    }
    if (image.contents.length === 0) {
      throw new Error(`ICO rendition ${image.size}x${image.size} is empty.`);
    }
    seenSizes.add(image.size);
  }

  const headerSize = 6;
  const directoryEntrySize = 16;
  const directorySize = directoryEntrySize * images.length;
  const header = Buffer.alloc(headerSize + directorySize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  let imageOffset = header.length;
  images.forEach((image, index) => {
    const entryOffset = headerSize + index * directoryEntrySize;
    const encodedSize = image.size === 256 ? 0 : image.size;
    header.writeUInt8(encodedSize, entryOffset);
    header.writeUInt8(encodedSize, entryOffset + 1);
    header.writeUInt8(0, entryOffset + 2);
    header.writeUInt8(0, entryOffset + 3);
    header.writeUInt16LE(1, entryOffset + 4);
    header.writeUInt16LE(32, entryOffset + 6);
    header.writeUInt32LE(image.contents.length, entryOffset + 8);
    header.writeUInt32LE(imageOffset, entryOffset + 12);
    imageOffset += image.contents.length;
  });

  return Buffer.concat([header, ...images.map((image) => image.contents)]);
}
