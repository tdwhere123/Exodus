import { RegistryContext } from "@effect/atom-react";
import { createEnvironmentQueryAtomFamily } from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { MatterQuery, MatterQueryResult, MatterChange } from "@exodus/contracts/work";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as Effect from "effect/Effect";
import { useContext, useEffect } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { exodusStreams } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";

export type OpenMatter = Extract<MatterQueryResult, { kind: "open" }>;
export type Receipt = Extract<MatterQueryResult, { kind: "receipts" }>["items"][number];
const revision = Atom.family((_environment: EnvironmentId) => Atom.make(0));
const execute = Effect.fn("Matter.read")(function* ({
  environmentId,
  input,
}: {
  environmentId: EnvironmentId;
  input: MatterQuery;
}) {
  const registry = yield* AtomRegistry.AtomRegistry;
  const query = (request: MatterQuery) =>
    exodusStreams.matterQuery.run(registry, { environmentId, input: request });
  if (input.action !== "receipts") return yield* query(input);
  const items: Receipt[] = [];
  for (let offset = 0; offset < input.sources.length; offset += 256) {
    const result = yield* query({
      action: "receipts",
      sources: input.sources.slice(offset, offset + 256),
    });
    if (result.kind !== "receipts") return { kind: "unavailable" } as const;
    items.push(...result.items);
  }
  return { kind: "receipts", items } as const;
});
const read = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "matter:read",
  execute,
  refreshTrigger: ({ environmentId }) => revision(environmentId),
  idleTtlMs: 0,
});

export function useMatterRead(environmentId: EnvironmentId, input: MatterQuery | null) {
  return useEnvironmentQuery(
    input ? read({ environmentId, input: { environmentId, input } }) : null,
  );
}

export function useMatterToolRefresh(environmentId: EnvironmentId, callId: string | undefined) {
  const registry = useContext(RegistryContext);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Invalidate mounted RPC reads when the external Pi timeline reports a completed matter tool call.
  useEffect(() => {
    if (callId) registry.update(revision(environmentId), (n) => n + 1);
  }, [callId, environmentId, registry]);
}

export function useMatterChange(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  const command = useAtomCommand(exodusStreams.matterChange, { reportFailure: false });
  return async (input: MatterChange) => {
    const result = await command({ environmentId, input });
    registry.update(revision(environmentId), (n) => n + 1);
    return result._tag === "Success" ? result.value : null;
  };
}
