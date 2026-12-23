import type {
  RichArtifactProps,
  RichUiNode,
  RichUiPersistedNode,
  RichViewRecord,
} from "@exodus/contracts/content";
import { turnDiffSections } from "@exodus/client-runtime/execution";
import type { PersonaDocumentView } from "@exodus/contracts/bot";
import type { ExecutionFileChangeDetail } from "@exodus/contracts/execution";
import type { ThreadTurnDiff } from "@exodus/contracts/workspace";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  type BotId,
  type ConversationId,
  type PiModelSelection,
  type ProjectId,
  type ProviderInstanceId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import type { WorkItemProjection } from "@exodus/contracts/work";

import type { DiffSurfaceFile } from "~/domains/git/diff-surface/diffSurfaceTypes";
import { buildComposerModelUpdateEnvelope } from "~/domains/interaction/composer/composerSendState";
import type { MainComposerTargetBinding } from "~/domains/interaction/composer/composerTypes";
import type { MobileArtifactItem, MobileDiffFile, MobileWorkspaceViewData } from "./mobileState";

export type MobileDiffLine = MobileDiffFile["lines"][number];
export type MobileEffortLevel = MobileWorkspaceViewData["reasoningEffort"];

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const DIFF_GIT_HEADER_RE = /^diff --git /m;
const DIFF_GIT_PATHS_RE = /^diff --git a\/.+? b\/(.+)$/;

/** Splits a raw multi-file git diff string into per-file patches keyed by new path. */
function splitRawDiffByFilePatch(rawDiff: string): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  if (rawDiff.trim().length === 0) return result;
  for (const chunk of rawDiff.split(DIFF_GIT_HEADER_RE)) {
    if (chunk.trim().length === 0) continue;
    const section = `diff --git ${chunk}`;
    const firstLine = section.split(/\r?\n/, 1)[0] ?? "";
    const match = DIFF_GIT_PATHS_RE.exec(firstLine);
    const filePath = match?.[1]?.trim();
    if (filePath && !result.has(filePath)) {
      result.set(filePath, section);
    }
  }
  return result;
}

/** Projects a ThreadTurnDiff snapshot (including multi-repo turn diffs) directly into MobileDiffFile cards. */
export function projectTurnDiffSnapshotToMobileDiffFiles(
  turnDiff: typeof ThreadTurnDiff.Type | null | undefined,
  rootName: string,
): readonly MobileDiffFile[] {
  if (!turnDiff) return [];
  const files: MobileDiffFile[] = [];
  for (const section of turnDiffSections(turnDiff, rootName)) {
    const split = splitRawDiffByFilePatch(section.diff);
    for (const [filePath, patch] of split.entries()) {
      const parsed = parseUnifiedDiffPatch(patch);
      files.push({
        path: section.relativePath ? `${section.relativePath}/${filePath}` : filePath,
        additions: parsed.additions,
        deletions: parsed.deletions,
        lines: parsed.lines,
      });
    }
  }
  return files;
}

/** Parses an about_me PersonaDocumentView (JSON or plain text) into displayName/handle. */
export function parseMobileAboutMeDocument(
  document: PersonaDocumentView | null | undefined,
  defaultDisplayName: string,
): { readonly displayName: string; readonly handle: string } {
  const raw = (document?.content ?? "").trim();
  if (!raw.startsWith("{")) {
    return { displayName: defaultDisplayName, handle: "@local" };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const displayName =
        typeof rec.displayName === "string" && rec.displayName.trim()
          ? rec.displayName.trim()
          : defaultDisplayName;
      const handle =
        typeof rec.handle === "string" && rec.handle.trim() ? rec.handle.trim() : "@local";
      return { displayName, handle };
    }
  } catch {
    // Plain text or malformed JSON falls back to defaultDisplayName
  }
  return { displayName: defaultDisplayName, handle: "@local" };
}

export interface MobileFileChangeTurnItem {
  readonly type: "file_change";
  readonly fileName: string;
  readonly title?: string | null | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly diffStr?: string | undefined;
  readonly oldStr?: string | undefined;
  readonly newStr?: string | undefined;
  readonly changes?: ReadonlyArray<ExecutionFileChangeDetail> | undefined;
}

export interface MobileProposedPlanTurnItem {
  readonly type: "proposed_plan";
  readonly planId: string;
  readonly title?: string | null | undefined;
  readonly markdown: string;
}

export type MobileTurnItemInput =
  | MobileFileChangeTurnItem
  | MobileProposedPlanTurnItem
  | { readonly type: string };

function isFileChangeTurnItem(item: MobileTurnItemInput): item is MobileFileChangeTurnItem {
  return item.type === "file_change" && "fileName" in item && typeof item.fileName === "string";
}

function isProposedPlanTurnItem(item: MobileTurnItemInput): item is MobileProposedPlanTurnItem {
  return item.type === "proposed_plan" && "markdown" in item && typeof item.markdown === "string";
}

export interface OptimisticUserMessage {
  readonly id: string;
  readonly text: string;
  readonly baseServerUserCount: number;
}

/** Parses a unified diff string (single file patch or hunk body) into MobileDiffLine entries. */
export function parseUnifiedDiffPatch(patch: string): {
  readonly lines: readonly MobileDiffLine[];
  readonly additions: number;
  readonly deletions: number;
} {
  const lines: MobileDiffLine[] = [];
  let additions = 0;
  let deletions = 0;
  let oldLn = 1;
  let newLn = 1;
  let sawHunk = false;

  for (const rawLine of patch.split(/\r?\n/)) {
    if (
      rawLine.startsWith("diff --git ") ||
      rawLine.startsWith("index ") ||
      rawLine.startsWith("--- ") ||
      rawLine.startsWith("+++ ") ||
      rawLine.startsWith("new file mode ") ||
      rawLine.startsWith("deleted file mode ") ||
      rawLine.startsWith("rename from ") ||
      rawLine.startsWith("rename to ") ||
      rawLine.startsWith("\\ No newline")
    ) {
      continue;
    }

    const hunk = HUNK_HEADER_RE.exec(rawLine);
    if (hunk) {
      oldLn = Number(hunk[1] ?? "1");
      newLn = Number(hunk[2] ?? "1");
      sawHunk = true;
      continue;
    }

    if (rawLine.startsWith("+")) {
      additions += 1;
      lines.push({ ln: newLn, kind: "add", text: `+ ${rawLine.slice(1)}` });
      newLn += 1;
    } else if (rawLine.startsWith("-")) {
      deletions += 1;
      lines.push({ ln: oldLn, kind: "del", text: `- ${rawLine.slice(1)}` });
      oldLn += 1;
    } else if (rawLine.startsWith(" ")) {
      lines.push({ ln: newLn, kind: "ctx", text: rawLine.slice(1) });
      oldLn += 1;
      newLn += 1;
    } else if (!sawHunk && rawLine.length > 0) {
      lines.push({ ln: newLn, kind: "ctx", text: rawLine });
      oldLn += 1;
      newLn += 1;
    }
  }

  return { lines, additions, deletions };
}

function buildDiffLinesFromOldNew(
  oldStr: string | undefined,
  newStr: string | undefined,
): {
  readonly lines: readonly MobileDiffLine[];
  readonly additions: number;
  readonly deletions: number;
} {
  const lines: MobileDiffLine[] = [];
  let additions = 0;
  let deletions = 0;

  if (oldStr && oldStr.length > 0) {
    const oldLines = oldStr.split(/\r?\n/);
    for (let i = 0; i < oldLines.length; i += 1) {
      deletions += 1;
      lines.push({ ln: i + 1, kind: "del", text: `- ${oldLines[i] ?? ""}` });
    }
  }

  if (newStr && newStr.length > 0) {
    const newLines = newStr.split(/\r?\n/);
    for (let i = 0; i < newLines.length; i += 1) {
      additions += 1;
      lines.push({ ln: i + 1, kind: "add", text: `+ ${newLines[i] ?? ""}` });
    }
  }

  return { lines, additions, deletions };
}

/** Projects execution turn `file_change` items into independent per-file MobileDiffFile cards. */
export function projectTurnItemsToDiffFiles(
  turnItems: ReadonlyArray<MobileTurnItemInput>,
): readonly MobileDiffFile[] {
  const byPath = new Map<string, MobileDiffFile>();

  for (const item of turnItems) {
    if (!isFileChangeTurnItem(item)) continue;

    if (item.diffStr && item.diffStr.trim().length > 0) {
      if (DIFF_GIT_HEADER_RE.test(item.diffStr)) {
        const split = splitRawDiffByFilePatch(item.diffStr);
        if (split.size > 0) {
          for (const [filePath, patch] of split.entries()) {
            const parsed = parseUnifiedDiffPatch(patch);
            byPath.set(filePath, {
              path: filePath,
              additions: parsed.additions,
              deletions: parsed.deletions,
              lines: parsed.lines,
            });
          }
          continue;
        }
      }
      const parsed = parseUnifiedDiffPatch(item.diffStr);
      byPath.set(item.fileName, {
        path: item.fileName,
        additions: item.additions ?? parsed.additions,
        deletions: item.deletions ?? parsed.deletions,
        lines: parsed.lines,
      });
      continue;
    }

    if (item.oldStr !== undefined || item.newStr !== undefined) {
      const parsed = buildDiffLinesFromOldNew(item.oldStr, item.newStr);
      byPath.set(item.fileName, {
        path: item.fileName,
        additions: item.additions ?? parsed.additions,
        deletions: item.deletions ?? parsed.deletions,
        lines: parsed.lines,
      });
      continue;
    }

    if (item.changes && item.changes.length > 0) {
      for (const change of item.changes) {
        const summaryText = change.oldPath
          ? `${change.operation}: ${change.oldPath} -> ${change.path}`
          : `${change.operation}: ${change.path}`;
        byPath.set(change.path, {
          path: change.path,
          additions: item.additions ?? 0,
          deletions: item.deletions ?? 0,
          lines: [{ ln: 1, kind: "ctx", text: summaryText }],
        });
      }
      continue;
    }

    byPath.set(item.fileName, {
      path: item.fileName,
      additions: item.additions ?? 0,
      deletions: item.deletions ?? 0,
      lines: [],
    });
  }

  return Array.from(byPath.values());
}

/** Converts DiffSurfaceFile entries (from mapTurnDiffToDiffFiles / mapReviewSourceToDiffFiles) into MobileDiffFile cards. */
export function mapDiffSurfaceFilesToMobileDiffFiles(
  files: ReadonlyArray<DiffSurfaceFile>,
): readonly MobileDiffFile[] {
  return files.map((file) => {
    const parsed = file.patch ? parseUnifiedDiffPatch(file.patch) : null;
    return {
      path: file.path,
      additions: file.additions,
      deletions: file.deletions,
      lines: parsed?.lines ?? [],
    };
  });
}

/** Merges primary turn-diff files with turn-item file_change entries without duplicating paths. */
export function mergeMobileDiffFiles(
  primary: ReadonlyArray<MobileDiffFile>,
  secondary: ReadonlyArray<MobileDiffFile>,
): readonly MobileDiffFile[] {
  const byPath = new Map<string, MobileDiffFile>();
  for (const file of secondary) {
    byPath.set(file.path, file);
  }
  for (const file of primary) {
    const existing = byPath.get(file.path);
    if (!existing || file.lines.length >= existing.lines.length) {
      byPath.set(file.path, file);
    }
  }
  return Array.from(byPath.values());
}

function walkRichNodesForArtifacts(nodes: ReadonlyArray<unknown>, out: RichArtifactProps[]): void {
  for (const node of nodes) {
    if (!Array.isArray(node) || node.length < 2) continue;
    const tag = node[0];
    const props = node[1];
    if (tag === "artifact" && props && typeof props === "object") {
      out.push(props as RichArtifactProps);
      continue;
    }
    if (node.length > 2) {
      walkRichNodesForArtifacts(node.slice(2), out);
    }
  }
}

/** Extracts all RichArtifactProps tuples from persisted or replayed RichUiNode trees. */
export function extractRichArtifactProps(
  nodes: ReadonlyArray<RichUiNode | RichUiPersistedNode>,
): readonly RichArtifactProps[] {
  const collected: RichArtifactProps[] = [];
  walkRichNodesForArtifacts(nodes, collected);
  return collected;
}

function parseMarkdownPreview(
  markdown: string,
  fallbackTitle: string,
): {
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly bullets: readonly string[];
} {
  const rawLines = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  let heading = fallbackTitle;
  const paragraphs: string[] = [];
  const bullets: string[] = [];

  for (const line of rawLines) {
    if (line.startsWith("#")) {
      const stripped = line.replace(/^#+\s*/, "").trim();
      if (stripped && heading === fallbackTitle) {
        heading = stripped;
        continue;
      }
    }
    if (/^[-*•]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      bullets.push(line.replace(/^(?:[-*•]|\d+\.)\s+/, "").trim());
    } else if (paragraphs.length < 3) {
      paragraphs.push(line);
    }
  }

  return {
    heading,
    paragraphs,
    bullets: bullets.slice(0, 8),
  };
}

function basenameOfPath(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

/** Projects real thread artifacts from RichArtifactNode views, proposed_plan items, work items, and file_change previews. */
export function projectMobileArtifacts(input: {
  readonly turnItems: ReadonlyArray<MobileTurnItemInput>;
  readonly richViews: ReadonlyArray<Pick<RichViewRecord, "viewId" | "title" | "nodes">>;
  readonly workItems: ReadonlyArray<Pick<WorkItemProjection, "workItemId" | "goal" | "artifacts">>;
}): readonly MobileArtifactItem[] {
  const result: MobileArtifactItem[] = [];
  const seenIds = new Set<string>();

  const pushUnique = (item: MobileArtifactItem) => {
    if (seenIds.has(item.id)) return;
    seenIds.add(item.id);
    result.push(item);
  };

  for (const view of input.richViews) {
    const artifactNodes = extractRichArtifactProps(view.nodes);
    for (const node of artifactNodes) {
      const title =
        node.title ??
        (node.metadata?.filename ? basenameOfPath(node.metadata.filename) : null) ??
        view.title ??
        node.sourceRef.sourceId;
      const bullets: string[] = [];
      if (node.metadata?.filename) bullets.push(node.metadata.filename);
      if (node.metadata?.mimeType) bullets.push(node.metadata.mimeType);
      const summary = node.summary ?? node.metadata?.filename ?? "";
      pushUnique({
        id: `rich:${view.viewId}:${node.id}`,
        title,
        heading: node.title ?? title,
        paragraphs: summary ? [summary] : [],
        bullets,
        isDiffCapable: node.previewMode === "diff",
      });
    }
  }

  for (const item of input.turnItems) {
    if (isProposedPlanTurnItem(item) && item.markdown.trim().length > 0) {
      const parsed = parseMarkdownPreview(item.markdown, item.title ?? item.planId);
      pushUnique({
        id: `plan:${item.planId}`,
        title: item.title ?? parsed.heading,
        heading: parsed.heading,
        paragraphs: parsed.paragraphs,
        bullets: parsed.bullets,
        isDiffCapable: false,
      });
    }
  }

  for (const workItem of input.workItems) {
    for (const ref of workItem.artifacts) {
      const label = workItem.goal.trim() || ref.sourceId;
      pushUnique({
        id: `work-artifact:${workItem.workItemId}:${ref.sourceId}`,
        title: label,
        heading: label,
        paragraphs: [],
        bullets: [`${ref.sourceId} (rev ${ref.revision})`],
        isDiffCapable: false,
      });
    }
  }

  for (const item of input.turnItems) {
    if (!isFileChangeTurnItem(item)) continue;
    const isMarkdown = /\.(md|mdx|txt)$/i.test(item.fileName);
    const title = basenameOfPath(item.fileName);
    if (item.newStr && item.newStr.trim().length > 0 && isMarkdown) {
      const parsed = parseMarkdownPreview(item.newStr, title);
      pushUnique({
        id: `file:${item.fileName}`,
        title,
        heading: parsed.heading,
        paragraphs: parsed.paragraphs,
        bullets: parsed.bullets,
        isDiffCapable: Boolean(item.diffStr),
      });
    } else if (item.diffStr || item.newStr) {
      pushUnique({
        id: `file:${item.fileName}`,
        title,
        heading: item.fileName,
        paragraphs: [`+${item.additions ?? 0} -${item.deletions ?? 0}`],
        bullets: (item.changes ?? []).map((c) => `${c.operation}: ${c.path}`),
        isDiffCapable: true,
      });
    }
  }

  return result;
}

/** Maps a persisted PiModelSelection.effort string into MobileEffortLevel. */
export function resolveMobileEffortFromSelection(
  effort: string | null | undefined,
): MobileEffortLevel {
  if (effort === null || effort === "off" || effort === "none") return "off";
  if (effort === "low" || effort === "minimal") return "low";
  if (effort === "high" || effort === "max" || effort === "xhigh") return "high";
  return "medium";
}

/** Builds the real composer model/effort update command envelope via buildComposerModelUpdateEnvelope. */
export function buildMobileModelUpdateEnvelope(input: {
  readonly botId: BotId;
  readonly botVersion: number | null;
  readonly conversationId: ConversationId;
  readonly targetLabel: string;
  readonly projectName: string | null;
  readonly projectId: ProjectId | null;
  readonly providerId: ProviderInstanceId;
  readonly modelId: string;
  readonly effort: MobileEffortLevel;
  readonly requestId: string;
}): CommandEnvelope | null {
  const target: MainComposerTargetBinding = {
    kind: "main",
    conversationId: input.conversationId,
    botId: input.botId,
    targetLabel: input.targetLabel,
    projectName: input.projectName,
    projectId: input.projectId,
    botVersion: input.botVersion,
    expectedVersion: input.botVersion,
  };
  const selection: PiModelSelection = {
    instanceId: input.providerId,
    model: input.modelId,
    effort: input.effort === "off" ? null : input.effort,
  };
  return buildComposerModelUpdateEnvelope(target, selection, RequestId.make(input.requestId));
}

/** Derives 1-2 character avatar initials from a display name (supports Latin and CJK). */
export function deriveUserInitials(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) return "EX";
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const first = Array.from(words[0] ?? "")[0] ?? "";
    const second = Array.from(words[1] ?? "")[0] ?? "";
    return `${first}${second}`.toUpperCase();
  }
  const chars = Array.from(trimmed);
  if (chars.length <= 2) return trimmed.toUpperCase();
  return `${chars[0] ?? ""}${chars[1] ?? ""}`.toUpperCase();
}

/**
 * Filters optimistic locally-sent user messages against server-echoed messages so messages
 * never appear twice once echoed back from the server, while still allowing repeated sends.
 */
export function reconcileOptimisticMessages(
  serverMessages: ReadonlyArray<{ readonly role: string; readonly text: string }>,
  optimisticMessages: ReadonlyArray<OptimisticUserMessage>,
): readonly OptimisticUserMessage[] {
  if (optimisticMessages.length === 0) return [];
  const serverUserTexts = serverMessages
    .filter((msg) => msg.role === "user")
    .map((msg) => msg.text.trim());

  const consumedIndices = new Set<number>();
  const pending: OptimisticUserMessage[] = [];

  for (const local of optimisticMessages) {
    const needle = local.text.trim();
    let matchedIndex = -1;
    const startIdx = Math.min(local.baseServerUserCount, serverUserTexts.length);
    for (let i = startIdx; i < serverUserTexts.length; i += 1) {
      if (!consumedIndices.has(i) && serverUserTexts[i] === needle) {
        matchedIndex = i;
        break;
      }
    }
    if (matchedIndex >= 0) {
      consumedIndices.add(matchedIndex);
    } else {
      pending.push(local);
    }
  }

  return pending;
}
