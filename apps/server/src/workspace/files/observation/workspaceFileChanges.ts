// @effect-diagnostics nodeBuiltinImport:off -- stable ledger keys must fit the collector limits.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import type { ObservationInstant } from "@exodus/contracts/observation";
import type { NormalizedObservationFactInput } from "@exodus/observation-core/collector";

import { selfWritesSince } from "../leases/selfWriteLog.ts";
import type { LiveEntry } from "./workspaceFileSnapshot.ts";
import {
  workspaceFileSummary,
  type WorkspaceFileChangeKind,
  type WorkspaceFileEntityState,
  type WorkspaceFileOrigin,
} from "./workspaceFileSource.ts";

const toPosix = (relative: string) => relative.split(NodePath.sep).join("/");

const stateOf = (
  entry: LiveEntry,
  origin: WorkspaceFileOrigin,
  present: boolean,
): WorkspaceFileEntityState => ({
  relativePath: entry.relativePath,
  byteSize: entry.byteSize,
  mtimeNs: entry.mtimeNs,
  ...(entry.digest === undefined ? {} : { digest: entry.digest }),
  origin,
  present,
  entryKind: entry.entryKind,
});

const absentState = (previous: WorkspaceFileEntityState): WorkspaceFileEntityState => ({
  ...previous,
  present: false,
});

const sameContent = (previous: WorkspaceFileEntityState, entry: LiveEntry) =>
  previous.present &&
  previous.byteSize === entry.byteSize &&
  previous.mtimeNs === entry.mtimeNs &&
  previous.entryKind === entry.entryKind &&
  (previous.digest === undefined || entry.digest === undefined || previous.digest === entry.digest);

const exodusOrigin = (
  roots: ReadonlySet<string>,
  entry: LiveEntry,
  nowMs: number,
): WorkspaceFileOrigin => {
  const matched = selfWritesSince(nowMs - 5_000).some((write) => {
    if (toPosix(write.relativePath) !== entry.relativePath) return false;
    if (!roots.has(NodePath.resolve(write.cwd))) return false;
    return write.digest === entry.digest || write.mtimeNs === entry.mtimeNs;
  });
  return matched ? "exodus_write" : "external";
};

const COLLECTOR_KEY_LIMIT = 512;

// dedupeKey and entityKey are capped at 512. A deep path, or a rename of two paths, can exceed that.
// The hash is stable across retries. The payload and state snapshot keep the real path.
const boundedCollectorKey = (value: string) =>
  value.length <= COLLECTOR_KEY_LIMIT
    ? value
    : NodeCrypto.createHash("sha256").update(value).digest("hex");

// Workspace paths are relative, so a leading slash reserves a separate key namespace.
export const workspaceEntityKey = (relativePath: string) =>
  relativePath.length <= COLLECTOR_KEY_LIMIT
    ? relativePath
    : `/sha256/${NodeCrypto.createHash("sha256").update(relativePath).digest("hex")}`;

const factFor = (
  kind: WorkspaceFileChangeKind,
  state: WorkspaceFileEntityState,
  now: ObservationInstant,
  fromPath: string | undefined,
  snapshot: boolean,
): NormalizedObservationFactInput => ({
  dedupeKey: boundedCollectorKey(
    `file:${kind}:${state.relativePath}:${state.mtimeNs}:${state.byteSize}:${fromPath ?? ""}`,
  ),
  occurredAt: now,
  summary: workspaceFileSummary(kind, state.relativePath),
  payload: {
    kind,
    relativePath: state.relativePath,
    ...(fromPath === undefined ? {} : { fromPath }),
    byteSize: state.byteSize,
    mtimeNs: state.mtimeNs,
    ...(state.digest === undefined ? {} : { digest: state.digest }),
    origin: state.origin,
    entryKind: state.entryKind,
  },
  ...(snapshot ? { entityKey: workspaceEntityKey(state.relativePath), stateSnapshot: state } : {}),
});

interface ClassifiedChange {
  readonly external: ReadonlyArray<NormalizedObservationFactInput>;
  readonly selfWrites: ReadonlyArray<WorkspaceFileEntityState>;
  readonly index: Map<string, WorkspaceFileEntityState>;
}

export const classifyWorkspaceFileChanges = (
  previous: ReadonlyMap<string, WorkspaceFileEntityState>,
  current: ReadonlyMap<string, LiveEntry>,
  readInode: (relativePath: string) => string | undefined,
  forcedRenames: ReadonlyArray<{ readonly from: string; readonly to: string }>,
  roots: ReadonlySet<string>,
  now: ObservationInstant,
  nowMs: number,
  snapshot: boolean,
  baseline?: { readonly seedUnseen: boolean; readonly inferRenames: boolean },
): ClassifiedChange => {
  const claimed = new Set<string>();
  const external: NormalizedObservationFactInput[] = [];
  const selfWrites: WorkspaceFileEntityState[] = [];
  const index = new Map(previous);
  const record = (
    kind: WorkspaceFileChangeKind,
    state: WorkspaceFileEntityState,
    fromPath?: string,
  ) => {
    index.set(state.relativePath, state);
    // A partial or legacy baseline proves only the paths already in it. Seed
    // newly discovered paths, but do not report when they first appeared.
    if (baseline?.seedUnseen && kind === "created" && !previous.has(state.relativePath)) return;
    if (fromPath !== undefined) {
      const prior = previous.get(fromPath);
      if (prior !== undefined) {
        const removed = absentState(prior);
        index.set(fromPath, removed);
        if (state.origin === "exodus_write") selfWrites.push(removed);
      }
    }
    if (state.origin === "exodus_write") {
      selfWrites.push(state);
      return;
    }
    external.push(factFor(kind, state, now, fromPath, snapshot));
  };

  for (const rename of forcedRenames) {
    const entry = current.get(rename.to);
    if (entry === undefined) continue;
    claimed.add(rename.from);
    claimed.add(rename.to);
    record("renamed", stateOf(entry, exodusOrigin(roots, entry, nowMs), true), rename.from);
  }

  const missing = [...previous.entries()].filter(
    ([relativePath, state]) =>
      state.present && !current.has(relativePath) && !claimed.has(relativePath),
  );
  // Incomplete inventories cannot prove a unique source/destination pair.
  const renameSources = baseline?.inferRenames === false ? [] : missing;
  const added =
    renameSources.length === 0
      ? []
      : [...current.entries()].filter(([relativePath]) => {
          const prior = previous.get(relativePath);
          return (prior === undefined || !prior.present) && !claimed.has(relativePath);
        });
  for (const [from, prior] of renameSources) {
    const fromIno = readInode(from);
    const matches = added.filter(([relativePath, entry]) => {
      if (claimed.has(relativePath)) return false;
      if (fromIno !== undefined && entry.ino === fromIno) return true;
      return (
        prior.digest !== undefined &&
        entry.digest === prior.digest &&
        entry.byteSize === prior.byteSize
      );
    });
    const unique =
      matches.length === 1 &&
      (fromIno !== undefined
        ? matches[0]![1].ino === fromIno
        : missing.filter(
            ([, state]) => state.digest === prior.digest && state.byteSize === prior.byteSize,
          ).length === 1);
    const match = unique ? matches[0] : undefined;
    if (match === undefined) continue;
    claimed.add(from);
    claimed.add(match[0]);
    record("renamed", stateOf(match[1], exodusOrigin(roots, match[1], nowMs), true), from);
  }

  for (const [relativePath, entry] of current) {
    if (claimed.has(relativePath)) continue;
    const prior = previous.get(relativePath);
    if (prior !== undefined && sameContent(prior, entry)) continue;
    const kind: WorkspaceFileChangeKind =
      prior === undefined || !prior.present ? "created" : "modified";
    record(kind, stateOf(entry, exodusOrigin(roots, entry, nowMs), true));
  }
  for (const [relativePath, prior] of missing) {
    if (claimed.has(relativePath)) continue;
    const selfWritten = selfWritesSince(nowMs - 5_000).some(
      (write) =>
        toPosix(write.relativePath) === relativePath && roots.has(NodePath.resolve(write.cwd)),
    );
    const removed = absentState({ ...prior, origin: selfWritten ? "exodus_write" : "external" });
    index.set(relativePath, removed);
    if (selfWritten) selfWrites.push(removed);
    else external.push(factFor("deleted", removed, now, undefined, snapshot));
  }
  return { external, selfWrites, index };
};
