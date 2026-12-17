import { RegistryContext } from "@effect/atom-react";
import { createEnvironmentQueryAtomFamily } from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { MatterQuery, MatterQueryResult, MatterChange } from "@exodus/contracts/work";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Effect from "effect/Effect";
import { useContext } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { exodusStreams } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";

export type OpenMatter = Extract<MatterQueryResult, { kind: "open" }>;
export type Receipt = Extract<MatterQueryResult, { kind: "receipts" }>["items"][number];
const localRevision = Atom.family((_environment: EnvironmentId) => Atom.make(0));
const refreshSignal = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const projection = get(exodusStreams.domainProjection({ environmentId, input: {} }));
    const projectRevision = AsyncResult.getOrElse(projection, () => null)?.mattersRevision ?? 0;
    // Primitive keys stay equal when non-matter changes update the shared projection.
    return `${projectRevision}:${get(localRevision(environmentId))}`;
  }),
);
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
  refreshTrigger: ({ environmentId }) => refreshSignal(environmentId),
  idleTtlMs: 0,
});

export function useMatterRead(environmentId: EnvironmentId, input: MatterQuery | null) {
  return useEnvironmentQuery(
    input ? read({ environmentId, input: { environmentId, input } }) : null,
  );
}

export function useMatterChange(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  const command = useAtomCommand(exodusStreams.matterChange, { reportFailure: false });
  return async (input: MatterChange) => {
    const result = await command({ environmentId, input });
    if (result._tag === "Failure") registry.update(localRevision(environmentId), (n) => n + 1);
    return result._tag === "Success" ? result.value : null;
  };
}
