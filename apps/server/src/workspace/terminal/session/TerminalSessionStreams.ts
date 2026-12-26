import {
  retainedTerminalHistory,
  TerminalNotRunningError,
  TerminalWriteError,
  type TerminalAttachInput,
  type TerminalAttachStreamEvent,
  type TerminalClearInput,
  type TerminalError,
  type TerminalEvent,
  type TerminalMetadataStreamEvent,
  type TerminalObserveInput,
  type TerminalResizeInput,
  type TerminalSessionSnapshot,
  type TerminalWriteInput,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as PtyAdapter from "@exodus/shared/PtyAdapter";
import { terminalOutputStream } from "../OutputProtocol.ts";
import type { TerminalHistoryStore } from "../TerminalHistoryStore.ts";
import {
  advanceEventSequence,
  isDuplicateAttachSnapshotEvent,
  shouldPublishTerminalMetadataEvent,
  snapshot,
  summary,
  terminalEventToAttachEvent,
  toSessionKey,
  type TerminalGrid,
  type TerminalSessionAccess,
  type TerminalViewers,
} from "../TerminalSession.ts";
import type { TerminalSessionLifecycle } from "./TerminalSessionLifecycle.ts";

export function makeTerminalSessionStreams(input: {
  readonly managerId: string;
  readonly access: TerminalSessionAccess;
  readonly viewers: TerminalViewers;
  readonly lifecycle: TerminalSessionLifecycle;
  readonly historyStore: TerminalHistoryStore;
  readonly publishEvent: (event: TerminalEvent) => Effect.Effect<void>;
  readonly runFork: <A, E>(effect: Effect.Effect<A, E>) => unknown;
  readonly terminalEventListeners: Set<(event: TerminalEvent) => Effect.Effect<void>>;
}) {
  const {
    managerId,
    access,
    viewers,
    lifecycle,
    historyStore,
    publishEvent,
    runFork,
    terminalEventListeners,
  } = input;
  const { withThreadLock, getSession, requireSession, readManagerState } = access;
  const {
    retainViewer,
    releaseViewer,
    acceptsQueryReply,
    sharedViewerGrid,
    applySharedGrid,
    resizeSession,
    nextAnonymousViewerId,
    terminalViewers,
  } = viewers;

  const subscribe = (
    listener: (event: TerminalEvent) => Effect.Effect<void>,
    registerCleanup?: (stop: () => void) => void,
  ) =>
    Effect.sync(() => {
      terminalEventListeners.add(listener);
      const stop = () => {
        terminalEventListeners.delete(listener);
      };
      // Transfer ownership before an interrupt can discard the returned handle.
      registerCleanup?.(stop);
      return stop;
    });

  const streamSession = (
    observeInput: TerminalObserveInput,
    initial: Effect.Effect<TerminalSessionSnapshot | null, TerminalError>,
    listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
    registerCleanup?: (stop: () => void) => void,
  ) => {
    let unsubscribe: (() => void) | null = null;
    const stop = () => {
      unsubscribe?.();
      unsubscribe = null;
    };

    return Effect.gen(function* () {
      const bufferedEvents: TerminalEvent[] = [];
      let deliverLive = false;
      let snapshotFloor: number | null = null;

      // Subscribe after taking the lock so contention cannot accumulate an unbounded replay.
      yield* subscribe(
        (event) => {
          if (
            event.threadId !== observeInput.threadId ||
            event.terminalId !== observeInput.terminalId
          ) {
            return Effect.void;
          }

          if (!deliverLive) {
            bufferedEvents.push(event);
            return Effect.void;
          }

          // Fanout can finish after a snapshot that already includes the event.
          // Keep only its sequence, not its history, until the session changes.
          if (snapshotFloor !== null) {
            if (
              event.type === "started" ||
              event.type === "restarted" ||
              event.type === "error" ||
              event.type === "closed"
            ) {
              snapshotFloor = null;
            } else if (typeof event.sequence === "number" && event.sequence <= snapshotFloor) {
              return Effect.void;
            }
          }

          const attachEvent = terminalEventToAttachEvent(event);
          return listener(attachEvent);
        },
        (cleanup) => {
          unsubscribe = cleanup;
          registerCleanup?.(stop);
        },
      );

      const initialSnapshot = yield* initial;

      yield* listener(
        initialSnapshot === null
          ? { type: "closed", threadId: observeInput.threadId, terminalId: observeInput.terminalId }
          : { type: "snapshot", snapshot: initialSnapshot },
      );

      for (const event of bufferedEvents) {
        if (initialSnapshot !== null && isDuplicateAttachSnapshotEvent(event, initialSnapshot)) {
          continue;
        }

        const attachEvent = terminalEventToAttachEvent(event);
        yield* listener(attachEvent);
      }
      // The live listener keeps this closure, so release replayed output.
      bufferedEvents.length = 0;

      snapshotFloor = initialSnapshot?.sequence ?? null;
      deliverLive = true;
      return stop;
    }).pipe(
      (effect) => withThreadLock(observeInput.threadId, effect),
      Effect.onError(() => Effect.sync(stop)),
    );
  };

  const retainViewerOnce = (
    observeInput: TerminalObserveInput,
    viewer: string,
    grid: TerminalGrid | null,
  ) => {
    const sessionKey = toSessionKey(observeInput.threadId, observeInput.terminalId);
    retainViewer(sessionKey, viewer, grid);
    let retained = true;
    return () => {
      if (!retained) return;
      retained = false;
      if (releaseViewer(sessionKey, viewer)) {
        runFork(
          withThreadLock(
            observeInput.threadId,
            applySharedGrid(observeInput.threadId, observeInput.terminalId),
          ),
        );
      }
    };
  };

  const attachStream = (
    attachInput: TerminalAttachInput,
    listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
    registerCleanup?: (stop: () => void) => void,
    viewerId?: string,
  ) => {
    const viewer = viewerId ?? nextAnonymousViewerId();
    let detach = () => {};
    const initial = Effect.suspend(() => {
      detach = retainViewerOnce(
        attachInput,
        viewer,
        attachInput.cols !== undefined && attachInput.rows !== undefined
          ? { cols: attachInput.cols, rows: attachInput.rows }
          : null,
      );
      return lifecycle.openOrAttachForStream(attachInput);
    });
    return streamSession(
      attachInput,
      initial,
      listener,
      registerCleanup &&
        ((stop) =>
          registerCleanup(() => {
            stop();
            detach();
          })),
    ).pipe(
      Effect.map((stop) => () => {
        stop();
        detach();
      }),
      Effect.onError(() => Effect.sync(detach)),
    );
  };

  const observeStream = (
    observeInput: TerminalObserveInput,
    listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
    registerCleanup?: (stop: () => void) => void,
  ) =>
    streamSession(
      observeInput,
      requireSession(observeInput.threadId, observeInput.terminalId).pipe(Effect.map(snapshot)),
      listener,
      registerCleanup,
    );

  const resyncStream = (
    observeInput: TerminalObserveInput,
    listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
    registerCleanup?: (stop: () => void) => void,
  ) =>
    streamSession(
      observeInput,
      getSession(observeInput.threadId, observeInput.terminalId).pipe(
        Effect.map((session) => (Option.isSome(session) ? snapshot(session.value) : null)),
      ),
      listener,
      registerCleanup,
    );

  const attachOutputStream = (
    attachInput: TerminalAttachInput,
    viewerId: string,
  ): Stream.Stream<TerminalAttachStreamEvent, TerminalError> => {
    const { maxHistoryBytes } = attachInput;
    const retained = (listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>) =>
      maxHistoryBytes === undefined
        ? listener
        : (event: TerminalAttachStreamEvent) =>
            listener(
              "snapshot" in event
                ? {
                    ...event,
                    snapshot: {
                      ...event.snapshot,
                      history: retainedTerminalHistory(event.snapshot.history, maxHistoryBytes),
                    },
                  }
                : event,
            );
    return Stream.unwrap(
      Effect.acquireRelease(
        Effect.sync(() => retainViewerOnce(attachInput, viewerId, null)),
        (release) => Effect.sync(release),
      ).pipe(
        Effect.as(
          terminalOutputStream(
            (listener, registerCleanup) =>
              attachStream(attachInput, retained(listener), registerCleanup, viewerId),
            (listener, registerCleanup) =>
              resyncStream(attachInput, retained(listener), registerCleanup),
          ),
        ),
      ),
    );
  };

  const readAllTerminalMetadata = () =>
    readManagerState.pipe(
      Effect.map((state) =>
        [...state.sessions.values()]
          .map(summary)
          .sort(
            (left, right) =>
              right.updatedAt.localeCompare(left.updatedAt) ||
              left.threadId.localeCompare(right.threadId) ||
              left.terminalId.localeCompare(right.terminalId),
          ),
      ),
    );

  const readTerminalMetadata = (metadataInput: {
    readonly threadId: string;
    readonly terminalId: string;
  }) =>
    getSession(metadataInput.threadId, metadataInput.terminalId).pipe(
      Effect.map((session) => (Option.isSome(session) ? summary(session.value) : null)),
    );

  const metadataEventFromTerminalEvent = (
    event: TerminalEvent,
  ): Effect.Effect<TerminalMetadataStreamEvent | null> => {
    if (!shouldPublishTerminalMetadataEvent(event)) {
      return Effect.succeed(null);
    }

    if (event.type === "closed") {
      return Effect.succeed({
        type: "remove" as const,
        threadId: event.threadId,
        terminalId: event.terminalId,
      });
    }

    return readTerminalMetadata({
      threadId: event.threadId,
      terminalId: event.terminalId,
    }).pipe(
      Effect.map((terminal) =>
        terminal
          ? {
              type: "upsert" as const,
              terminal,
            }
          : null,
      ),
    );
  };

  const offerMetadataEvent = (
    listener: (event: TerminalMetadataStreamEvent) => Effect.Effect<void>,
    event: TerminalEvent,
  ) =>
    metadataEventFromTerminalEvent(event).pipe(
      Effect.flatMap((metadataEvent) => (metadataEvent ? listener(metadataEvent) : Effect.void)),
    );

  const subscribeMetadata = (
    listener: (event: TerminalMetadataStreamEvent) => Effect.Effect<void>,
  ) => {
    let unsubscribe: (() => void) | null = null;

    return Effect.gen(function* () {
      const bufferedEvents: TerminalEvent[] = [];
      let deliverLive = false;

      unsubscribe = yield* subscribe((event) => {
        if (!deliverLive) {
          bufferedEvents.push(event);
          return Effect.void;
        }

        return offerMetadataEvent(listener, event);
      });

      const terminals = yield* readAllTerminalMetadata();
      yield* listener({
        type: "snapshot",
        terminals,
        managerId,
      });

      for (const event of bufferedEvents) {
        yield* offerMetadataEvent(listener, event);
      }

      deliverLive = true;
      return () => {
        unsubscribe?.();
        unsubscribe = null;
      };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.flatMap(
          Effect.sync(() => {
            unsubscribe?.();
            unsubscribe = null;
          }),
          () => Effect.failCause(cause),
        ),
      ),
    );
  };

  const writeLocked = Effect.fn("terminal.write")(function* (
    writeInput: TerminalWriteInput,
    viewerId?: string,
  ) {
    const terminalId = writeInput.terminalId;
    const session = yield* requireSession(writeInput.threadId, terminalId);
    const process = session.process;
    if (!process || session.status !== "running") {
      if (session.status === "exited") return;
      return yield* new TerminalNotRunningError({
        threadId: writeInput.threadId,
        terminalId,
      });
    }
    if (
      writeInput.expectedProcessGeneration !== undefined &&
      writeInput.expectedProcessGeneration !== session.processGeneration
    ) {
      return yield* new TerminalWriteError({
        threadId: writeInput.threadId,
        terminalId,
        terminalPid: process.pid,
        reason: "process-changed",
        cause: new Error("The observed PTY incarnation has ended."),
      });
    }
    if (
      writeInput.reply &&
      !acceptsQueryReply(toSessionKey(writeInput.threadId, terminalId), viewerId)
    ) {
      return;
    }
    session.inputCount += 1;
    yield* Effect.try({
      try: () => process.write(PtyAdapter.ptyInput(writeInput.data, writeInput.binary)),
      catch: (cause) =>
        new TerminalWriteError({
          threadId: writeInput.threadId,
          terminalId,
          terminalPid: process.pid,
          cause,
        }),
    });
  });

  const write = (writeInput: TerminalWriteInput, viewerId?: string) =>
    withThreadLock(writeInput.threadId, writeLocked(writeInput, viewerId));

  const resizeLocked = Effect.fn("terminal.resize")(function* (
    resizeInput: TerminalResizeInput,
    viewerId: string | undefined,
  ) {
    const sessionKey = toSessionKey(resizeInput.threadId, resizeInput.terminalId);
    const viewer =
      viewerId === undefined ? undefined : terminalViewers.get(sessionKey)?.get(viewerId);
    if (viewer) {
      viewer.grid = { cols: resizeInput.cols, rows: resizeInput.rows };
      return yield* applySharedGrid(resizeInput.threadId, resizeInput.terminalId);
    }
    // A caller that is not attached cannot override the viewers that are.
    if (sharedViewerGrid(sessionKey)) return;
    const session = yield* getSession(resizeInput.threadId, resizeInput.terminalId);
    if (Option.isNone(session)) {
      return;
    }
    const process = session.value.process;
    if (
      !process ||
      session.value.status !== "running" ||
      (session.value.cols === resizeInput.cols && session.value.rows === resizeInput.rows)
    ) {
      return;
    }
    yield* resizeSession(session.value, process, resizeInput.cols, resizeInput.rows);
  });

  const resize = (resizeInput: TerminalResizeInput, viewerId?: string) =>
    withThreadLock(resizeInput.threadId, resizeLocked(resizeInput, viewerId));

  const clear = (clearInput: TerminalClearInput) =>
    withThreadLock(
      clearInput.threadId,
      Effect.gen(function* () {
        const terminalId = clearInput.terminalId;
        const session = yield* requireSession(clearInput.threadId, terminalId);
        session.history.clear();
        session.pendingHistoryControlSequence = "";
        session.pendingProcessEvents = [];
        session.pendingProcessEventIndex = 0;
        session.processEventDrainRunning = false;
        const eventStamp = advanceEventSequence(session);
        // A drain waits for the key to go idle, which never happens while the shell keeps
        // printing; every reader of the file flushes it first.
        yield* historyStore.persistWorker.enqueue(toSessionKey(clearInput.threadId, terminalId), {
          history: session.history,
          immediate: true,
        });
        yield* publishEvent({
          type: "cleared",
          threadId: clearInput.threadId,
          terminalId,
          sequence: eventStamp.sequence,
        });
      }),
    );

  return {
    attachStream,
    attachOutputStream,
    observeStream,
    resyncStream,
    write,
    resize,
    clear,
    subscribe,
    subscribeMetadata,
  };
}
