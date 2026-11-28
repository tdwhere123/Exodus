import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { buildBaseRefChoices, filterBaseRefChoices } from "~/lib/baseRefChoices";
import { useEnvironmentQuery } from "~/state/query";
import { vcsEnvironment } from "~/state/vcs";

export const AUTOMATIC_BASE_REF = "__automatic_base_ref__";

export function useDiffBaseRefs({
  canSelectBranchBase,
  environmentId,
  branchRefsCwd,
  baseRefQuery,
  comparisonHeadRef,
  selectedBaseRef,
}: {
  canSelectBranchBase: boolean;
  environmentId?: EnvironmentId | undefined;
  branchRefsCwd?: string | undefined;
  baseRefQuery: string;
  comparisonHeadRef: string;
  selectedBaseRef: string | null;
}) {
  const localBranchRefs = useEnvironmentQuery(
    canSelectBranchBase && environmentId && branchRefsCwd
      ? vcsEnvironment.listRefs({
          environmentId,
          input: {
            cwd: branchRefsCwd,
            includeMatchingRemoteRefs: true,
            refKind: "local",
            ...(baseRefQuery.trim().length > 0 ? { query: baseRefQuery.trim() } : {}),
            limit: 100,
          },
        })
      : null,
  );
  const remoteBranchRefs = useEnvironmentQuery(
    canSelectBranchBase && environmentId && branchRefsCwd
      ? vcsEnvironment.listRefs({
          environmentId,
          input: {
            cwd: branchRefsCwd,
            includeMatchingRemoteRefs: true,
            refKind: "remote",
            ...(baseRefQuery.trim().length > 0 ? { query: baseRefQuery.trim() } : {}),
            limit: 100,
          },
        })
      : null,
  );
  const baseRefChoices = buildBaseRefChoices(
    localBranchRefs.data?.refs.filter((ref) => ref.name !== comparisonHeadRef) ?? [],
    remoteBranchRefs.data?.refs ?? [],
  );
  const matchingBaseRefChoices = filterBaseRefChoices(baseRefChoices, baseRefQuery);
  const valueForBaseRefChoice = (choice: (typeof baseRefChoices)[number]) =>
    selectedBaseRef && selectedBaseRef === choice.remote?.name
      ? selectedBaseRef
      : (choice.local?.name ?? choice.remote?.name ?? choice.id);
  const baseRefItems = [AUTOMATIC_BASE_REF, ...baseRefChoices.map(valueForBaseRefChoice)];
  const filteredBaseRefItems = [
    ...(baseRefQuery.trim().length === 0 ? [AUTOMATIC_BASE_REF] : []),
    ...matchingBaseRefChoices.map(valueForBaseRefChoice),
  ];
  return { baseRefChoices, baseRefItems, filteredBaseRefItems, valueForBaseRefChoice };
}
