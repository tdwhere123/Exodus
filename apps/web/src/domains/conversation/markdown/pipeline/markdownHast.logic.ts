import type { Element } from "hast";
import { parseAssistantCitationHref } from "@exodus/shared/assistantCitations";
import { parseComposerContextHref } from "@exodus/shared/composerContextReferences";
import { buildFileLinkParentSuffixByPath } from "@exodus/shared/fileLinks";
import { parseHistoryLinkHref } from "@exodus/shared/historyLinks";
import {
  extractInlineCodeSpans,
  extractMarkdownLinkHrefs,
  isWindowsDrivePathHref,
  normalizeMarkdownLinkDestination,
} from "@exodus/shared/markdownLinks";
import { decodeMarkdownLinkEscapes } from "@exodus/shared/markdownPipeline";
import { parseThreadLinkHref } from "@exodus/shared/threadLinks";

import { renderCodexInlineDirectivesAsMarkdown } from "~/domains/conversation/markdown/syntax/markdownText";
import {
  isLocalEditorFileHref,
  resolveInlineCodeFileLinkMeta,
  resolveMarkdownFileLinkMeta,
  rewriteMarkdownFileUriHref,
  type MarkdownFileLinkMeta,
} from "~/domains/conversation/markdown/syntax/markdown-links";

const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/;
const SAFE_PROTOCOL = /^(?:https?|ircs?|mailto|xmpp)$/i;
const LIST_MARKER = String.raw`(?:[-*+]|\d+[.)])[ \t]+`;

export const CITATION_LEADS_BLOCK = new RegExp(
  String.raw`(?:(?:^|\n[ \t]*\n)[ \t>]*(?:${LIST_MARKER})?|\n[ \t>]*${LIST_MARKER})$`,
);
export const CITATION_ENDS_BLOCK = new RegExp(
  String.raw`^[ \t]*(?:$|\n[ \t]*(?:\n|$)|\n[ \t>]*${LIST_MARKER})`,
);

export function plainHastText(node: unknown): string | null {
  if (!node || typeof node !== "object" || !("children" in node) || !Array.isArray(node.children)) {
    return null;
  }
  const parts = node.children.map((child) => {
    if (
      child &&
      typeof child === "object" &&
      "type" in child &&
      child.type === "text" &&
      "value" in child &&
      typeof child.value === "string"
    ) {
      return child.value;
    }
    return null;
  });
  return parts.every((part) => part !== null) ? parts.join("") : null;
}

export function hastHasText(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (
    "type" in node &&
    node.type === "text" &&
    "value" in node &&
    typeof node.value === "string" &&
    node.value.trim().length > 0
  ) {
    return true;
  }
  return "children" in node && Array.isArray(node.children) && node.children.some(hastHasText);
}

export function hastClassName(node: Element): string | undefined {
  const { className } = node.properties;
  return Array.isArray(className) ? className.join(" ") : (className as string | undefined);
}

export function orderedListGutterStyle(
  itemValues: ReadonlyArray<unknown>,
  start: unknown,
): { "--list-gutter": string } | undefined {
  const parsedStart = Number.parseInt(String(start ?? 1), 10);
  let number = Number.isNaN(parsedStart) ? 1 : parsedStart;
  let markerWidth = String(number).length;
  for (const value of itemValues) {
    const written = Number.parseInt(String(value ?? ""), 10);
    if (!Number.isNaN(written)) number = written;
    markerWidth = Math.max(markerWidth, String(number).length);
    number += 1;
  }
  if (markerWidth <= 1) return undefined;
  return { "--list-gutter": `${markerWidth + 2}ch` };
}

export function normalizeMarkdownLinkHrefKey(href: string): string {
  const normalizedHref = normalizeMarkdownLinkDestination(href);
  const rewrittenHref = rewriteMarkdownFileUriHref(normalizedHref) ?? normalizedHref;
  return WINDOWS_DRIVE_PATH_REGEX.test(rewrittenHref)
    ? rewrittenHref.replaceAll("\\", "/")
    : rewrittenHref;
}

function safeUrl(value: string): string {
  const colon = value.indexOf(":");
  const before = (character: string) => {
    const at = value.indexOf(character);
    return at !== -1 && colon > at;
  };
  return colon === -1 ||
    before("/") ||
    before("?") ||
    before("#") ||
    SAFE_PROTOCOL.test(value.slice(0, colon))
    ? value
    : "";
}

export function markdownUrlTransform(href: string): string {
  if (parseHistoryLinkHref(href)) return href;
  if (parseAssistantCitationHref(href)) return href;
  if (parseComposerContextHref(href)) return href;
  if (parseThreadLinkHref(href)) return href;
  if (isWindowsDrivePathHref(href)) return href;
  if (isLocalEditorFileHref(href)) return href;
  return rewriteMarkdownFileUriHref(href) ?? safeUrl(href);
}

interface BlockFileLinkSources {
  readonly hrefs: ReadonlyArray<string>;
  readonly spans: ReadonlyArray<string>;
}

function blockFileLinkSources(
  text: string,
  cwd: string | undefined,
  imageBaseDir: string | undefined,
): BlockFileLinkSources {
  const hrefs = extractMarkdownLinkHrefs(renderCodexInlineDirectivesAsMarkdown(text))
    .filter((href) => !parseComposerContextHref(href))
    .map(decodeMarkdownLinkEscapes)
    .map(normalizeMarkdownLinkHrefKey)
    .filter((href) => resolveMarkdownFileLinkMeta(href, cwd, imageBaseDir ?? cwd));
  const spans = extractInlineCodeSpans(text).filter((span) =>
    resolveInlineCodeFileLinkMeta(span, cwd, imageBaseDir ?? cwd),
  );
  return { hrefs, spans };
}

// Links and code spans never cross blocks: a streamed reply rescans only its open last block.
const MAX_CACHED_BLOCK_CHARS = 2_000_000;
const finishedBlockFileLinkSources = new Map<string, BlockFileLinkSources>();
let cachedBlockChars = 0;

export function fileLinkSourcesKey(
  text: string,
  cwd: string | undefined,
  imageBaseDir: string | undefined,
  streamingBlocks: ReadonlyArray<string> | null,
): string {
  if (!streamingBlocks) {
    const { hrefs, spans } = blockFileLinkSources(text, cwd, imageBaseDir);
    return JSON.stringify([[...new Set(hrefs)], [...new Set(spans)]]);
  }
  const config = `${cwd ?? ""}\u0000${imageBaseDir ?? ""}\u0000`;
  const hrefs = new Set<string>();
  const spans = new Set<string>();
  const last = streamingBlocks.length - 1;
  for (const [index, block] of streamingBlocks.entries()) {
    // The last block still grows; caching each of its prefixes would only fill the cache.
    const key = config + block;
    let sources = index === last ? undefined : finishedBlockFileLinkSources.get(key);
    if (!sources) {
      sources = blockFileLinkSources(block, cwd, imageBaseDir);
      if (index !== last) {
        if (cachedBlockChars + key.length > MAX_CACHED_BLOCK_CHARS) {
          finishedBlockFileLinkSources.clear();
          cachedBlockChars = 0;
        }
        finishedBlockFileLinkSources.set(key, sources);
        cachedBlockChars += key.length;
      }
    }
    for (const href of sources.hrefs) hrefs.add(href);
    for (const span of sources.spans) spans.add(span);
  }
  return JSON.stringify([[...hrefs], [...spans]]);
}

const MAX_RESOLVED_FILE_LINK_SOURCES = 64;
const resolvedFileLinkSourcesCache = new Map<
  string,
  {
    readonly markdownFileLinkMetaByHref: Map<string, MarkdownFileLinkMeta>;
    readonly inlineCodeFileLinkMetaByText: Map<string, MarkdownFileLinkMeta>;
    readonly fileLinkParentSuffixByPath: ReadonlyMap<string, string>;
  }
>();

export function resolveFileLinkSources(
  key: string,
  cwd: string | undefined,
  imageBaseDir: string | undefined,
) {
  const cacheKey = `${cwd ?? ""}\u0000${imageBaseDir ?? ""}\u0000${key}`;
  const cached = resolvedFileLinkSourcesCache.get(cacheKey);
  if (cached) {
    resolvedFileLinkSourcesCache.delete(cacheKey);
    resolvedFileLinkSourcesCache.set(cacheKey, cached);
    return cached;
  }
  const [hrefs, spans] = JSON.parse(key) as [string[], string[]];
  const markdownFileLinkMetaByHref = new Map<string, MarkdownFileLinkMeta>();
  for (const href of hrefs) {
    const meta = resolveMarkdownFileLinkMeta(href, cwd, imageBaseDir ?? cwd);
    if (meta) markdownFileLinkMetaByHref.set(href, meta);
  }
  const inlineCodeFileLinkMetaByText = new Map<string, MarkdownFileLinkMeta>();
  for (const span of spans) {
    const meta = resolveInlineCodeFileLinkMeta(span, cwd, imageBaseDir ?? cwd);
    if (meta) inlineCodeFileLinkMetaByText.set(span, meta);
  }
  const fileLinkParentSuffixByPath = buildFileLinkParentSuffixByPath([
    ...[...markdownFileLinkMetaByHref.values()].map((meta) => meta.filePath),
    ...[...inlineCodeFileLinkMetaByText.values()].map((meta) => meta.filePath),
  ]);
  const resolved = {
    markdownFileLinkMetaByHref,
    inlineCodeFileLinkMetaByText,
    fileLinkParentSuffixByPath,
  };
  resolvedFileLinkSourcesCache.set(cacheKey, resolved);
  while (resolvedFileLinkSourcesCache.size > MAX_RESOLVED_FILE_LINK_SOURCES) {
    const oldest = resolvedFileLinkSourcesCache.keys().next().value;
    if (oldest === undefined) break;
    resolvedFileLinkSourcesCache.delete(oldest);
  }
  return resolved;
}

export function detectFallbackAppearance(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  if (
    document.documentElement.classList.contains("dark") ||
    document.querySelector('[data-exodus-shell][data-exodus-theme="dark"]')
  ) {
    return "dark";
  }
  return "light";
}
