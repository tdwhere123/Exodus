import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ProviderRef,
  OrchestrationV2ProviderTurn,
} from "@exodus/contracts/execution";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { piRecordField as recordField, piRecordString as recordString } from "../protocol/rpc.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");
const decodeSessionLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function unprovableForkBoundary() {
  return new ProviderAdapter.ProviderAdapterProtocolError({
    driver: PI_DRIVER_KIND,
    detail: "Pi could not prove the closed native fork boundary in the source session tree",
  });
}

function providerRef(
  nativeId: string,
  strength: "strong" | "weak" = "strong",
): OrchestrationV2ProviderRef {
  return { driver: PI_DRIVER_KIND, nativeId, strength };
}

export interface PiSessionEntry {
  readonly parentId: string | null;
  readonly isUserMessage: boolean;
  /** Pi's `timestamp` as epoch milliseconds; null when missing or unparsable. */
  readonly timestamp: number | null;
}

export interface PiSessionListing {
  readonly entries: ReadonlyMap<string, PiSessionEntry>;
  readonly leafId: string | null;
}

export interface PiBranchWalk {
  readonly entryCount: number;
  readonly userEntryIds: ReadonlyArray<string>;
  readonly reachedStop: boolean;
}

export interface PiTurnTreeRefs {
  /** Omitted keeps the synthetic ref; null means the turn left nothing on the active branch. */
  readonly nativeTurnRef: OrchestrationV2ProviderRef | null | undefined;
  readonly leafId: string | null;
  readonly retainedNativeTurnIds: ReadonlyArray<string> | undefined;
}

export interface PiSessionTreeCursor {
  readonly lastKnownLeaf: string | null;
  readonly stale: boolean;
}

export const INITIAL_PI_SESSION_TREE_CURSOR: PiSessionTreeCursor = {
  lastKnownLeaf: null,
  stale: false,
};

export function piSessionTreeCursor(entriesData: unknown): PiSessionTreeCursor {
  return {
    lastKnownLeaf: recordString(entriesData, "leafId") ?? null,
    stale: entriesData === undefined,
  };
}

export function piSessionListing(data: unknown): PiSessionListing | null {
  const leafId = recordField(data, "leafId");
  const entries = piSessionEntries(recordField(data, "entries"));
  return entries !== null && (typeof leafId === "string" || leafId === null)
    ? { entries, leafId }
    : null;
}

function piSessionEntries(entries: unknown): ReadonlyMap<string, PiSessionEntry> | null {
  if (!Array.isArray(entries)) return null;
  const byId = new Map<string, PiSessionEntry>();
  for (const raw of entries) {
    const entry = readPiSessionEntry(raw);
    if (entry === null || byId.has(entry[0])) return null;
    byId.set(...entry);
  }
  return byId;
}

function readPiSessionEntry(entry: unknown): [string, PiSessionEntry] | null {
  const id = recordString(entry, "id");
  const parentId = recordField(entry, "parentId");
  if (id === undefined || (parentId !== null && typeof parentId !== "string")) return null;
  const timestamp = recordString(entry, "timestamp");
  return [
    id,
    {
      parentId,
      isUserMessage:
        recordField(entry, "type") === "message" &&
        recordString(recordField(entry, "message"), "role") === "user",
      timestamp:
        timestamp === undefined
          ? null
          : Option.getOrNull(Option.map(DateTime.make(timestamp), DateTime.toEpochMillis)),
    },
  ];
}

function piUserEntryInWindow(entry: PiSessionEntry | undefined, from: number, to: number): boolean {
  return (
    entry?.isUserMessage === true &&
    entry.timestamp !== null &&
    entry.timestamp >= from &&
    entry.timestamp <= to
  );
}

function piTurnEntryId(turn: OrchestrationV2ProviderTurn | null | undefined): string | undefined {
  const ref = turn?.nativeTurnRef;
  return ref?.strength === "strong" ? (ref.nativeId ?? undefined) : undefined;
}

export function walkPiBranch(
  entries: ReadonlyMap<string, PiSessionEntry>,
  leafId: string | null,
  stopAt: string | null,
): PiBranchWalk | null {
  const visited = new Set<string>();
  const userEntryIds: Array<string> = [];
  let current = leafId;
  while (current !== null && current !== stopAt) {
    const entry = entries.get(current);
    if (entry === undefined) break;
    if (visited.has(current)) return null;
    visited.add(current);
    if (entry.isUserMessage) userEntryIds.push(current);
    current = entry.parentId;
  }
  return { entryCount: visited.size, userEntryIds, reachedStop: current === stopAt };
}

/**
 * `get_entries` includes abandoned branches in append order, so turn boundaries and native
 * rewind detection follow `leafId` -> `parentId` ancestry instead.
 */
export const capturePiTurnTreeRefs = Effect.fn("PiSessionTree.captureTurnRefs")(function* <E>(
  cursor: PiSessionTreeCursor,
  readEntries: (since: string | null) => Effect.Effect<unknown, E>,
): Effect.fn.Return<{
  readonly cursor: PiSessionTreeCursor;
  readonly refs: PiTurnTreeRefs | null;
}> {
  const readListing = (since: string | null) =>
    readEntries(since).pipe(
      Effect.map(piSessionListing),
      Effect.orElseSucceed(() => null),
    );
  const cursorWasStale = cursor.stale;
  const previousLeaf = cursor.lastKnownLeaf;
  const fullListing = cursorWasStale || previousLeaf === null;
  const listing = yield* readListing(fullListing ? null : previousLeaf);
  const turnWalk =
    listing === null ? null : walkPiBranch(listing.entries, listing.leafId, previousLeaf);
  const rewound = turnWalk !== null && previousLeaf !== null && !turnWalk.reachedStop;
  // `since` ends at the previous leaf; rewound ancestry requires the whole tree.
  const tree = rewound && !fullListing ? yield* readListing(null) : listing;
  if (listing === null || turnWalk === null || tree === null) {
    return {
      // Failed get_entries leaves an untrustworthy turn boundary; re-sync the cursor on next capture.
      cursor: { lastKnownLeaf: previousLeaf, stale: true },
      refs: null,
    };
  }
  const turnStartEntryId = turnWalk.userEntryIds.at(-1);
  // Only a complete acyclic root walk proves all survivors.
  // The old leaf must remain in this tree to prove rewind rather than session replacement.
  const branch =
    rewound && previousLeaf !== null && tree.entries.has(previousLeaf)
      ? walkPiBranch(tree.entries, listing.leafId, null)
      : undefined;
  return {
    cursor: { lastKnownLeaf: listing.leafId, stale: false },
    refs: {
      // Stale cursors span earlier turns; keep a synthetic ref to avoid rolling back too far.
      nativeTurnRef: cursorWasStale
        ? undefined
        : turnStartEntryId !== undefined
          ? providerRef(turnStartEntryId)
          : turnWalk.entryCount === 0
            ? null
            : undefined,
      leafId: listing.leafId,
      retainedNativeTurnIds: branch?.reachedStop === true ? branch.userEntryIds : undefined,
    },
  };
});

// A workspace handoff restarts Pi in a new cwd, but the session header still names the old one.
export const piSessionHeaderNamesCwd = Effect.fn("PiSessionTree.headerNamesCwd")(function* (
  sessionFile: string,
  cwd: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const header = yield* Effect.gen(function* () {
    const file = yield* fileSystem.open(sessionFile);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    while (text.length <= 1_048_576) {
      const chunk = yield* file.readAlloc(4096);
      if (Option.isNone(chunk)) {
        return (
          text +
          (yield* Effect.try({
            try: () => decoder.decode(),
            catch: (cause) =>
              new ProviderAdapter.ProviderAdapterProtocolError({
                driver: PI_DRIVER_KIND,
                detail: "Could not decode Pi session header",
                cause,
              }),
          }))
        );
      }
      const newline = chunk.value.indexOf(10);
      const bytes = newline < 0 ? chunk.value : chunk.value.subarray(0, newline);
      text += yield* Effect.try({
        try: () => decoder.decode(bytes, { stream: newline < 0 }),
        catch: (cause) =>
          new ProviderAdapter.ProviderAdapterProtocolError({
            driver: PI_DRIVER_KIND,
            detail: "Could not decode Pi session header",
            cause,
          }),
      });
      if (newline >= 0) return text;
    }
    return undefined;
  }).pipe(
    Effect.scoped,
    Effect.mapError(
      (cause) =>
        new ProviderAdapter.ProviderAdapterProtocolError({
          driver: PI_DRIVER_KIND,
          detail: "Could not read Pi session header",
          cause,
        }),
    ),
  );
  const record =
    header === undefined ? undefined : Option.getOrUndefined(decodeSessionLine(header));
  const sessionCwd = recordString(record, "cwd");
  if (recordField(record, "type") !== "session" || !sessionCwd?.trim()) {
    return yield* new ProviderAdapter.ProviderAdapterProtocolError({
      driver: PI_DRIVER_KIND,
      detail: "Cannot establish cwd from the Pi session header",
    });
  }
  if (sessionCwd === cwd) return true;
  const realCwd = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
  return sessionCwd === realCwd;
});

// Untraced: per-file helper sharing the enclosing findHistoricalPiForkSession span.
const readPiSessionFileListing = Effect.fnUntraced(function* (
  file: string,
  strict = false,
): Effect.fn.Return<PiSessionListing | null, never, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const entries = new Map<string, PiSessionEntry>();
  let leafId: string | null = null;
  let first = true;
  let valid = true;
  const readable = yield* fileSystem.stream(file).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      Effect.sync(() => {
        const data = Option.getOrUndefined(decodeSessionLine(line));
        if (first) {
          first = false;
          if (strict) {
            valid = recordField(data, "type") === "session" && recordString(data, "id") != null;
            return;
          }
        }
        const entry = readPiSessionEntry(data);
        if (strict && line.trim() !== "" && (entry === null || entries.has(entry[0]))) {
          valid = false;
        }
        if (entry === null) return;
        const [id, value] = entry;
        entries.set(id, value);
        leafId = id;
      }),
    ),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  return readable && valid && (!strict || !first) ? { entries, leafId } : null;
});

// Old records hold entry IDs without a session file. Recover only when both
// timestamped user entries are on the same branch in a sibling session.
export const findHistoricalPiForkSession = Effect.fn("PiSessionTree.findHistoricalForkSession")(
  function* (currentFile: string, boundary: Extract<PiForkBoundary, { type: "entry" }>) {
    const targetId = piTurnEntryId(boundary.target);
    const startedAt = boundary.target?.startedAt;
    const completedAt = boundary.target?.completedAt;
    const boundaryEnd = boundary.turn.completedAt;
    if (
      targetId === undefined ||
      startedAt == null ||
      completedAt == null ||
      boundaryEnd === null
    ) {
      return undefined;
    }
    const from = DateTime.toEpochMillis(startedAt);
    const between = DateTime.toEpochMillis(completedAt);
    const to = DateTime.toEpochMillis(boundaryEnd);
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.dirname(currentFile);
    const siblings = yield* fileSystem
      .readDirectoryEntries(dir)
      .pipe(Effect.orElseSucceed(() => []));
    const files = siblings
      .filter((entry) => entry.type === "File" && entry.name.endsWith(".jsonl"))
      .map((entry) => path.join(dir, entry.name))
      .sort()
      .reverse();
    for (const file of files) {
      if (file === currentFile) continue;
      const listing = yield* readPiSessionFileListing(file);
      if (
        listing !== null &&
        piUserEntryInWindow(listing.entries.get(targetId), from, between) &&
        piUserEntryInWindow(listing.entries.get(boundary.entryId), between, to) &&
        walkPiBranch(listing.entries, listing.leafId, boundary.entryId)?.reachedStop === true &&
        walkPiBranch(listing.entries, boundary.entryId, targetId)?.reachedStop === true
      ) {
        return file;
      }
    }
    return undefined;
  },
);

export type PiForkBoundary =
  | {
      readonly type: "entry";
      readonly entryId: string;
      readonly turn: OrchestrationV2ProviderTurn;
      readonly target: OrchestrationV2ProviderTurn | null;
    }
  | { readonly type: "nothing" }
  | {
      readonly type: "uncaptured";
      readonly turn: OrchestrationV2ProviderTurn;
      readonly target: OrchestrationV2ProviderTurn | null;
    };

/**
 * Turns without a ref left nothing on the active branch, so the boundary is the first discarded
 * turn that has one. `uncaptured` is a boundary turn still carrying its synthetic ref (only
 * `capturePiTurnTreeRefs` records strong ones); `piForkEntry` locates it in the session tree.
 */
export function piForkBoundary(input: {
  readonly target:
    | { readonly type: "thread_start" }
    | { readonly type: "provider_turn"; readonly providerTurn: OrchestrationV2ProviderTurn };
  readonly providerThreadTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  /** Only turns recorded in this session can bound a fork from it. */
  readonly sessionFile?: string | undefined;
}): PiForkBoundary {
  const target = input.target.type === "thread_start" ? null : input.target.providerTurn;
  const boundary = input.providerThreadTurns
    .filter(
      (turn) =>
        turn.ordinal > (target?.ordinal ?? 0) &&
        turn.nativeTurnRef !== null &&
        (input.sessionFile === undefined || turn.nativeThreadRef?.nativeId === input.sessionFile),
    )
    .sort((a, b) => a.ordinal - b.ordinal)[0];
  const ref = boundary?.nativeTurnRef;
  if (boundary === undefined || ref == null) return { type: "nothing" };
  return ref.strength === "strong" && ref.nativeId !== null
    ? { type: "entry", entryId: ref.nativeId, turn: boundary, target }
    : { type: "uncaptured", turn: boundary, target };
}

interface PiStrictForkCut {
  readonly sessionFile: string;
  readonly boundary: Extract<PiForkBoundary, { type: "entry" }>;
}

export function provesPiForkCut(
  listing: PiSessionListing | null,
  boundary: PiStrictForkCut["boundary"],
): boolean {
  const targetId = piTurnEntryId(boundary.target);
  const completedAt = boundary.target?.completedAt;
  if (
    listing === null ||
    targetId === undefined ||
    targetId === boundary.entryId ||
    completedAt == null
  ) {
    return false;
  }
  const closedAt = DateTime.toEpochMillis(completedAt);
  const throughCut = walkPiBranch(listing.entries, boundary.entryId, targetId);
  return (
    listing.entries.get(targetId)?.isUserMessage === true &&
    piUserEntryInWindow(listing.entries.get(boundary.entryId), closedAt, Infinity) &&
    walkPiBranch(listing.entries, listing.leafId, null)?.reachedStop === true &&
    walkPiBranch(listing.entries, listing.leafId, boundary.entryId)?.reachedStop === true &&
    throughCut?.reachedStop === true &&
    // Earlier steering entries can belong to the selected turn. A later user entry means
    // the proposed boundary skipped an intervening turn, even if its projection lacks a ref.
    throughCut.userEntryIds.slice(1).every((id) => {
      const timestamp = listing.entries.get(id)?.timestamp;
      return timestamp != null && timestamp < closedAt;
    })
  );
}

export const provePiStrictForkCut = Effect.fn("PiSessionTree.proveStrictForkCut")(function* (
  target: OrchestrationV2ProviderTurn,
  providerThreadTurns: ReadonlyArray<OrchestrationV2ProviderTurn>,
) {
  const session = target.nativeThreadRef;
  if (
    target.status !== "completed" ||
    target.completedAt === null ||
    target.promptDropped === true ||
    session?.driver !== PI_DRIVER_KIND ||
    session.strength !== "strong" ||
    session.nativeId === null ||
    target.nativeTurnRef?.driver !== PI_DRIVER_KIND ||
    piTurnEntryId(target) === undefined
  ) {
    return yield* unprovableForkBoundary();
  }
  const boundary = piForkBoundary({
    target: { type: "provider_turn", providerTurn: target },
    providerThreadTurns: providerThreadTurns.filter(
      (turn) => turn.providerThreadId === target.providerThreadId,
    ),
    sessionFile: session.nativeId,
  });
  if (boundary.type !== "entry" || boundary.turn.nativeTurnRef?.driver !== PI_DRIVER_KIND) {
    return yield* unprovableForkBoundary();
  }
  const listing = yield* readPiSessionFileListing(session.nativeId, true);
  if (!provesPiForkCut(listing, boundary)) return yield* unprovableForkBoundary();
  return { sessionFile: session.nativeId, boundary } satisfies PiStrictForkCut;
});

export type PiForkThreadInput = ProviderAdapter.ProviderAdapterV2ForkThreadInput & {
  readonly strictNativeFork?: boolean;
  readonly expectedForkCut?: { readonly sessionFile: string; readonly entryId: string };
};

export const preparePiForkSource = Effect.fn("PiSessionTree.prepareForkSource")(function* (
  input: PiForkThreadInput,
) {
  const source = input.sourceProviderThread;
  const currentFile = source.nativeThreadRef?.nativeId;
  if (currentFile == null) {
    return yield* new ProviderAdapter.ProviderAdapterProtocolError({
      driver: PI_DRIVER_KIND,
      detail: "Pi fork source has no session file",
    });
  }
  const turns = (input.sourceProviderTurns ?? []).filter(
    (turn) => turn.providerThreadId === source.id,
  );
  const target = turns.find((turn) => turn.id === input.providerTurnId);
  if (target === undefined && (input.providerTurnId !== undefined || input.strictNativeFork)) {
    return yield* new ProviderAdapter.ProviderAdapterProtocolError({
      driver: PI_DRIVER_KIND,
      detail: "Pi fork target turn is missing",
    });
  }
  if (input.strictNativeFork && target !== undefined) {
    const cut = yield* provePiStrictForkCut(target, turns);
    if (
      input.expectedForkCut !== undefined &&
      (cut.sessionFile !== input.expectedForkCut.sessionFile ||
        cut.boundary.entryId !== input.expectedForkCut.entryId)
    ) {
      return yield* unprovableForkBoundary();
    }
    return { ...cut, currentFile, allowHistoricalSearch: false };
  }
  const targetFile = target?.nativeThreadRef?.nativeId ?? undefined;
  const boundary: PiForkBoundary =
    target === undefined
      ? { type: "nothing" }
      : piForkBoundary({
          target: { type: "provider_turn", providerTurn: target },
          providerThreadTurns: turns,
          sessionFile: targetFile,
        });
  const boundaryFile =
    boundary.type === "nothing" ? undefined : boundary.turn.nativeThreadRef?.nativeId;
  return {
    sessionFile: targetFile ?? boundaryFile ?? currentFile,
    boundary,
    currentFile,
    allowHistoricalSearch: boundaryFile == null,
  };
});

/** Reads the session tree only for an uncaptured boundary. */
export function piForkEntry<E>(
  boundary: Exclude<PiForkBoundary, { type: "nothing" }>,
  providerThreadCreatedAt: DateTime.Utc,
  readEntries: Effect.Effect<unknown, E>,
): Effect.Effect<string, E | ProviderAdapter.ProviderAdapterProtocolError> {
  if (boundary.type === "entry") return Effect.succeed(boundary.entryId);
  return readEntries.pipe(
    Effect.flatMap((data) => {
      const listing = piSessionListing(data);
      const entryId =
        listing === null
          ? undefined
          : piUncapturedForkEntry(listing, boundary, providerThreadCreatedAt);
      return entryId === undefined
        ? Effect.fail(
            new ProviderAdapter.ProviderAdapterProtocolError({
              driver: PI_DRIVER_KIND,
              detail: `Pi turn ${boundary.turn.ordinal} has no captured session-tree entry and none was found in the session tree`,
            }),
          )
        : Effect.succeed(entryId);
    }),
  );
}

/**
 * Pi shares the server clock. An adopted wake can precede its Exodus turn, so search from the target
 * turn's end through the boundary turn's end. A boundary turn still running has no end yet, so
 * the window stays open through the tree read. At thread start, use the earlier of thread
 * creation and turn start to include adopted wakes while preserving inherited session history.
 */
function piUncapturedForkEntry(
  listing: PiSessionListing,
  boundary: Extract<PiForkBoundary, { type: "uncaptured" }>,
  providerThreadCreatedAt: DateTime.Utc,
): string | undefined {
  const { startedAt, completedAt } = boundary.turn;
  if (startedAt === null) return undefined;
  const from =
    boundary.target === null
      ? Math.min(DateTime.toEpochMillis(providerThreadCreatedAt), DateTime.toEpochMillis(startedAt))
      : DateTime.toEpochMillis(boundary.target.completedAt ?? startedAt);
  const to = completedAt === null ? Infinity : DateTime.toEpochMillis(completedAt);
  const targetRef = boundary.target?.nativeTurnRef;
  const stopAt = targetRef?.strength === "strong" ? targetRef.nativeId : null;
  if (stopAt !== null && !listing.entries.has(stopAt)) return undefined;
  const walk = walkPiBranch(listing.entries, listing.leafId, stopAt);
  if (walk === null || !walk.reachedStop) return undefined;
  let earliest: string | undefined;
  for (const id of walk.userEntryIds) {
    const timestamp = listing.entries.get(id)?.timestamp;
    if (timestamp == null) return undefined;
    if (timestamp >= from && timestamp <= to) earliest = id;
  }
  return earliest;
}
