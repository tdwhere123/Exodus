import { collectComposerModelMentions } from "@exodus/client-runtime/conversation";
import type { AtomCommand } from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentAuthorizationError } from "@exodus/contracts/access";
import type { ChatAttachment, OrchestrationMessageContext } from "@exodus/contracts/content";
import type {
  ModelSelection,
  OrchestrationV2CreationSource,
  OrchestrationV2Run,
  OrchestrationV2RunStatus,
  OrchestrationV2ShellSnapshot,
  ProviderInteractionMode,
  RuntimeMode,
} from "@exodus/contracts/execution";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type {
  CommandId,
  EnvironmentId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { assistantCitationsToPlainText } from "@exodus/shared/assistantCitations";
import { replaceComposerContextReferences } from "@exodus/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@exodus/shared/composerInlineTokens";
import { latestExecutedRun } from "@exodus/shared/orchestrationV2ThreadError";
import { truncate } from "@exodus/shared/String";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../i18n/messages";
import type { UploadedMobileAttachment } from "../lib/attachmentUpload";

export interface StartThreadTurnInput {
  readonly commandId?: CommandId;
  readonly threadId: ThreadId;
  readonly message: {
    readonly messageId?: string;
    readonly role?: string;
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment | UploadedMobileAttachment>;
    readonly context?: OrchestrationMessageContext;
    readonly [key: string]: unknown;
  };
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly creationSource?: OrchestrationV2CreationSource;
  readonly createdAt?: string;
  readonly [key: string]: unknown;
}

export interface SetThreadRuntimeModeInput {
  readonly threadId: ThreadId;
  readonly runtimeMode: RuntimeMode;
  readonly [key: string]: unknown;
}

export interface SetThreadInteractionModeInput {
  readonly threadId: ThreadId;
  readonly interactionMode: ProviderInteractionMode;
  readonly [key: string]: unknown;
}

export interface ResumeThreadQueueInput {
  readonly threadId: ThreadId;
  readonly expectedPauseVersion?: number;
  readonly [key: string]: unknown;
}

export type ThreadActivityStatus = "working" | "approval" | "input" | "idle";

export interface ThreadActivitySnapshot {
  readonly status: ThreadActivityStatus;
  readonly requestId: string | null;
  readonly runId: RunId | null;
  readonly runStatus: OrchestrationV2RunStatus | null;
}

export interface ThreadAnnouncementMemory {
  readonly snapshot: ThreadActivitySnapshot;
  readonly turnRunId: RunId | "unknown" | null;
  readonly settledRunId: RunId | null;
  readonly idleRunId: RunId | null;
}

const ACTIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2RunStatus | null> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

const STARTING_RUN_STATUSES: ReadonlySet<OrchestrationV2RunStatus | null> = new Set([
  "queued",
  "preparing",
  "starting",
]);

function runOutcomeText(
  status: OrchestrationV2RunStatus | null,
  resolve: MessageResolver = m,
): string | null {
  switch (status) {
    case "completed":
      return resolve(msg("Done"));
    case "failed":
      return resolve(msg("Failed"));
    case "interrupted":
    case "cancelled":
      return resolve(msg("Stopped"));
    default:
      return null;
  }
}

export function isDetailBehindShell(
  detailRun: { readonly runId: RunId; readonly status: OrchestrationV2RunStatus } | null,
  shellRun: { readonly runId: RunId; readonly status: OrchestrationV2RunStatus } | null,
) {
  return (
    shellRun !== null &&
    (detailRun?.runId !== shellRun.runId || detailRun.status !== shellRun.status)
  );
}

export function announcedRun(
  activityRun: {
    readonly runId: RunId;
    readonly status: OrchestrationV2RunStatus;
    readonly startedAt: string | null;
  } | null,
  runs: ReadonlyArray<OrchestrationV2Run>,
) {
  if (activityRun?.status !== "cancelled" || activityRun.startedAt !== null) return activityRun;
  const run = latestExecutedRun(runs);
  return run === null ? null : { runId: run.id, status: run.status };
}

export function nextThreadAnnouncement(
  previous: ThreadAnnouncementMemory | null,
  next: ThreadActivitySnapshot,
  resolve: MessageResolver = m,
): { readonly memory: ThreadAnnouncementMemory; readonly announcement: string | null } {
  const idle = next.status === "idle";
  const idleRunId =
    idle && !STARTING_RUN_STATUSES.has(next.runStatus) ? next.runId : (previous?.idleRunId ?? null);
  const newRunId =
    !idle && ACTIVE_RUN_STATUSES.has(next.runStatus) && next.runId !== idleRunId
      ? next.runId
      : null;
  if (previous === null) {
    return {
      memory: {
        snapshot: next,
        turnRunId: idle ? null : (newRunId ?? "unknown"),
        settledRunId: runOutcomeText(next.runStatus) === null ? null : next.runId,
        idleRunId,
      },
      announcement: null,
    };
  }
  const memory = { ...previous, snapshot: next, idleRunId };
  const { turnRunId } = previous;
  if (!idle) {
    const turnStarted =
      turnRunId === null ||
      (newRunId !== null && turnRunId !== "unknown" && newRunId !== turnRunId);
    const nextTurnRunId =
      turnStarted || turnRunId === "unknown" ? (newRunId ?? "unknown") : turnRunId;
    const announcement =
      next.status === "approval"
        ? previous.snapshot.status === "approval" && previous.snapshot.requestId === next.requestId
          ? null
          : resolve(msg("Needs approval"))
        : next.status === "input"
          ? previous.snapshot.status === "input" && previous.snapshot.requestId === next.requestId
            ? null
            : resolve(msg("Needs your input"))
          : turnStarted
            ? resolve(msg("Working"))
            : null;
    return { memory: { ...memory, turnRunId: nextTurnRunId }, announcement };
  }
  const outcome = runOutcomeText(next.runStatus, resolve);
  if (turnRunId === null) {
    const settledRunId = outcome === null ? previous.settledRunId : next.runId;
    return { memory: { ...memory, settledRunId }, announcement: null };
  }
  if (next.runStatus === "rolled_back") {
    return { memory: { ...memory, turnRunId: null, settledRunId: next.runId }, announcement: null };
  }
  if (outcome === null) return { memory, announcement: null };
  if (next.runId === previous.settledRunId) {
    return { memory: { ...memory, turnRunId: null }, announcement: null };
  }
  if (turnRunId === "unknown" && next.runId === previous.idleRunId) {
    return { memory: { ...memory, settledRunId: next.runId }, announcement: null };
  }
  return {
    memory: { ...memory, turnRunId: null, settledRunId: next.runId },
    announcement: outcome,
  };
}

function normalizeTitleSeed(value: string): string {
  return assistantCitationsToPlainText(value).trim().replace(/\s+/gu, " ").normalize("NFC");
}

function modelMentionsAsSlugs(value: string): string {
  let result = "";
  let cursor = 0;
  for (const mention of collectComposerModelMentions(value)) {
    result += value.slice(cursor, mention.start) + mention.model;
    cursor = mention.end;
  }
  return result + value.slice(cursor);
}

export function threadTitleTextFromPrompt(value: string, resolve: MessageResolver = m): string {
  const imageIds = new Set<string>();
  const prose = replaceComposerContextReferences(value, (reference) => {
    if (reference.kind === "image") {
      imageIds.add(reference.contextId);
      return "";
    }
    return reference.label;
  });
  return (
    normalizeTitleSeed(modelMentionsAsSlugs(composerFileLinksToPlainText(prose))) ||
    (imageIds.size > 0
      ? imageIds.size === 1
        ? resolve(msg("Attached image"))
        : resolve(msg("Attached images"))
      : "")
  );
}

export function deriveThreadTitleSeed(
  input: {
    readonly text: string;
    readonly attachments: ReadonlyArray<Pick<ChatAttachment, "type" | "name">>;
    readonly fallbackLabels?: ReadonlyArray<string | null | undefined>;
  },
  resolve: MessageResolver = m,
): string {
  const text = threadTitleTextFromPrompt(input.text, resolve);
  if (text.length > 0) return truncate(text);
  const images = input.attachments.filter((attachment) => attachment.type === "image");
  if (images.length > 0) {
    return images.length === 1 ? resolve(msg("Attached image")) : resolve(msg("Attached images"));
  }
  const attachmentName = normalizeTitleSeed(input.attachments[0]?.name ?? "");
  if (attachmentName.length > 0) {
    return truncate(resolve(msg("File: {name}", { name: attachmentName })));
  }
  for (const label of input.fallbackLabels ?? []) {
    const normalized = normalizeTitleSeed(label ?? "");
    if (normalized.length > 0) return truncate(normalized);
  }
  return resolve(msg("New thread"));
}

class RetiredLegacyAdeCommandError extends Schema.TaggedError<RetiredLegacyAdeCommandError>()(
  "RetiredLegacyAdeCommandError",
  { label: Schema.String },
) {}

type RetiredMobileError = RetiredLegacyAdeCommandError | EnvironmentAuthorizationError;

type RetiredAtomCommand<W = any, A = any, E = RetiredMobileError> = AtomCommand<W, A, E> & {
  readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
};

const PERMISSION_DENIED_ATOM = Atom.make(false);

const retiredCommand = <W = any, A = any>(
  label: string,
): RetiredAtomCommand<W, A, RetiredMobileError> => ({
  label,
  permissionAtom: () => PERMISSION_DENIED_ATOM,
  run: () => Effect.fail(new RetiredLegacyAdeCommandError({ label })),
});

const emptyQuery = <A = any>(_target: unknown) =>
  Atom.make(AsyncResult.initial<A, unknown>() as AsyncResult.AsyncResult<A, unknown>);

export function createOrchestrationEnvironmentAtoms<R, E>(
  _runtime: Atom.AtomRuntime<R, E>,
  _options: { readonly shellState?: unknown; readonly onCheckpointDiffAnswer?: unknown } = {},
) {
  return {
    threadTitles: emptyQuery,
    threadLinkMetadata: emptyQuery,
    threadTranscript: retiredCommand("legacy:thread-transcript"),
    v2: {
      dispatchCommand: retiredCommand("legacy:dispatch-command"),
      shell: emptyQuery,
      thread: emptyQuery,
      commandOutput: emptyQuery,
      promptSuggestion: emptyQuery,
    },
    turnDiff: emptyQuery,
    forceStopThread: retiredCommand("legacy:force-stop-thread"),
    turnItem: emptyQuery,
    fullThreadDiff: emptyQuery,
    threadFind: emptyQuery,
    threadFindProgressive: emptyQuery,
    threadSearch: emptyQuery,
    archivedShellSnapshot: emptyQuery,
    threadFamily: emptyQuery,
    worktreeThreadIds: emptyQuery,
  };
}

export function createThreadEnvironmentAtoms<R, E>(
  _runtime: Atom.AtomRuntime<R, E>,
  snapshotAtom: (environmentId: EnvironmentId) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
) {
  const rowActionsAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
  const pendingThreadIdsAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make((): ReadonlySet<ThreadId> => new Set()),
  );
  return {
    rowActionsAtom,
    snapshotAtom,
    pendingThreadIdsAtom,
    armTitleRegeneration: retiredCommand("legacy:arm-title-regeneration"),
    create: retiredCommand("legacy:thread:create"),
    delete: retiredCommand("legacy:thread:delete"),
    archive: retiredCommand("legacy:thread:archive"),
    unarchive: retiredCommand("legacy:thread:unarchive"),
    settle: retiredCommand("legacy:thread:settle"),
    unsettle: retiredCommand("legacy:thread:unsettle"),
    snooze: retiredCommand("legacy:thread:snooze"),
    unsnooze: retiredCommand("legacy:thread:unsnooze"),
    pin: retiredCommand("legacy:thread:pin"),
    unpin: retiredCommand("legacy:thread:unpin"),
    reorderPin: retiredCommand("legacy:thread:reorder-pin"),
    setAutoSettle: retiredCommand("legacy:thread:set-auto-settle"),
    reorderActive: retiredCommand("legacy:thread:reorder-active"),
    visit: retiredCommand("legacy:thread:visit"),
    markUnread: retiredCommand("legacy:thread:mark-unread"),
    updateMetadata: retiredCommand("legacy:thread:update-metadata"),
    linkPullRequest: retiredCommand("legacy:thread:link-pr"),
    unlinkPullRequest: retiredCommand("legacy:thread:unlink-pr"),
    setModelSelection: retiredCommand("legacy:thread:set-model"),
    linkIssue: retiredCommand("legacy:thread:link-issue"),
    unlinkIssue: retiredCommand("legacy:thread:unlink-issue"),
    setRuntimeMode: retiredCommand("legacy:thread:set-runtime-mode"),
    setInteractionMode: retiredCommand("legacy:thread:set-interaction-mode"),
    startTurn: retiredCommand("legacy:thread:start-turn"),
    interruptTurn: retiredCommand("legacy:thread:interrupt-turn"),
    respondToApproval: retiredCommand("legacy:thread:respond-approval"),
    respondToUserInput: retiredCommand("legacy:thread:respond-user-input"),
    dismissUserInput: retiredCommand("legacy:thread:dismiss-user-input"),
    revertCheckpoint: retiredCommand("legacy:thread:revert-checkpoint"),
    stopSession: retiredCommand("legacy:thread:stop-session"),
    forkFromRun: retiredCommand("legacy:thread:fork-from-run"),
    forkSideChat: retiredCommand("legacy:thread:fork-side-chat"),
    mergeBack: retiredCommand("legacy:thread:merge-back"),
    resumeThreadQueue: retiredCommand("legacy:thread:resume-queue"),
    promoteQueuedRun: retiredCommand("legacy:thread:promote-queued-run"),
    cancelQueuedRun: retiredCommand("legacy:thread:cancel-queued-run"),
    retryWorkspacePreparation: retiredCommand("legacy:thread:retry-workspace-prep"),
    editQueuedRun: retiredCommand("legacy:thread:edit-queued-run"),
    loadEarlierHistory: retiredCommand("legacy:thread:load-earlier-history"),
    regenerateTitle: retiredCommand("legacy:thread:regenerate-title"),
  };
}

const IDLE_TRACKER: Atom.Atom<void> = Atom.make(undefined);

export function createThreadVisitTracker(_options: {
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<unknown>;
  readonly sessionGenerationAtom: (environmentId: EnvironmentId) => Atom.Atom<number>;
  readonly visit: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: { readonly threadId: ThreadId } },
    unknown,
    unknown
  >;
  readonly markLocalVisit?: (ref: ScopedThreadRef, visitedAt: string) => void;
}) {
  return (_ref: ScopedThreadRef | null) => IDLE_TRACKER;
}
