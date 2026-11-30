import { selectForkById, selectMainBindingForBot } from "@exodus/client-runtime/conversation";
import { parseScopedThreadKey } from "@exodus/client-runtime/protocol/identity";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  PreviewEvent,
  PreviewListResult,
  PreviewSessionSnapshot,
  PreviewViewportSetting,
} from "@exodus/contracts/workspace";
import { PREVIEW_VIEWPORT_PRESETS } from "@exodus/shared/previewViewport";
import { AsyncResult } from "effect/reactivity";
import type { useGT } from "gt-react";
import type { appAtomRegistry } from "~/rpc/atomRegistry";
import type { useQuietThreadShells } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";

export interface ResolvedPreviewSession {
  readonly sessionId: string;
  readonly snapshot: PreviewSessionSnapshot | null;
  readonly serverEpoch: string | null;
  readonly listLoaded: boolean;
  readonly closed: boolean;
  readonly error: string | null;
}

export function resolveCandidateThreadIds(input: {
  readonly environmentId: EnvironmentId;
  readonly domainState: DomainProjectionState;
  readonly activeConversationId: string | null;
  readonly quietThreadShells: ReturnType<typeof useQuietThreadShells>;
}): ReadonlyArray<ThreadId> {
  const ordered: ThreadId[] = [];
  const push = (threadId: ThreadId | null | undefined) => {
    if (threadId && !ordered.includes(threadId)) ordered.push(threadId);
  };

  if (input.activeConversationId) {
    const conversation = input.domainState.conversations[input.activeConversationId];
    if (conversation?.kind === "main") {
      push(selectMainBindingForBot(input.domainState, conversation.botId)?.threadId);
    } else if (conversation?.kind === "fork") {
      push(selectForkById(input.domainState, conversation.conversationId)?.threadId);
    }
    const direct = Object.values(input.domainState.currentBindings).find(
      (entry) =>
        entry.scope.kind === "conversation" &&
        entry.scope.conversationId === input.activeConversationId,
    );
    if (direct) {
      push(input.domainState.bindings[direct.bindingId]?.threadId);
    }
  }

  for (const shell of input.quietThreadShells) {
    if (shell.environmentId === input.environmentId) {
      push(shell.id);
    }
  }
  return ordered;
}

export function viewportPillLabel(
  viewport: PreviewViewportSetting | null | undefined,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (!viewport) return null;
  if (viewport._tag === "fill") return gt("Responsive");
  if (viewport._tag === "freeform") {
    return `${viewport.width} x ${viewport.height}`;
  }
  const preset = PREVIEW_VIEWPORT_PRESETS.find((candidate) => candidate.id === viewport.presetId);
  const name = preset?.label ?? viewport.presetId;
  return `${name} · ${viewport.width} x ${viewport.height}`;
}

export function navSummary(snapshot: PreviewSessionSnapshot | null): {
  readonly url: string | null;
  readonly pageTitle: string | null;
  readonly isNavigating: boolean;
  readonly navError: string | null;
} {
  if (!snapshot) {
    return { url: null, pageTitle: null, isNavigating: false, navError: null };
  }
  switch (snapshot.navStatus._tag) {
    case "Loading":
      return {
        url: snapshot.navStatus.url,
        pageTitle: snapshot.navStatus.title || null,
        isNavigating: true,
        navError: null,
      };
    case "Success":
      return {
        url: snapshot.navStatus.url,
        pageTitle: snapshot.navStatus.title || null,
        isNavigating: false,
        navError: null,
      };
    case "LoadFailed":
      return {
        url: snapshot.navStatus.url,
        pageTitle: snapshot.navStatus.title || null,
        isNavigating: false,
        navError: snapshot.navStatus.description || null,
      };
    case "Idle":
      return { url: null, pageTitle: null, isNavigating: false, navError: null };
  }
}

function applyListResult(
  prev: ResolvedPreviewSession,
  sessionId: string,
  result: PreviewListResult,
): ResolvedPreviewSession {
  const matched = result.sessions.find((session) => session.tabId === sessionId) ?? null;
  if (!matched) {
    return {
      ...prev,
      serverEpoch: result.serverEpoch,
      listLoaded: true,
    };
  }
  return {
    sessionId,
    snapshot: matched,
    serverEpoch: result.serverEpoch,
    listLoaded: true,
    closed: false,
    error: null,
  };
}

function applyPreviewEvent(
  prev: ResolvedPreviewSession,
  sessionId: string,
  event: PreviewEvent,
): ResolvedPreviewSession {
  if (event.tabId !== sessionId) return prev;
  switch (event.type) {
    case "opened":
    case "navigated":
    case "resized":
      return {
        sessionId,
        snapshot: event.snapshot,
        serverEpoch: event.serverEpoch,
        listLoaded: true,
        closed: false,
        error: null,
      };
    case "failed":
      return {
        ...prev,
        serverEpoch: event.serverEpoch,
        listLoaded: true,
        error: event.description,
      };
    case "closed":
      return {
        ...prev,
        serverEpoch: event.serverEpoch,
        listLoaded: true,
        closed: true,
      };
  }
}

export function readPreviewSessionSnapshot(input: {
  readonly registry: typeof appAtomRegistry;
  readonly environmentId: EnvironmentId | null;
  readonly sessionId: string;
  readonly candidateKey: string;
  readonly queryErrorLabel: string;
  readonly lastEvent: PreviewEvent | null;
  readonly cacheRef: { current: ResolvedPreviewSession | null };
}): ResolvedPreviewSession {
  const { registry, environmentId, sessionId, candidateKey, queryErrorLabel, lastEvent, cacheRef } =
    input;

  let next: ResolvedPreviewSession = {
    sessionId,
    snapshot: null,
    serverEpoch: null,
    listLoaded: false,
    closed: false,
    error: null,
  };

  if (environmentId !== null) {
    const threadKeys = candidateKey.length > 0 ? candidateKey.split("|") : [];
    const threadRefs = threadKeys
      .map((key) => parseScopedThreadKey(key))
      .filter((ref): ref is ScopedThreadRef => ref !== null);

    if (threadRefs.length === 0) {
      next = { ...next, listLoaded: true };
    } else {
      let anyWaiting = false;
      let anySuccess = false;
      let firstFailure = false;
      for (const ref of threadRefs) {
        const listResult = registry.get(
          previewEnvironment.list({
            environmentId: ref.environmentId,
            input: { threadId: ref.threadId },
          }),
        );
        if (listResult.waiting) {
          anyWaiting = true;
          continue;
        }
        if (AsyncResult.isSuccess(listResult)) {
          anySuccess = true;
          next = applyListResult(next, sessionId, listResult.value);
        } else if (AsyncResult.isFailure(listResult)) {
          firstFailure = true;
        }
      }
      if (!anyWaiting || next.snapshot !== null) {
        next = { ...next, listLoaded: true };
      }
      if (firstFailure && !anySuccess && next.snapshot === null) {
        next = { ...next, listLoaded: true, error: queryErrorLabel };
      }
    }

    const latestAtomEvent = registry.get(previewEnvironment.events({ environmentId, input: {} }));
    const activeEvent = AsyncResult.isSuccess(latestAtomEvent) ? latestAtomEvent.value : lastEvent;
    if (activeEvent && activeEvent.tabId === sessionId) {
      next = applyPreviewEvent(next, sessionId, activeEvent);
    } else if (lastEvent && lastEvent.tabId === sessionId) {
      next = applyPreviewEvent(next, sessionId, lastEvent);
    }
  }

  const prev = cacheRef.current;
  if (
    prev &&
    prev.sessionId === next.sessionId &&
    prev.snapshot === next.snapshot &&
    prev.serverEpoch === next.serverEpoch &&
    prev.listLoaded === next.listLoaded &&
    prev.closed === next.closed &&
    prev.error === next.error
  ) {
    return prev;
  }
  cacheRef.current = next;
  return next;
}
