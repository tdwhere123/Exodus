import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentQueryAtomFamily } from "../../transport/rpc/runtime.ts";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { MatterQuery, MatterQueryResult } from "@exodus/contracts/work";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Effect from "effect/Effect";
import type { ExodusEnvironmentStreams } from "../../protocol/projection/subscriptions.ts";
type Receipt = Extract<MatterQueryResult, { kind: "receipts" }>["items"][number];
export function createMatterQueries<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  exodusStreams: ExodusEnvironmentStreams<R, E>,
) {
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
  const read = createEnvironmentQueryAtomFamily(runtime, {
    label: "matter:read",
    execute,
    refreshTrigger: ({ environmentId }) => refreshSignal(environmentId),
    idleTtlMs: 0,
  });

  return { read, localRevision };
}
