import {
  RICH_UI_COMPONENT_SPECS,
  isRichUiComponentKind,
  isSafeRichUiText,
  parseRichViewComponents,
  type RichUiComponent,
  type RichViewComponentsParseResult,
} from "@exodus/contracts/content";

import {
  extractMarkdownLinkHrefs,
  normalizeMarkdownLinkDestination,
} from "./markdown/markdownLinks.ts";

const RICH_VIEW_MAX_TITLE_CHARS = 160;
const RICH_CONTINUATION_SUMMARY_MAX_CHARS = 2_000;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

/** Normalize a candidate rich view title, rejecting empty or unsafe plain text. */
export function normalizeRichViewTitle(
  title: string | null | undefined,
  maxLength = RICH_VIEW_MAX_TITLE_CHARS,
): string | null {
  if (typeof title !== "string") return null;
  const collapsed = title.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0 || collapsed.length > maxLength) return null;
  return isSafeRichUiText(collapsed) ? collapsed : null;
}

/** Format a deterministic selection-continuation summary string without exceeding hard limits. */
export function formatRichSelectionContinuationSummary(
  selectedLabels: ReadonlyArray<string>,
  note?: string | null,
  maxLength = RICH_CONTINUATION_SUMMARY_MAX_CHARS,
): string {
  const baseSummary = selectedLabels
    .map((label) => label.trim())
    .filter((label) => label.length > 0)
    .join(", ");
  const normalizedBase = baseSummary.length > 0 ? baseSummary : "none";
  const trimmedNote = typeof note === "string" ? note.trim() : "";
  if (trimmedNote.length === 0 || !isSafeRichUiText(trimmedNote)) {
    return normalizedBase.slice(0, maxLength);
  }
  return `${normalizedBase} (${trimmedNote})`.slice(0, maxLength);
}

/** Parse serialized rich UI component payloads (either a component array or `{ components }`). */
export function parseRichUiInputJson(
  rawJson: string,
): RichViewComponentsParseResult | { readonly ok: false; readonly reason: "invalid_json" } {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawJson);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const componentsPayload =
    typeof decoded === "object" &&
    decoded !== null &&
    !Array.isArray(decoded) &&
    "components" in decoded
      ? (decoded as { readonly components: unknown }).components
      : decoded;
  return parseRichViewComponents(componentsPayload);
}

export interface RichComponentPresentationMeta {
  readonly componentId: RichUiComponent["componentId"];
  readonly kind: RichUiComponent["kind"];
  readonly interactionChannel: "local" | "server" | "readonly";
  readonly sourceScoped: boolean;
  readonly degraded: boolean;
  readonly invalidated: boolean;
}

/** Derive lightweight interaction and lifecycle metadata for a rendered rich UI component. */
export function summarizeRichUiComponent(
  component: RichUiComponent,
): RichComponentPresentationMeta {
  if (component.kind === "degraded") {
    return {
      componentId: component.componentId,
      kind: component.kind,
      interactionChannel: "readonly",
      sourceScoped: false,
      degraded: true,
      invalidated: false,
    };
  }
  if (component.kind === "invalidated") {
    return {
      componentId: component.componentId,
      kind: component.kind,
      interactionChannel: "readonly",
      sourceScoped: true,
      degraded: false,
      invalidated: true,
    };
  }
  const spec = isRichUiComponentKind(component.kind)
    ? RICH_UI_COMPONENT_SPECS[component.kind]
    : undefined;
  return {
    componentId: component.componentId,
    kind: component.kind,
    interactionChannel: spec?.interactionChannel ?? "readonly",
    sourceScoped: spec?.sourceScoped ?? false,
    degraded: false,
    invalidated: false,
  };
}

export type RichExternalUrlClassification =
  | { readonly ok: true; readonly href: string; readonly protocol: "http:" | "https:" }
  | { readonly ok: false; readonly reason: "empty" | "invalid_url" | "unsafe_protocol" };

/** Classify external links inside rich views/markdown, permitting only explicit HTTP(S) URLs. */
export function classifyRichExternalUrl(rawHref: string): RichExternalUrlClassification {
  const normalized = normalizeMarkdownLinkDestination(rawHref);
  if (normalized.length === 0) {
    return { ok: false, reason: "empty" };
  }
  if (CONTROL_CHAR_PATTERN.test(normalized)) {
    return { ok: false, reason: "invalid_url" };
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "unsafe_protocol" };
  }
  return {
    ok: true,
    href: parsed.href,
    protocol: parsed.protocol,
  };
}

export interface SafeRichMarkdownLink {
  readonly href: string;
  readonly protocol: "http:" | "https:";
}

/** Extract deduplicated safe external HTTP(S) links from rich markdown content. */
export function extractSafeRichMarkdownLinks(
  markdown: string,
): ReadonlyArray<SafeRichMarkdownLink> {
  const seen = new Set<string>();
  const links: Array<SafeRichMarkdownLink> = [];
  for (const rawHref of extractMarkdownLinkHrefs(markdown)) {
    const classified = classifyRichExternalUrl(rawHref);
    if (!classified.ok || seen.has(classified.href)) continue;
    seen.add(classified.href);
    links.push({ href: classified.href, protocol: classified.protocol });
  }
  return links;
}
