import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey } from "@exodus/client-runtime/protocol/identity";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ProjectCloneSnapshot } from "@exodus/contracts/workspace";
import type { ScopedProjectRef } from "@exodus/contracts/host";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentServerConfigsAtom } from "~/environments/server";
import { sourceControlEnvironment } from "~/environments/workspace/sourceControl";

const EMPTY_CLONES: ReadonlyArray<ProjectCloneSnapshot> = [];

const environmentProjectClonesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<ProjectCloneSnapshot> => {
    if (!get(environmentServerConfigsAtom).has(environmentId)) return EMPTY_CLONES;
    const result = get(sourceControlEnvironment.projectClones({ environmentId, input: {} }));
    return AsyncResult.getOrElse(result, () => EMPTY_CLONES);
  }).pipe(Atom.withLabel(`web-project-clones:${environmentId}`)),
);

export function useEnvironmentProjectClones(
  environmentId: EnvironmentId,
): ReadonlyArray<ProjectCloneSnapshot> {
  return useAtomValue(environmentProjectClonesAtom(environmentId));
}

const silencedCloneToasts = new Set<string>();

export function isProjectCloneToastSilenced(ref: ScopedProjectRef): boolean {
  return silencedCloneToasts.has(scopedProjectKey(ref));
}
