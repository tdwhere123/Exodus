import type { ComposerPathSearchEntry } from "@exodus/client-runtime/conversation";
import type { MentionContextRecord, OrchestrationMessageContext } from "@exodus/contracts/content";
import type { RoomMention } from "@exodus/contracts/conversation";
import type { Bot, BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@exodus/shared/composerContextReferences";
import { fileDisplayName } from "@exodus/shared/path";
import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
  type RankedSearchResult,
} from "@exodus/shared/searchRanking";

import { collectComposerPromptInlineTokens } from "./composerPromptTokens";
export { serializeBotMention } from "./botMention";

const DEFAULT_FILE_MENTION_LIMIT = 50;
const MAX_MENTION_PATH_LENGTH = 2_048;
const BOT_BOUNDARY_MARKERS = [" ", "-", "_", "/", ":"] as const;
const FILE_BASENAME_BOUNDARY_MARKERS = [" ", "-", "_", "."] as const;
const FILE_PATH_BOUNDARY_MARKERS = ["/", " ", "-", "_", "."] as const;

export interface BotMentionSource {
  readonly botId: BotId;
  readonly name: string;
  readonly avatar?: string | null | undefined;
  readonly lifecycle: Bot["lifecycle"];
  readonly isMain: boolean;
}

export interface BotMentionCandidate {
  readonly kind: "bot";
  readonly botId: BotId;
  readonly name: string;
  readonly avatar: string | null;
  readonly isMain: boolean;
}

export type FileMentionSource = string | ComposerPathSearchEntry;

export interface FileMentionCandidate {
  readonly kind: "file";
  readonly path: string;
  readonly name: string;
  readonly directory: string;
  readonly pathKind: "file" | "directory";
}

export interface FileMentionFilterOptions {
  readonly limit?: number | undefined;
  readonly projectId?: ProjectId | string | null | undefined;
}

export type UnifiedMentionCandidate = BotMentionCandidate | FileMentionCandidate;

export interface BuildUnifiedMentionCandidatesInput {
  readonly bots: ReadonlyArray<BotMentionSource>;
  readonly paths?: ReadonlyArray<FileMentionSource> | null | undefined;
  readonly projectId: ProjectId | string | null | undefined;
  readonly query: string;
  readonly botLimit?: number | undefined;
  readonly fileLimit?: number | undefined;
  readonly limit?: number | undefined;
}

export interface ImeKeyboardEventLike {
  readonly isComposing?: boolean | undefined;
  readonly keyCode?: number | undefined;
  readonly which?: number | undefined;
  readonly key?: string | undefined;
  readonly nativeEvent?:
    | {
        readonly isComposing?: boolean | undefined;
        readonly keyCode?: number | undefined;
        readonly which?: number | undefined;
      }
    | undefined;
}

export interface ExtractedStructuredMentions {
  readonly plainText: string;
  readonly mentionedBotIds: ReadonlyArray<BotId>;
  readonly filePaths: ReadonlyArray<string>;
  readonly roomMentions: ReadonlyArray<RoomMention>;
  readonly messageContext: OrchestrationMessageContext | undefined;
}

function hasBoundProjectId(projectId: ProjectId | string | null | undefined): boolean {
  return typeof projectId === "string" && projectId.trim().length > 0;
}

function normalizeForMatch(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

function minNullableScore(left: number | null, right: number | null): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return Math.min(left, right);
}

function scoreBotCandidate(bot: BotMentionSource, normalizedQuery: string): number | null {
  if (normalizedQuery.length === 0) return 0;
  const nameScore = scoreQueryMatch({
    value: normalizeForMatch(bot.name),
    query: normalizedQuery,
    exactBase: 0,
    prefixBase: 1_000,
    boundaryBase: 2_000,
    includesBase: 3_000,
    boundaryMarkers: BOT_BOUNDARY_MARKERS,
  });
  const idScore = scoreQueryMatch({
    value: normalizeForMatch(bot.botId),
    query: normalizedQuery,
    exactBase: 500,
    prefixBase: 1_500,
    boundaryBase: 2_500,
    includesBase: 3_500,
    boundaryMarkers: BOT_BOUNDARY_MARKERS,
  });
  return minNullableScore(nameScore, idScore);
}

export function filterBotMentionCandidates(
  bots: ReadonlyArray<BotMentionSource>,
  query: string,
): ReadonlyArray<BotMentionCandidate> {
  const normalizedQuery = normalizeSearchQuery(query.normalize("NFC"));
  const matched: Array<{
    readonly candidate: BotMentionCandidate;
    readonly score: number;
    readonly index: number;
  }> = [];

  for (const [index, bot] of bots.entries()) {
    if (bot.lifecycle !== "active") continue;
    const score = scoreBotCandidate(bot, normalizedQuery);
    if (score === null) continue;
    matched.push({
      candidate: {
        kind: "bot",
        botId: bot.botId,
        name: bot.name,
        avatar: bot.avatar ?? null,
        isMain: bot.isMain,
      },
      score,
      index,
    });
  }

  matched.sort((left, right) => {
    if (left.candidate.isMain !== right.candidate.isMain) {
      return left.candidate.isMain ? -1 : 1;
    }
    if (left.score !== right.score) {
      return left.score - right.score;
    }
    return left.index - right.index;
  });

  return matched.map((entry) => entry.candidate);
}

function toFileMentionCandidate(source: FileMentionSource): FileMentionCandidate | null {
  const rawPath = (typeof source === "string" ? source : source.path).trim();
  if (!rawPath) return null;
  const normalizedPath = rawPath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!normalizedPath) return null;
  const lastSlash = normalizedPath.lastIndexOf("/");
  const directory = lastSlash > 0 ? normalizedPath.slice(0, lastSlash).normalize("NFC") : "";
  return {
    kind: "file",
    path: rawPath,
    name: fileDisplayName(normalizedPath),
    directory,
    pathKind: typeof source === "string" ? "file" : source.kind,
  };
}

function scoreFileCandidate(candidate: FileMentionCandidate, cleanQuery: string): number | null {
  const normalizedPath = candidate.path.replaceAll("\\", "/").replace(/^\.\//, "");
  const lowerPath = normalizeForMatch(normalizedPath);
  if (cleanQuery.includes("/")) {
    return scoreQueryMatch({
      value: lowerPath,
      query: cleanQuery,
      exactBase: 0,
      prefixBase: 1_000,
      boundaryBase: 2_000,
      includesBase: 3_000,
      fuzzyBase: 5_000,
      boundaryMarkers: FILE_PATH_BOUNDARY_MARKERS,
    });
  }
  const lowerName = normalizeForMatch(candidate.name);
  const nameScore = scoreQueryMatch({
    value: lowerName,
    query: cleanQuery,
    exactBase: 0,
    prefixBase: 1_000,
    boundaryBase: 2_000,
    includesBase: 3_000,
    fuzzyBase: 4_500,
    boundaryMarkers: FILE_BASENAME_BOUNDARY_MARKERS,
  });
  const pathScore = scoreQueryMatch({
    value: lowerPath,
    query: cleanQuery,
    exactBase: 500,
    prefixBase: 1_500,
    boundaryBase: 2_500,
    includesBase: 3_500,
    fuzzyBase: 5_500,
    boundaryMarkers: FILE_PATH_BOUNDARY_MARKERS,
  });
  return minNullableScore(nameScore, pathScore);
}

export function filterFileMentionCandidates(
  paths: ReadonlyArray<FileMentionSource> | null | undefined,
  query: string,
  limitOrOptions?: number | FileMentionFilterOptions,
  projectId?: ProjectId | string | null,
): ReadonlyArray<FileMentionCandidate> {
  if (paths == null) return [];

  const options = typeof limitOrOptions === "number" ? { limit: limitOrOptions } : limitOrOptions;
  if (options && "projectId" in options && !hasBoundProjectId(options.projectId)) {
    return [];
  }
  if (projectId !== undefined && !hasBoundProjectId(projectId)) {
    return [];
  }

  const rawLimit = options?.limit ?? DEFAULT_FILE_MENTION_LIMIT;
  if (!Number.isFinite(rawLimit) || rawLimit <= 0) return [];
  const limit = Math.floor(rawLimit);

  const normalizedQuery = normalizeSearchQuery(query.normalize("NFC"))
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");
  const seenPaths = new Set<string>();

  if (normalizedQuery.length === 0) {
    const candidates: FileMentionCandidate[] = [];
    for (const source of paths) {
      const candidate = toFileMentionCandidate(source);
      if (!candidate) continue;
      const dedupeKey = candidate.path.replaceAll("\\", "/").replace(/^\.\//, "");
      if (seenPaths.has(dedupeKey)) continue;
      seenPaths.add(dedupeKey);
      candidates.push(candidate);
      if (candidates.length >= limit) break;
    }
    return candidates;
  }

  const ranked: Array<RankedSearchResult<FileMentionCandidate>> = [];
  for (const source of paths) {
    const candidate = toFileMentionCandidate(source);
    if (!candidate) continue;
    const dedupeKey = candidate.path.replaceAll("\\", "/").replace(/^\.\//, "");
    if (seenPaths.has(dedupeKey)) continue;
    seenPaths.add(dedupeKey);
    const score = scoreFileCandidate(candidate, normalizedQuery);
    if (score === null) continue;
    insertRankedSearchResult(ranked, { item: candidate, score, tieBreaker: dedupeKey }, limit);
  }

  return ranked.map((entry) => entry.item);
}

export function buildUnifiedMentionCandidates(
  input: BuildUnifiedMentionCandidatesInput,
): ReadonlyArray<UnifiedMentionCandidate> {
  const botCandidates = filterBotMentionCandidates(input.bots, input.query);
  const cappedBots =
    input.botLimit !== undefined && input.botLimit >= 0
      ? botCandidates.slice(0, Math.floor(input.botLimit))
      : botCandidates;

  const fileCandidates = hasBoundProjectId(input.projectId)
    ? filterFileMentionCandidates(input.paths, input.query, {
        limit: input.fileLimit,
        projectId: input.projectId,
      })
    : [];

  const merged: UnifiedMentionCandidate[] = [...cappedBots, ...fileCandidates];
  if (input.limit !== undefined && input.limit >= 0) {
    return merged.slice(0, Math.floor(input.limit));
  }
  return merged;
}

export function shouldSuppressSubmitForIme(
  event: ImeKeyboardEventLike,
  viewComposing = false,
): boolean {
  if (viewComposing) return true;
  if (event.isComposing === true || event.nativeEvent?.isComposing === true) return true;
  if (event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return true;
  if (event.which === 229 || event.nativeEvent?.which === 229) return true;
  return event.key === "Process";
}

export function extractStructuredMentions(
  text: string,
  knownBotIds: ReadonlySet<BotId | string> | ReadonlyArray<BotId | string> | "room" = [],
  onBotMention?: (botId: BotId, start: number, end: number) => void,
): ExtractedStructuredMentions {
  if (!text) {
    return {
      plainText: "",
      mentionedBotIds: [],
      filePaths: [],
      roomMentions: [],
      messageContext: undefined,
    };
  }

  const isRoom = knownBotIds === "room";
  const knownBotIdSet = isRoom
    ? null
    : knownBotIds instanceof Set
      ? knownBotIds
      : new Set<string>(knownBotIds);
  // Appending a sentinel space lets trailing file links and `@path` tokens resolve at end-of-message.
  const scanText = /\s$/.test(text) ? text : `${text} `;
  const tokens = collectComposerPromptInlineTokens(scanText).filter(
    (token) => token.end <= text.length,
  );

  const mentionedBotIds: BotId[] = [];
  const seenBotIds = new Set<BotId>();
  const filePaths: string[] = [];
  const seenFilePaths = new Set<string>();
  const roomMentions: RoomMention[] = [];
  const contextRecords: MentionContextRecord[] = [];
  const seenContextIds = new Set<string>();

  let plainText = "";
  let cursor = 0;

  for (const token of tokens) {
    if (token.start < cursor) continue;
    plainText += text.slice(cursor, token.start);

    if (token.type === "bot-mention") {
      const { botId, label } = token;
      if (knownBotIdSet === null || knownBotIdSet.has(botId)) {
        onBotMention?.(botId, token.start, token.end);
        if (!seenBotIds.has(botId)) {
          seenBotIds.add(botId);
          mentionedBotIds.push(botId);
          roomMentions.push({ kind: "bot", botId, label });
        }
        plainText += `@${label}`;
      } else {
        plainText += token.source;
      }
      cursor = token.end;
      continue;
    }

    if (token.type === "mention" && (!isRoom || token.source.startsWith("["))) {
      const path = token.value.trim();
      if (path.length > 0 && path.length <= MAX_MENTION_PATH_LENGTH) {
        const displayName = fileDisplayName(path);
        const label = displayName.trim().length > 0 ? displayName : path;
        if (!seenFilePaths.has(path)) {
          seenFilePaths.add(path);
          filePaths.push(path);
          roomMentions.push({ kind: "resource", resourceKind: "file", path, label });
          const contextId = toKindScopedComposerContextId("mention", path);
          if (!seenContextIds.has(contextId)) {
            seenContextIds.add(contextId);
            contextRecords.push({
              version: 1,
              kind: "mention",
              contextId,
              label: sanitizeComposerContextLabel(label, "mention"),
              path,
            });
          }
        }
        plainText += token.source.startsWith("[") ? label : token.source;
      } else {
        plainText += token.source;
      }
      cursor = token.end;
      continue;
    }

    plainText += text.slice(token.start, token.end);
    cursor = token.end;
  }

  plainText += text.slice(cursor);

  return {
    plainText,
    mentionedBotIds,
    filePaths,
    roomMentions,
    messageContext: contextRecords.length > 0 ? { version: 1, records: contextRecords } : undefined,
  };
}
