import {
  createEnvironmentRpcCommand,
  createEnvironmentQueryAtomFamily,
  environmentSessionGenerationAtom,
} from "@exodus/client-runtime/transport/rpc";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  type InboxNotificationArchiveEntry,
  type InboxNotificationArchiveListRequest,
  type InboxNotificationArchiveTarget,
  type InboxNotificationReference,
} from "@exodus/contracts/observation";
import type { EnvironmentId, ObservationDeliveryId } from "@exodus/contracts/protocol/identity";
import { EXODUS_INBOX_NOTIFICATION_METHODS } from "@exodus/contracts/protocol/rpc";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { Atom, AtomRegistry } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useContext } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentScope } from "~/environments/access";
import { useEnvironment } from "~/environments/environments";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import type { InboxActivityEntry } from "./inboxTypes";
import { hasExactObservation } from "./sources/inboxSourceAccess";

const idleGeneration = Atom.make(0);
const archiveRevision = Atom.family((_ownerScope: string) => Atom.make(0));
const recentReceipts = Atom.family((_ownerScope: string) =>
  Atom.make<ReadonlyMap<ObservationDeliveryId, InboxNotificationArchiveEntry>>(new Map()),
);

function sameNotification(
  left: InboxNotificationReference,
  right: InboxNotificationReference,
): boolean {
  return (
    left.deliveryId === right.deliveryId &&
    left.eventId === right.eventId &&
    left.sourceRef.sourceId === right.sourceRef.sourceId &&
    left.sourceRef.revision === right.sourceRef.revision
  );
}

function sameTarget(
  left: InboxNotificationArchiveTarget,
  right: InboxNotificationArchiveTarget,
): boolean {
  return left.collectionGeneration === right.collectionGeneration && sameNotification(left, right);
}

function reconcileReceipt(
  entry: InboxNotificationArchiveEntry,
  cached: ReadonlyMap<ObservationDeliveryId, InboxNotificationArchiveEntry>,
): InboxNotificationArchiveEntry {
  const receipt = cached.get(entry.target.deliveryId);
  return receipt &&
    receipt.subscriptionId === entry.subscriptionId &&
    sameTarget(receipt.target, entry.target) &&
    (receipt.version ?? 0) > (entry.version ?? 0)
    ? receipt
    : entry;
}

const readArchive = createEnvironmentRpcCommand(connectionAtomRuntime, {
  tag: EXODUS_INBOX_NOTIFICATION_METHODS.list,
  label: "observation:inbox-archive-read",
});

const setArchived = createEnvironmentRpcCommand(connectionAtomRuntime, {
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
const guardedArchiveList = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "observation:inbox-archive",
  execute: (input: ArchiveReadTarget) => readArchivePage(input),
  refreshTrigger: ({ environmentId, input }) =>
    archiveRevision(ownerScope(environmentId, input.generation)),
  idleTtlMs: 0,
});

function archiveList(target: ArchiveReadTarget) {
  return guardedArchiveList({ environmentId: target.environmentId, input: target });
}

function insertReceipt(
  current: ReadonlyMap<ObservationDeliveryId, InboxNotificationArchiveEntry>,
  entry: InboxNotificationArchiveEntry,
) {
  if ((current.get(entry.target.deliveryId)?.version ?? 0) > (entry.version ?? 0)) return current;
  const next = new Map(current);
  next.delete(entry.target.deliveryId);
  next.set(entry.target.deliveryId, entry);
  for (const id of next.keys()) {
    if (next.size <= 256) break;
    next.delete(id);
  }
  return next;
}

export type SaveArchive = (
  entry: InboxNotificationArchiveEntry,
  archived: boolean,
) => Promise<"ok" | "conflict" | "failed">;

export function useInboxSession(environmentId: EnvironmentId | null) {
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const target = connected && canOperate ? environmentId : null;
  const generationAtom =
    environmentId === null
      ? idleGeneration
      : environmentSessionGenerationAtom(connectionAtomRuntime, environmentId);
  const generation = useAtomValue(generationAtom);
  const scope = ownerScope(target, generation);
  return { target, generationAtom, generation, scope };
}

export function useInboxNotificationArchive(
  environmentId: EnvironmentId | null,
  activity: readonly InboxActivityEntry[],
) {
  const resolve = useMessages();
  const { target, generationAtom, generation, scope } = useInboxSession(environmentId);
  const registry = useContext(RegistryContext);
  const refs = new Map<ObservationDeliveryId, InboxNotificationReference>();
  const subscriptions = new Map<
    ObservationDeliveryId,
    InboxNotificationArchiveEntry["subscriptionId"]
  >();
  for (const item of activity) {
    const ref = item.inboxNotification;
    if (ref && item.inboxObservationTarget && hasExactObservation(item)) {
      refs.set(ref.deliveryId, ref);
      subscriptions.set(ref.deliveryId, item.inboxObservationTarget.subscriptionId);
    }
  }
  const targets = [...refs.values()].sort((a, b) => a.deliveryId.localeCompare(b.deliveryId));
  const query = useEnvironmentQuery(
    target === null || generation === 0
      ? null
      : archiveList({ environmentId: target, generation, input: { kind: "visible", targets } }),
    resolve,
  );
  const receipts = useAtomValue(recentReceipts(scope));
  const write = useAtomCommand(setArchived, { reportFailure: false });
  const canArchive = query.isSuccess && query.data?.kind === "visible";
  const verified = new Map<ObservationDeliveryId, InboxNotificationArchiveEntry>();
  const unverified = query.data && "unverified" in query.data ? query.data.unverified : null;
  if (canArchive && query.data?.kind === "visible") {
    for (const entry of query.data.entries) {
      const ref = refs.get(entry.target.deliveryId);
      if (
        ref &&
        subscriptions.get(ref.deliveryId) === entry.subscriptionId &&
        sameNotification(ref, entry.target)
      ) {
        verified.set(ref.deliveryId, reconcileReceipt(entry, receipts));
      }
    }
  }
  // A verified archived row stops appearing in Inbox only; the Activity Feed is not mutated.
  const visible = activity.filter((item) => {
    const ref = item.inboxNotification;
    if (!ref || !refs.has(ref.deliveryId)) return true;
    if (target === null) return false;
    const recent = receipts.get(ref.deliveryId);
    const recorded = verified.get(ref.deliveryId);
    if (recorded) return recorded.archivedAt === null;
    if (canArchive && !unverified?.has(ref.deliveryId)) return true;
    // An unavailable page is not an unarchived row. Keep other pages and exact recent receipts.
    return (
      recent !== undefined &&
      sameNotification(ref, recent.target) &&
      subscriptions.get(ref.deliveryId) === recent.subscriptionId &&
      recent.archivedAt === null
    );
  });

  const save: SaveArchive = async (entry, archived) => {
    if (
      target === null ||
      !verified.has(entry.target.deliveryId) ||
      registry.get(generationAtom) !== generation
    )
      return "failed";
    const result = await write({
      environmentId: target,
      input: { target: entry.target, archived, expectedVersion: entry.version },
    });
    if (registry.get(generationAtom) !== generation || result._tag !== "Success") return "failed";
    const response = result.value;
    const confirmed =
      response.kind === "ok" &&
      entry.subscriptionId === response.entry.subscriptionId &&
      sameTarget(entry.target, response.entry.target) &&
      archived === (response.entry.archivedAt !== null);
    if (confirmed && response.kind === "ok") {
      registry.update(recentReceipts(scope), (current) => insertReceipt(current, response.entry));
    }
    registry.update(archiveRevision(scope), (revision) => revision + 1);
    return confirmed ? "ok" : response.kind === "version_conflict" ? "conflict" : "failed";
  };

  return {
    environmentId: canArchive ? target : null,
    generation,
    visible,
    verified,
    save,
  } as const;
}

export function useArchivedInboxNotifications(
  environmentId: EnvironmentId,
  generation: number,
  after: string | null,
) {
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    archiveList({
      environmentId,
      generation,
      input: { kind: "archived", ...(after === null ? {} : { after }) },
    }),
    resolve,
  );
  const receipts = useAtomValue(recentReceipts(ownerScope(environmentId, generation)));
  const page = query.data?.kind === "archived" ? query.data : null;
  return {
    entries: (page?.entries ?? [])
      .map((entry) => reconcileReceipt(entry, receipts))
      .filter((entry) => entry.archivedAt !== null),
    nextCursor: page?.nextCursor ?? null,
    status:
      query.error || (query.data !== null && page === null) ? "error" : page ? "ready" : "loading",
    retry: query.refresh,
  } as const;
}
