import { useAtomValue } from "@effect/atom-react";
import { createProviderWorkspaceSnapshotRefreshAtomFamily } from "@exodus/client-runtime/execution";
import type { EnvironmentId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";

import { serverEnvironment } from "~/state/server";

const providers = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(serverEnvironment.configValueAtom(environmentId))?.providers ?? null),
);
const refreshSnapshot = createProviderWorkspaceSnapshotRefreshAtomFamily({
  providers,
  refreshProviders: serverEnvironment.refreshProviders,
});
const refreshComposerCatalogs = Atom.family((key: string) => {
  const [environmentId, cwd, instances] = JSON.parse(key) as [
    EnvironmentId | null,
    string | null,
    readonly ProviderInstanceId[],
  ];
  return Atom.make((get) => {
    if (environmentId === null || cwd === null) return;
    for (const instanceId of instances) get(refreshSnapshot({ environmentId, instanceId, cwd }));
  }).pipe(Atom.setIdleTTL(0));
});

export function useComposerSkillCatalogs(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  instances: readonly ProviderInstanceId[],
): void {
  useAtomValue(
    refreshComposerCatalogs(JSON.stringify([environmentId, cwd, [...new Set(instances)]])),
  );
}
