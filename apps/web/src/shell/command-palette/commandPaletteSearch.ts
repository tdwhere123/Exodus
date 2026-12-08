import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
  type RankedSearchResult,
} from "@exodus/shared/searchRanking";

import { m, type MessageResolver } from "~/i18n/messages";
import {
  buildCommandPaletteEntries,
  executeCommandPaletteEntry,
  resolveNextExodusTheme,
} from "./commandPaletteEntries";
import {
  COMMAND_PALETTE_GROUP_ORDER,
  type CommandPaletteDataSource,
  type CommandPaletteEntry,
  type CommandPaletteGroupId,
  type CommandPaletteRankedEntry,
  type CommandPaletteSearchGroup,
  type CommandPaletteSearchResult,
} from "./commandPaletteTypes";

export { buildCommandPaletteEntries, executeCommandPaletteEntry, resolveNextExodusTheme };

const TITLE_BOUNDARY_MARKERS = [" ", "-", "_", "/", ".", ":"] as const;

export interface CommandPaletteKeyboardEventLike {
  readonly key: string;
  readonly metaKey?: boolean | undefined;
  readonly ctrlKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly shiftKey?: boolean | undefined;
  readonly repeat?: boolean | undefined;
  readonly defaultPrevented?: boolean | undefined;
  readonly isComposing?: boolean | undefined;
  readonly keyCode?: number | undefined;
  readonly which?: number | undefined;
  readonly nativeEvent?:
    | {
        readonly isComposing?: boolean | undefined;
        readonly keyCode?: number | undefined;
        readonly which?: number | undefined;
      }
    | undefined;
}

function isImeComposing(event: CommandPaletteKeyboardEventLike): boolean {
  return (
    event.isComposing === true ||
    event.keyCode === 229 ||
    event.which === 229 ||
    event.nativeEvent?.isComposing === true ||
    event.nativeEvent?.keyCode === 229 ||
    event.nativeEvent?.which === 229
  );
}

/**
 * Matches Cmd+K / Ctrl+K while ignoring IME composition, extra modifiers, and key repeats.
 */
export function isCommandPaletteToggleShortcut(event: CommandPaletteKeyboardEventLike): boolean {
  if (event.defaultPrevented || event.repeat || isImeComposing(event)) return false;
  if (event.altKey || event.shiftKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  return event.key.toLowerCase() === "k";
}

function normalizeMatchText(value: string): string {
  return value.normalize("NFC").trim().toLowerCase();
}

function scoreSingleTokenAgainstEntry(entry: CommandPaletteEntry, token: string): number | null {
  let bestScore = scoreQueryMatch({
    value: normalizeMatchText(entry.title),
    query: token,
    exactBase: 0,
    prefixBase: 100,
    boundaryBase: 250,
    includesBase: 400,
    fuzzyBase: 1_200,
    boundaryMarkers: TITLE_BOUNDARY_MARKERS,
  });

  for (const keyword of entry.keywords) {
    const keywordScore = scoreQueryMatch({
      value: normalizeMatchText(keyword),
      query: token,
      exactBase: 500,
      prefixBase: 650,
      boundaryBase: 800,
      includesBase: 950,
      fuzzyBase: 1_800,
      boundaryMarkers: TITLE_BOUNDARY_MARKERS,
    });
    if (keywordScore !== null && (bestScore === null || keywordScore < bestScore)) {
      bestScore = keywordScore;
    }
  }

  if (entry.subtitle) {
    const subtitleScore = scoreQueryMatch({
      value: normalizeMatchText(entry.subtitle),
      query: token,
      exactBase: 1_400,
      prefixBase: 1_550,
      boundaryBase: 1_700,
      includesBase: 1_850,
      boundaryMarkers: TITLE_BOUNDARY_MARKERS,
    });
    if (subtitleScore !== null && (bestScore === null || subtitleScore < bestScore)) {
      bestScore = subtitleScore;
    }
  }

  return bestScore;
}

function scoreCommandPaletteEntry(
  entry: CommandPaletteEntry,
  normalizedQuery: string,
): number | null {
  if (!normalizedQuery) return 0;

  const directScore = scoreSingleTokenAgainstEntry(entry, normalizedQuery);
  if (directScore !== null) return directScore;

  const tokens = normalizedQuery.split(/\s+/u).filter(Boolean);
  if (tokens.length < 2) return null;

  let combined = 2_400;
  for (const token of tokens) {
    const tokenScore = scoreSingleTokenAgainstEntry(entry, token);
    if (tokenScore === null) return null;
    combined += tokenScore;
  }
  return combined;
}

export function searchCommandPalette(
  input: CommandPaletteDataSource | readonly CommandPaletteEntry[],
  query: string,
  options?: {
    readonly translate?: MessageResolver | undefined;
    readonly limit?: number | undefined;
  },
): CommandPaletteSearchResult {
  const allEntries = Array.isArray(input)
    ? input
    : buildCommandPaletteEntries(input as CommandPaletteDataSource, options?.translate ?? m);
  const normalizedQuery = normalizeSearchQuery(query).normalize("NFC");
  const limit = options?.limit ?? Number.POSITIVE_INFINITY;

  const groupBuckets = new Map<CommandPaletteGroupId, CommandPaletteRankedEntry[]>();
  for (const groupId of COMMAND_PALETTE_GROUP_ORDER) {
    groupBuckets.set(groupId, []);
  }

  const rankedGlobal: Array<RankedSearchResult<CommandPaletteRankedEntry>> = [];

  for (let index = 0; index < allEntries.length; index += 1) {
    const entry = allEntries[index]!;
    if (entry.action.kind === "open-view" && entry.disabled) {
      continue;
    }
    if (!normalizedQuery && entry.action.kind === "open-settings" && entry.action.row) continue;
    const score = scoreCommandPaletteEntry(entry, normalizedQuery);
    if (score === null) continue;

    const rankedItem: CommandPaletteRankedEntry = { entry, score };
    const tieBreaker = `${String(COMMAND_PALETTE_GROUP_ORDER.indexOf(entry.group)).padStart(2, "0")}\u0000${String(index).padStart(6, "0")}\u0000${entry.id}`;
    insertRankedSearchResult(rankedGlobal, { item: rankedItem, score, tieBreaker }, limit);
  }

  for (const candidate of rankedGlobal) {
    groupBuckets.get(candidate.item.entry.group)?.push(candidate.item);
  }

  const groups: CommandPaletteSearchGroup[] = [];
  const entries: CommandPaletteEntry[] = [];

  for (const groupId of COMMAND_PALETTE_GROUP_ORDER) {
    const bucket = groupBuckets.get(groupId) ?? [];
    if (bucket.length === 0) continue;
    if (normalizedQuery.length > 0) {
      bucket.sort((left, right) => left.score - right.score);
    }
    const groupEntries = bucket.map((item) => item.entry);
    groups.push({ id: groupId, entries: groupEntries });
    entries.push(...groupEntries);
  }

  return {
    query,
    groups,
    entries,
    rankedEntries: rankedGlobal.map((candidate) => candidate.item),
    totalCount: entries.length,
  };
}
