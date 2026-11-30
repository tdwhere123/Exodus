import {
  selectForkById,
  selectMainBindingForBot,
  selectRoomCoordinator,
} from "@exodus/client-runtime/conversation";
import type { EnvironmentThreadShell } from "@exodus/client-runtime/execution";
import {
  currentBindingKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  type EnvironmentProject,
  type KnownTerminalSession,
  type TerminalSessionState,
} from "@exodus/client-runtime/workspace";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { TerminalResourceRef } from "@exodus/contracts/protocol/resource-ref";
import {
  chunkTerminalWrite,
  type TerminalAttachInput,
  type TerminalClearInput,
  type TerminalResizeInput,
  type TerminalSummary,
  type TerminalWriteInput,
} from "@exodus/contracts/workspace";
import { projectScriptCwd } from "@exodus/shared/projectScripts";
import { getTerminalLabel } from "@exodus/shared/terminalLabels";
import type { AtomRegistry } from "effect/reactivity";
import { useSyncExternalStore } from "react";
import type { TerminalSurfaceConnection } from "~/domains/environment/terminal/KeepAliveTerminalSurface";
import { synchronizeTerminalSession } from "~/domains/environment/terminal/terminalOutput";
import { attachedTerminalSessionAtom } from "~/state/terminalSessions";
import type { GhosttyTheme } from "~/terminal/ghostty/core";
import { GhosttyTerminalSurface } from "~/terminal/ghostty/surface";

export type TerminalWorkspaceResolution =
  | {
      readonly kind: "resolved";
      readonly threadId: ThreadId;
      readonly terminalId: string;
      readonly cwd: string | null;
      readonly worktreePath: string | null;
      readonly label: string;
      readonly knownSession: KnownTerminalSession | null;
      readonly attachInput: TerminalAttachInput;
    }
  | {
      readonly kind: "connecting";
      readonly label: string;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: "projectless" | "disconnected" | "missing_environment";
      readonly label: string;
    };

export interface AttachedStatusSnapshot {
  readonly key: string;
  readonly status: TerminalSessionState["status"];
  readonly error: string | null;
  readonly exitCode: number | null;
  readonly exitSignal: number | null;
  readonly label: string | null;
  readonly cwd: string | null;
}

export function formatShellLabel(
  cwd: string | null,
  shellLabel: string | null | undefined,
): string | null {
  if (shellLabel && shellLabel.trim().length > 0) return shellLabel.trim();
  if (!cwd) return null;
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? cwd;
}

function resolveActiveConversationThread(input: {
  readonly domainState: DomainProjectionState;
  readonly activeConversationId: string | null;
}): {
  readonly threadId: ThreadId | null;
  readonly projectId: string | null;
  readonly hasConversation: boolean;
} {
  const { domainState, activeConversationId } = input;
  if (!activeConversationId) {
    return { threadId: null, projectId: null, hasConversation: false };
  }
  const conversation = domainState.conversations[activeConversationId];
  if (conversation) {
    if (conversation.kind === "main") {
      const mainBinding = selectMainBindingForBot(domainState, conversation.botId);
      if (mainBinding) {
        return {
          threadId: mainBinding.threadId,
          projectId: mainBinding.projectId,
          hasConversation: true,
        };
      }
    }
    if (conversation.kind === "fork") {
      const fork = selectForkById(domainState, conversation.conversationId);
      if (fork) {
        return { threadId: fork.threadId, projectId: fork.projectId, hasConversation: true };
      }
    }
    if (conversation.kind === "room") {
      const coordinator = selectRoomCoordinator(domainState, conversation.roomId);
      if (coordinator) {
        const room = domainState.rooms[conversation.roomId];
        const roomPointer =
          domainState.currentBindings[
            currentBindingKey({
              kind: "room_member",
              roomId: coordinator.roomId,
              botId: coordinator.botId,
              scopeProjectId: room?.projectId ?? null,
            })
          ];
        const binding = roomPointer ? domainState.bindings[roomPointer.bindingId] : undefined;
        if (binding) {
          return {
            threadId: binding.threadId,
            projectId: binding.projectId,
            hasConversation: true,
          };
        }
      }
    }
  }
  const current = Object.values(domainState.currentBindings).find(
    (entry) =>
      entry.scope.kind === "conversation" && entry.scope.conversationId === activeConversationId,
  );
  const binding = current ? domainState.bindings[current.bindingId] : undefined;
  if (binding) {
    return {
      threadId: binding.threadId,
      projectId: binding.projectId,
      hasConversation: true,
    };
  }
  const fork = domainState.forks[activeConversationId];
  if (fork) {
    return { threadId: fork.threadId, projectId: fork.projectId, hasConversation: true };
  }
  return {
    threadId: null,
    projectId: null,
    hasConversation: conversation !== undefined,
  };
}

export function resolveTerminalWorkspaceTarget(input: {
  readonly environmentId: EnvironmentId | null;
  readonly resource: TerminalResourceRef;
  readonly knownSessions: ReadonlyArray<KnownTerminalSession> | null;
  readonly domainState: DomainProjectionState;
  readonly domainLoading: boolean;
  readonly activeConversationId: string | null;
  readonly quietThreadShells: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}): TerminalWorkspaceResolution {
  const {
    environmentId,
    resource,
    knownSessions,
    domainState,
    domainLoading,
    activeConversationId,
    quietThreadShells,
    projects,
  } = input;

  const fallbackLabel = getTerminalLabel(resource.terminalId);
  if (environmentId === null) {
    return { kind: "unavailable", reason: "missing_environment", label: fallbackLabel };
  }

  const conversationTarget = resolveActiveConversationThread({
    domainState,
    activeConversationId,
  });

  const matchingSessions = (knownSessions ?? []).filter(
    (session) => session.target.terminalId === resource.terminalId,
  );
  const matchedSession =
    (conversationTarget.threadId
      ? matchingSessions.find((session) => session.target.threadId === conversationTarget.threadId)
      : undefined) ??
    matchingSessions[0] ??
    null;

  if (matchedSession) {
    const summary: TerminalSummary | null = matchedSession.state.summary;
    const summaryLabel = summary?.label.trim();
    const label = summaryLabel && summaryLabel.length > 0 ? summaryLabel : fallbackLabel;
    return {
      kind: "resolved",
      threadId: matchedSession.target.threadId,
      terminalId: resource.terminalId,
      cwd: summary?.cwd ?? null,
      worktreePath: summary?.worktreePath ?? null,
      label,
      knownSession: matchedSession,
      attachInput: {
        threadId: matchedSession.target.threadId,
        terminalId: resource.terminalId,
      },
    };
  }

  const threadId = conversationTarget.threadId;
  const threadShell =
    threadId !== null ? (quietThreadShells.find((shell) => shell.id === threadId) ?? null) : null;
  const projectId = conversationTarget.projectId ?? threadShell?.projectId ?? null;
  const project =
    projectId !== null ? (projects.find((entry) => entry.id === projectId) ?? null) : null;

  if (conversationTarget.hasConversation && projectId === null) {
    return { kind: "unavailable", reason: "projectless", label: fallbackLabel };
  }

  if (threadId !== null && project !== null) {
    const worktreePath = threadShell?.worktreePath ?? null;
    const cwd = projectScriptCwd({
      project: { cwd: project.workspaceRoot },
      worktreePath,
    });
    return {
      kind: "resolved",
      threadId,
      terminalId: resource.terminalId,
      cwd,
      worktreePath,
      label: fallbackLabel,
      knownSession: null,
      attachInput: {
        threadId,
        terminalId: resource.terminalId,
        cwd,
        worktreePath,
      },
    };
  }

  if (knownSessions === null || domainLoading) {
    return { kind: "connecting", label: fallbackLabel };
  }

  return { kind: "unavailable", reason: "disconnected", label: fallbackLabel };
}

const attachedStatusCache = new WeakMap<
  AtomRegistry.AtomRegistry,
  Map<string, AttachedStatusSnapshot>
>();

function readCachedAttachedStatus(
  registry: AtomRegistry.AtomRegistry,
  attachedAtom: ReturnType<typeof attachedTerminalSessionAtom>,
  resolvedKey: string,
): AttachedStatusSnapshot {
  const state = registry.get(attachedAtom);
  const next: AttachedStatusSnapshot = {
    key: resolvedKey,
    status: state.status,
    error: state.error,
    exitCode: state.summary?.exitCode ?? null,
    exitSignal: state.summary?.exitSignal ?? null,
    label: state.summary?.label ?? null,
    cwd: state.summary?.cwd ?? null,
  };
  let byKey = attachedStatusCache.get(registry);
  if (!byKey) {
    byKey = new Map();
    attachedStatusCache.set(registry, byKey);
  }
  const prev = byKey.get(resolvedKey);
  if (
    prev &&
    prev.status === next.status &&
    prev.error === next.error &&
    prev.exitCode === next.exitCode &&
    prev.exitSignal === next.exitSignal &&
    prev.label === next.label &&
    prev.cwd === next.cwd
  ) {
    return prev;
  }
  byKey.set(resolvedKey, next);
  return next;
}

export function useAttachedTerminalStatus(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId | null;
  readonly attachInput: TerminalAttachInput | null;
}): AttachedStatusSnapshot | null {
  const { registry, environmentId, attachInput } = input;
  const resolvedKey =
    environmentId !== null && attachInput !== null
      ? `${environmentId}:${JSON.stringify(attachInput)}`
      : null;

  const attachedAtom =
    environmentId !== null && attachInput !== null
      ? attachedTerminalSessionAtom(environmentId, attachInput)
      : null;

  const subscribe = (onStoreChange: () => void) => {
    if (!attachedAtom) return () => {};
    return registry.subscribe(attachedAtom, () => {
      onStoreChange();
    });
  };

  const getSnapshot = () => {
    if (!attachedAtom || resolvedKey === null) return null;
    return readCachedAttachedStatus(registry, attachedAtom, resolvedKey);
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface TerminalConnectionCallbacks {
  readonly environmentId: EnvironmentId;
  readonly attachInput: TerminalAttachInput;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly writeTerminal: (payload: {
    readonly environmentId: EnvironmentId;
    readonly input: TerminalWriteInput;
  }) => unknown;
  readonly resizeTerminal: (payload: {
    readonly environmentId: EnvironmentId;
    readonly input: TerminalResizeInput;
  }) => unknown;
  readonly clearTerminal: (payload: {
    readonly environmentId: EnvironmentId;
    readonly input: TerminalClearInput;
  }) => unknown;
  readonly registerLiveSurface?: (surface: GhosttyTerminalSurface | null) => void;
  readonly visible: boolean;
  readonly getTheme: (element: HTMLElement) => GhosttyTheme;
}

export function createTerminalSurfaceConnection(
  callbacks: TerminalConnectionCallbacks,
): (mount: HTMLDivElement, signal: AbortSignal) => TerminalSurfaceConnection {
  return (mount) => {
    const sessionAtom = attachedTerminalSessionAtom(callbacks.environmentId, callbacks.attachInput);

    const sendWrite = (
      data: string,
      flags: { readonly binary?: boolean; readonly reply?: boolean },
    ) => {
      for (const chunk of chunkTerminalWrite(data)) {
        void callbacks.writeTerminal({
          environmentId: callbacks.environmentId,
          input: {
            threadId: callbacks.attachInput.threadId,
            terminalId: callbacks.attachInput.terminalId,
            data: chunk,
            ...(flags.binary ? { binary: true } : {}),
            ...(flags.reply ? { reply: true } : {}),
          },
        });
      }
    };

    return {
      options: {
        onData: (data) => {
          sendWrite(data, {});
        },
        onBinary: (data) => {
          sendWrite(data, { binary: true });
        },
        onReply: (data) => {
          sendWrite(data, { reply: true });
        },
        onResize: (cols, rows) => {
          void callbacks.resizeTerminal({
            environmentId: callbacks.environmentId,
            input: {
              threadId: callbacks.attachInput.threadId,
              terminalId: callbacks.attachInput.terminalId,
              cols,
              rows,
            },
          });
        },
        onSelectionChange: () => {},
        onLinkActivate: () => {},
        beforeKey: (event) => {
          const mod = event.metaKey || event.ctrlKey;
          if (mod && event.key.toLowerCase() === "k" && !event.altKey) {
            event.preventDefault();
            void callbacks.clearTerminal({
              environmentId: callbacks.environmentId,
              input: {
                threadId: callbacks.attachInput.threadId,
                terminalId: callbacks.attachInput.terminalId,
              },
            });
            return true;
          }
          return false;
        },
      },
      attach: (surface: GhosttyTerminalSurface, onDispose: (dispose: () => void) => void) => {
        callbacks.registerLiveSurface?.(surface);
        surface.setTheme(callbacks.getTheme(mount));
        const initialState = callbacks.registry.get(sessionAtom);
        let previousState = initialState;
        let cursor = synchronizeTerminalSession(
          surface,
          { ...initialState, version: 0, error: null },
          initialState,
          INITIAL_TERMINAL_OUTPUT_CURSOR,
        );

        // Detach only the client stream listener; hiding or unmounting never kills the PTY.
        const unsubscribe = callbacks.registry.subscribe(sessionAtom, (nextState) => {
          const prev = previousState;
          previousState = nextState;
          cursor = synchronizeTerminalSession(surface, prev, nextState, cursor);
        });

        onDispose(() => {
          unsubscribe();
          callbacks.registerLiveSurface?.(null);
        });
      },
    };
  };
}
