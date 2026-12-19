import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "../../transport/rpc/runtime.ts";
import type {
  InboxNotificationArchiveEntry,
  InboxNotificationArchiveListRequest,
} from "@exodus/contracts/observation";
import type { EnvironmentId, ObservationDeliveryId } from "@exodus/contracts/protocol/identity";
import { EXODUS_INBOX_NOTIFICATION_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { Atom, AtomRegistry } from "effect/reactivity";
export function createInboxArchiveQueries<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const archiveRevision = Atom.family((_ownerScope: string) => Atom.make(0));
  const readArchive = createEnvironmentRpcCommand(runtime, {
    tag: EXODUS_INBOX_NOTIFICATION_METHODS.list,
    label: "observation:inbox-archive-read",
  });

  const setArchived = createEnvironmentRpcCommand(runtime, {
    tag: EXODUS_INBOX_NOTIFICATION_METHODS.setArchived,
    label: "observation:inbox-archive-update",
  });

  interface ArchiveReadTarget {
    readonly environmentId: EnvironmentId;
    readonly generation: number;
    readonly input: InboxNotificationArchiveListRequest;
  }

  function ownerScope(environmentId: EnvironmentId | null, generation: number): string {
    return JSON.stringify([environmentId, generation]);
  }

  const readArchivePage = Effect.fn("InboxArchive.list")(function* ({
    environmentId,
    input,
  }: ArchiveReadTarget) {
    const registry = yield* AtomRegistry.AtomRegistry;
    if (input.kind !== "visible") return yield* readArchive.run(registry, { environmentId, input });
    const pages = yield* Effect.forEach(
      Array.from({ length: Math.ceil(input.targets.length / 128) }, (_, i) =>
        input.targets.slice(i * 128, (i + 1) * 128),
      ),
      (targets) =>
        readArchive.run(registry, { environmentId, input: { kind: "visible", targets } }).pipe(
          Effect.result,
          Effect.map((page) => ({ page, targets })),
        ),
      { concurrency: 2 },
    );
    const entries: InboxNotificationArchiveEntry[] = [];
    const unverified = new Set<ObservationDeliveryId>();
    for (const { page, targets } of pages) {
      if (Result.isSuccess(page) && page.success.kind === "visible")
        entries.push(...page.success.entries);
      else for (const target of targets) unverified.add(target.deliveryId);
    }
    return { kind: "visible" as const, entries, nextCursor: null, unverified };
  });

  // Archived observations are a guarded read; do not reuse a previous session's query or receipts.
  const guardedArchiveList = createEnvironmentQueryAtomFamily(runtime, {
    label: "observation:inbox-archive",
    execute: (input: ArchiveReadTarget) => readArchivePage(input),
    refreshTrigger: ({ environmentId, input }) =>
      archiveRevision(ownerScope(environmentId, input.generation)),
    idleTtlMs: 0,
  });

  function archiveList(target: ArchiveReadTarget) {
    return guardedArchiveList({ environmentId: target.environmentId, input: target });
  }

  return { archiveRevision, archiveList, setArchived, ownerScope };
}
