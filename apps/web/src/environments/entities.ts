import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
  EnvironmentThreadStructure,
} from "@exodus/client-runtime/execution";
import { arrayElementsEqual } from "@exodus/client-runtime/protocol/identity";
import type { ScopedProjectRef, ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "./workspace/projects";
import { allEnvironmentProjectSnapshotsReadyAtom } from "./shell";
import {
  environmentThreadDetails,
  quietThreadShellsAtom,
  threadShellsAtom,
  threadShellsForProjectRefsAtom,
} from "./threads";
import { waitForAtomValue } from "../rpc/atomHooks";

const EMPTY_THREAD_SHELLS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>(
  Object.freeze([]),
).pipe(Atom.withLabel("web-thread-shells:empty"));
const EMPTY_THREAD_PROJECTION_ATOM = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("web-thread-projection:empty"),
);
const EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM = Atom.make<string | null>(null).pipe(
  Atom.withLabel("web-assistant-message-text:empty"),
);

const EMPTY_PROJECTS_ATOM = Atom.make<ReadonlyArray<EnvironmentProject>>(Object.freeze([]));

export function useProjects(enabled = true): ReadonlyArray<EnvironmentProject> {
  return useAtomValue(enabled ? environmentProjects.projectsAtom : EMPTY_PROJECTS_ATOM);
}

export function useThreadShells(enabled = true): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(enabled ? threadShellsAtom : EMPTY_THREAD_SHELLS_ATOM);
}

export function useAllEnvironmentProjectSnapshotsReady(): boolean {
  return useAtomValue(allEnvironmentProjectSnapshotsReadyAtom);
}

export function useThreadShellsForProjectRefs(
  refs: ReadonlyArray<ScopedProjectRef>,
): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(threadShellsForProjectRefsAtom(refs));
}

const scopedQuietShells = Atom.family((key: string) => {
  const [environmentId, ids] = JSON.parse(key) as [EnvironmentId, ThreadId[]];
  const threads = new Set(ids);
  return Atom.make((get): ReadonlyArray<EnvironmentThreadShell> =>
    get(quietThreadShellsAtom).filter(
      (shell) => shell.environmentId === environmentId && threads.has(shell.id),
    ),
  ).pipe(
    Atom.withEquality<ReadonlyArray<EnvironmentThreadShell>>(arrayElementsEqual),
    Atom.setIdleTTL(0),
  );
});

/** Omit scope for all shells. A null or empty scope has no live subscription. */
export function useQuietThreadShells(
  scope?: {
    readonly environmentId: EnvironmentId;
    readonly threadIds: ReadonlyArray<ThreadId>;
  } | null,
): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(
    scope === undefined
      ? quietThreadShellsAtom
      : scope === null || scope.threadIds.length === 0
        ? EMPTY_THREAD_SHELLS_ATOM
        : scopedQuietShells(JSON.stringify([scope.environmentId, scope.threadIds])),
  );
}

/** The thread's structure, held through streamed assistant and reasoning text; see ThreadStructure. */
export function useQuietThreadProjection(
  ref: ScopedThreadRef | null,
): EnvironmentThreadStructure | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_PROJECTION_ATOM : environmentThreadDetails.quietThreadAtom(ref),
  );
}

/** One assistant message's live text, or null when the thread does not hold the item. */
export function useAssistantMessageText(
  ref: ScopedThreadRef | null,
  itemId: string | undefined,
): string | null {
  return useAtomValue(
    ref === null || itemId === undefined
      ? EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM
      : environmentThreadDetails.assistantMessageTextAtom(ref, itemId),
  );
}

function readProject(ref: ScopedProjectRef): EnvironmentProject | null {
  return appAtomRegistry.get(environmentProjects.projectAtom(ref));
}

export function readProjects(): ReadonlyArray<EnvironmentProject> {
  return appAtomRegistry.get(environmentProjects.projectsAtom);
}

export function waitForProject(
  ref: ScopedProjectRef,
  timeoutMs = 10_000,
): Promise<EnvironmentProject> {
  const current = readProject(ref);
  if (current !== null) return Promise.resolve(current);

  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | null = null;
    const timeout = setTimeout(() => {
      unsubscribe?.();
      reject(new Error(m(msg("The project did not appear in the desktop app."))));
    }, timeoutMs);
    const finish = (project: EnvironmentProject | null) => {
      if (project === null) return;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(project);
    };
    unsubscribe = appAtomRegistry.subscribe(environmentProjects.projectAtom(ref), finish);
    finish(readProject(ref));
  });
}

/** Waits for removal from the live store; delete replies arrive before the shell stream. */
export function waitForProjectRemoval(ref: ScopedProjectRef, timeoutMs = 5_000): Promise<boolean> {
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentProjects.projectAtom(ref),
    predicate: (project) => project === null,
    timeoutMs,
  });
}

export function readThreadShells(): ReadonlyArray<EnvironmentThreadShell> {
  return appAtomRegistry.get(threadShellsAtom);
}
