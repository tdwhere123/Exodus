import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentQueryAtomFamily } from "../../transport/rpc/runtime.ts";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { MatterQuery, MatterQueryResult } from "@exodus/contracts/work";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Effect from "effect/Effect";
import type { ExodusEnvironmentStreams } from "../../protocol/projection/subscriptions.ts";

type Receipt = Extract<MatterQueryResult, { kind: "receipts" }>["items"][number];

function readsEvidence(input: MatterQuery) {
  return (
    input.action === "evidenceMatters" || (input.action === "open" && input.botId === undefined)
  );
}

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
  const evidenceSignal = Atom.family((environmentId: EnvironmentId) => {
    const projection = exodusStreams.observationProjection({ environmentId, input: {} });
    const stream = Atom.make(
      (get) => AsyncResult.getOrElse(get(projection), () => null)?.cursor?.streamId,
    );
    const subscriptions = Atom.make(
      (get) => AsyncResult.getOrElse(get(projection), () => null)?.subscriptions,
    );
    // Events outside the current projection page have no client-side subscription lookup.
    // Share one Feed configuration signal and ignore collection attempts and cursor advances.
    const feeds = Atom.make((get) => {
      const current = get(subscriptions);
      if (!current) return null;
      return Object.values(current)
        .filter((sub) => sub.sourceKind === "external.news")
        .sort((a, b) => a.subscriptionId.localeCompare(b.subscriptionId))
        .map(({ subscriptionId, status, version }) => [subscriptionId, status, version]);
    });
    return Atom.make((get) =>
      JSON.stringify([get(refreshSignal(environmentId)), get(stream), get(feeds)]),
    );
  });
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
  const queryFamily = createEnvironmentQueryAtomFamily(runtime, {
    label: "matter:read",
    execute,
    refreshTrigger: ({ environmentId, input }) =>
      readsEvidence(input.input) ? evidenceSignal(environmentId) : refreshSignal(environmentId),
    idleTtlMs: 0,
  });
  // A refresh normally retains the previous success. Its targets and titles may now be private.
  const currentEvidence = Atom.family((query: ReturnType<typeof queryFamily>) =>
    Atom.readable(
      (get): Atom.Type<typeof query> => {
        const result = get(query);
        if (result.waiting) return AsyncResult.initial(true);
        return result._tag === "Failure" ? AsyncResult.failure(result.cause) : result;
      },
      (refresh) => refresh(query),
    ).pipe(Atom.setIdleTTL(0)),
  );
  const read: typeof queryFamily = (target, mountScope) => {
    const query = queryFamily(target, mountScope);
    return readsEvidence(target.input.input) ? currentEvidence(query) : query;
  };

  return { read, localRevision };
}
