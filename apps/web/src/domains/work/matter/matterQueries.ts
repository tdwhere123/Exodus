import { createMatterQueries } from "@exodus/client-runtime/work";
import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { MatterQuery, MatterQueryResult, MatterChange } from "@exodus/contracts/work";
import * as Cause from "effect/Cause";
import { useContext } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { exodusStreams } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";

export type OpenMatter = Extract<MatterQueryResult, { kind: "open" }>;
export type Receipt = Extract<MatterQueryResult, { kind: "receipts" }>["items"][number];
const { read, localRevision } = createMatterQueries(connectionAtomRuntime, exodusStreams);
export function useMatterRead(
  environmentId: EnvironmentId | null,
  input: MatterQuery | null,
  mountScope?: string,
) {
  return useEnvironmentQuery(
    environmentId && input
      ? read({ environmentId, input: { environmentId, input } }, mountScope)
      : null,
  );
}

export type MatterChangeFailure = "version_conflict" | "target_invalidated" | "unknown";

export function useMatterChange(
  environmentId: EnvironmentId,
  onFailure?: (reason: MatterChangeFailure) => void,
) {
  const registry = useContext(RegistryContext);
  const command = useAtomCommand(exodusStreams.matterChange, { reportFailure: false });
  return async (input: MatterChange) => {
    const result = await command({ environmentId, input });
    if (result._tag === "Failure") {
      const error = Cause.squash(result.cause);
      const tag =
        typeof error === "object" && error !== null && "_tag" in error ? error._tag : null;
      onFailure?.(tag === "version_conflict" || tag === "target_invalidated" ? tag : "unknown");
      registry.update(localRevision(environmentId), (n) => n + 1);
    }
    return result._tag === "Success" ? result.value : null;
  };
}
