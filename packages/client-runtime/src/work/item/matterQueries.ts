import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import {
  createEnvironmentQueryAtomFamily,
  environmentSessionGenerationAtom,
} from "../../transport/rpc/runtime.ts";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { MatterQuery, MatterQueryResult } from "@exodus/contracts/work";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Effect from "effect/Effect";
import type { ExodusEnvironmentStreams } from "../../protocol/projection/subscriptions.ts";

type Receipt = Extract<MatterQueryResult, { kind: "receipts" }>["items"][number];
type MatterRead = { environmentId: EnvironmentId; input: MatterQuery };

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
      return Object.values<ObservationSubscription>(current)
        .filter((sub) => sub.sourceKind === "external.news")
        .sort((a, b) => a.subscriptionId.localeCompare(b.subscriptionId))
        .map(({ subscriptionId, status, version }) => [subscriptionId, status, version]);
    });
    return Atom.make((get) => JSON.stringify([get(stream), get(feeds)]));
  });
  const execute = Effect.fn("Matter.read")(function* ({ environmentId, input }: MatterRead) {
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
  const resultsSignal = Atom.family((environmentId: EnvironmentId) => {
    const projection = exodusStreams.domainProjection({ environmentId, input: {} });
    // Work-to-matter attribution is private. Owner detail also tracks pre-attempt work.
    const attempts = Atom.make(
      (get) => AsyncResult.getOrElse(get(projection), () => null)?.workAttempts,
    );
    return Atom.make((get) => [get(refreshSignal(environmentId)), get(attempts)] as const);
  });
  const ownerSignal = Atom.family((environmentId: EnvironmentId) => {
    const projection = exodusStreams.domainProjection({ environmentId, input: {} });
    const items = Atom.make(
      (get) => AsyncResult.getOrElse(get(projection), () => null)?.workItems,
    );
    return Atom.make(
      (get) =>
        [
          get(resultsSignal(environmentId)),
          get(items),
          get(evidenceSignal(environmentId)),
        ] as const,
    );
  });
  const queryFamily = createEnvironmentQueryAtomFamily(runtime, {
    label: "matter:read",
    execute,
    refreshTrigger: ({ environmentId }) => refreshSignal(environmentId),
    idleTtlMs: 0,
  });
  // The query cache can still expose a settled answer while the new session starts its read.
  // Capture the generation before dispatch, including for replies that arrive after replacement.
  const executeResults = Effect.fn("Matter.readResults")(function* (target: MatterRead) {
    const registry = yield* AtomRegistry.AtomRegistry;
    const session = registry.get(environmentSessionGenerationAtom(runtime, target.environmentId));
    return { session, answer: yield* execute(target) };
  });
  const resultsQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "matter:results",
    execute: executeResults,
    refreshTrigger: ({ environmentId, input }) =>
      input.input.action === "workResults"
        ? resultsSignal(environmentId)
        : refreshSignal(environmentId),
    idleTtlMs: 0,
  });
  // The query runtime already refetches on session replacement.
  const accessRevision = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const session = get(environmentSessionGenerationAtom(runtime, environmentId));
      return `${session}:${get(evidenceSignal(environmentId))}`;
    }),
  );
  const executeEvidence = Effect.fn("Matter.readEvidence")(function* (target: MatterRead) {
    const registry = yield* AtomRegistry.AtomRegistry;
    const revision = registry.get(accessRevision(target.environmentId));
    return { revision, answer: yield* execute(target) };
  });
  const evidenceQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "matter:evidence",
    execute: executeEvidence,
    refreshTrigger: ({ environmentId, input }) =>
      input.input.action === "open"
        ? ownerSignal(environmentId)
        : Atom.make(
            (get) =>
              `${get(refreshSignal(environmentId))}:${get(evidenceSignal(environmentId))}`,
          ),
    idleTtlMs: 0,
  });
  // Ordinary matter refreshes can retain an answer only while its Feed access is current.
  const currentEvidence = Atom.family((environmentId: EnvironmentId) =>
    Atom.family((query: ReturnType<typeof evidenceQuery>) =>
      Atom.readable(
        (get): Atom.Type<ReturnType<typeof queryFamily>> => {
          const revision = get(accessRevision(environmentId));
          const result = get(query);
          if (result._tag === "Failure") return AsyncResult.failure(result.cause);
          if (result._tag === "Initial" || result.value.revision !== revision) {
            return AsyncResult.initial(true);
          }
          return AsyncResult.map(result, ({ answer }) => answer);
        },
        (refresh) => refresh(query),
      ).pipe(Atom.setIdleTTL(0)),
    ),
  );
  const currentResults = Atom.family((environmentId: EnvironmentId) =>
    Atom.family((query: ReturnType<typeof resultsQuery>) =>
      Atom.readable(
        (get): Atom.Type<ReturnType<typeof queryFamily>> => {
          const session = get(environmentSessionGenerationAtom(runtime, environmentId));
          const result = get(query);
          if (result.waiting || result._tag === "Initial") return AsyncResult.initial(true);
          if (result._tag === "Failure") return AsyncResult.failure(result.cause);
          if (result.value.session !== session) return AsyncResult.initial(true);
          return AsyncResult.map(result, ({ answer }) => answer);
        },
        (refresh) => refresh(query),
      ).pipe(Atom.setIdleTTL(0)),
    ),
  );
  const read: typeof queryFamily = (target, mountScope) => {
    const { action } = target.input.input;
    if (action === "workResults" || action === "readWorkResult")
      return currentResults(target.environmentId)(resultsQuery(target, mountScope));
    if (!readsEvidence(target.input.input)) return queryFamily(target, mountScope);
    return currentEvidence(target.environmentId)(evidenceQuery(target, mountScope));
  };

  return { read, localRevision };
}
