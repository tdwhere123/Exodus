import {
  isExecutionWorkActive,
  ExecutionCommandOutputError,
  type ExecutionCommandOutputFrame,
  type ExecutionSubscribeCommandOutputInput,
  type ExecutionTurnItem,
} from "@exodus/contracts/execution";
import {
  appendTerminalOutput,
  EMPTY_TERMINAL_OUTPUT,
  normalizeTerminalOutput,
  type TerminalOutputState,
  TERMINAL_OUTPUT_TAIL_CHARS,
  terminalOutputResumeText,
} from "@exodus/shared/terminalOutput";
import { commandItemOutput } from "@exodus/shared/commandOutput";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as EventSink from "../commit/EventSink.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";

/** Output bypasses orchestration events; expanded rows receive tails, coalesced appends, then persisted output. */

/** Fastest a subscriber receives frames while output flows. */
const COMMAND_OUTPUT_FRAME_INTERVAL_MS = 100;
/** After a subscriber falls behind and is sent the whole tail, it waits this long. */
const COMMAND_OUTPUT_REPLACE_INTERVAL_MS = 500;
/** Raw text a subscriber may accumulate before it is sent the tail instead. */
const COMMAND_OUTPUT_MAX_APPEND_CHARS = 16 * 1024;
/** Evict the least recently written command beyond this limit. */
const MAX_LIVE_COMMANDS = 64;
/** Retain finished tails for settlements that omit output. */
const MAX_FINISHED_COMMANDS = 16;
const MAX_FINAL_SOURCE_CHARS = TERMINAL_OUTPUT_TAIL_CHARS * 4;

interface Subscriber {
  pendingAppend: string;
  needsReplace: boolean;
  /** `needsReplace` was caused by the subscriber falling behind. */
  overflowed: boolean;
  readonly wake: Queue.Queue<void>;
}

export type CommandOutputTarget = ExecutionSubscribeCommandOutputInput;

export interface CommandOutputHubShape {
  readonly append: (
    input: CommandOutputTarget & { readonly chunk: string },
    isCurrent?: () => boolean,
  ) => Effect.Effect<void>;
  /** Retains the tail briefly for settlements without output; otherwise rows use persisted output. */
  readonly finish: (input: CommandOutputTarget) => Effect.Effect<void>;
  readonly subscribe: (
    input: CommandOutputTarget,
  ) => Stream.Stream<ExecutionCommandOutputFrame, ExecutionCommandOutputError>;
}

export class CommandOutputHub extends Context.Service<CommandOutputHub, CommandOutputHubShape>()(
  "@exodus/server/execution/sessions/CommandOutputHub",
) {}

const isCommandOutputError = Schema.is(ExecutionCommandOutputError);

function commandKey(target: CommandOutputTarget): string {
  return `${target.threadId}\u0000${target.itemId}`;
}

function persistedCommandOutput(output: string | undefined): {
  readonly text: string;
  readonly truncated: boolean;
} {
  if (output === undefined) return { text: "", truncated: false };
  let source = output;
  if (output.length > MAX_FINAL_SOURCE_CHARS) {
    // Cut at a newline to avoid splitting escape sequences.
    source = output.slice(output.length - MAX_FINAL_SOURCE_CHARS);
    const newline = source.indexOf("\n");
    if (newline !== -1 && newline + 1 < source.length) source = source.slice(newline + 1);
  }
  const normalized = normalizeTerminalOutput(source);
  return {
    text: normalized.text,
    truncated: normalized.truncated || source.length !== output.length,
  };
}

function setBounded<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  max: number,
  onEvict?: (key: string) => void,
): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= max) return;
  const oldest = map.keys().next().value!;
  map.delete(oldest);
  onEvict?.(oldest);
}

interface HubState {
  readonly eventSink: EventSink.EventSinkV2["Service"];
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  readonly tails: Map<string, TerminalOutputState>;
  readonly finished: Map<string, TerminalOutputState>;
  readonly subscribers: Map<string, Set<Subscriber>>;
}

interface SubscriptionState {
  readonly key: string;
  readonly threadId: CommandOutputTarget["threadId"];
  readonly subscriber: Subscriber;
  readonly wake: Queue.Queue<void>;
  readonly tails: Map<string, TerminalOutputState>;
  readonly finished: Map<string, TerminalOutputState>;
  snapshotOutput: string | undefined;
  lost: Cause.Cause<unknown> | undefined;
  settled: Extract<ExecutionTurnItem, { type: "command_execution" }> | undefined;
  lastFrameAt: number | undefined;
  throttle: number;
}

// Internal subscription registration inherits the caller's Stream.unwrap scope.
const registerSubscriber = Effect.fnUntraced(function* (
  subscribers: Map<string, Set<Subscriber>>,
  key: string,
) {
  const wake = yield* Queue.sliding<void>(1);
  const subscriber: Subscriber = {
    pendingAppend: "",
    needsReplace: true,
    overflowed: false,
    wake,
  };
  // Subscribe before reading to avoid losing intervening chunks.
  const keySubscribers = subscribers.get(key) ?? new Set<Subscriber>();
  keySubscribers.add(subscriber);
  subscribers.set(key, keySubscribers);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      keySubscribers.delete(subscriber);
      if (keySubscribers.size === 0 && subscribers.get(key) === keySubscribers) {
        subscribers.delete(key);
      }
    }),
  );
  return { subscriber, wake };
});

function observeCommandItem(state: SubscriptionState, item: ExecutionTurnItem | undefined) {
  return Effect.suspend(() => {
    if (item === undefined || item.type !== "command_execution") return Effect.void;
    if (!isExecutionWorkActive(item.status)) {
      state.settled = item;
    } else if (item.output !== undefined && item.output !== state.snapshotOutput) {
      state.snapshotOutput = item.output;
    } else {
      return Effect.void;
    }
    state.subscriber.needsReplace = true;
    return Queue.offer(state.wake, undefined);
  });
}

// Called once per output frame inside a live subscription stream; keep untraced.
const readNextCommandOutputFrame = Effect.fnUntraced(function* (
  state: SubscriptionState,
): Effect.fn.Return<ExecutionCommandOutputFrame, ExecutionCommandOutputError> {
  yield* Queue.take(state.wake);
  if (state.lost !== undefined) {
    return yield* new ExecutionCommandOutputError({
      threadId: state.threadId,
      message: "Lost the thread's event stream.",
      cause: Cause.squash(state.lost),
    });
  }
  const now = yield* Clock.currentTimeMillis;
  if (state.lastFrameAt !== undefined && now - state.lastFrameAt < state.throttle) {
    yield* Effect.sleep(state.throttle - (now - state.lastFrameAt));
  }
  state.lastFrameAt = yield* Clock.currentTimeMillis;
  state.throttle = COMMAND_OUTPUT_FRAME_INTERVAL_MS;
  const tail = state.tails.get(state.key) ?? state.finished.get(state.key);
  if (state.settled !== undefined) {
    if (state.settled.output === undefined && tail !== undefined) {
      return {
        kind: "replace",
        text: tail.text,
        truncated: tail.truncated,
        running: false,
      };
    }
    return {
      kind: "replace",
      ...persistedCommandOutput(commandItemOutput(state.settled)),
      running: false,
    };
  }
  if (state.subscriber.needsReplace || tail === undefined) {
    if (state.subscriber.overflowed) state.throttle = COMMAND_OUTPUT_REPLACE_INTERVAL_MS;
    state.subscriber.needsReplace = false;
    state.subscriber.overflowed = false;
    state.subscriber.pendingAppend = "";
    if (tail === undefined) {
      return { kind: "replace", ...persistedCommandOutput(state.snapshotOutput), running: true };
    }
    // Include terminal state so clients interpret later appends identically.
    return {
      kind: "replace",
      text: terminalOutputResumeText(tail),
      truncated: tail.truncated,
      running: true,
    };
  }
  const text = state.subscriber.pendingAppend;
  state.subscriber.pendingAppend = "";
  return { kind: "append", text, truncated: tail.truncated, running: true };
});

function subscribeCommandOutput(
  hub: HubState,
  target: CommandOutputTarget,
): Stream.Stream<ExecutionCommandOutputFrame, ExecutionCommandOutputError> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const key = commandKey(target);
      const { subscriber, wake } = yield* registerSubscriber(hub.subscribers, key);
      // Persisted items provide settlement and final output; snapshot-only providers (ACP, Pi) also stream here.
      const state: SubscriptionState = {
        key,
        threadId: target.threadId,
        subscriber,
        wake,
        tails: hub.tails,
        finished: hub.finished,
        snapshotOutput: undefined,
        lost: undefined,
        settled: undefined,
        lastFrameAt: undefined,
        throttle: COMMAND_OUTPUT_FRAME_INTERVAL_MS,
      };
      const fromSequence = yield* hub.eventSink.latestSequence({ threadId: target.threadId });
      yield* hub.eventSink
        .stream({
          threadId: target.threadId,
          afterSequence: fromSequence,
          eventType: "turn-item.updated",
        })
        .pipe(
          Stream.runForEach((stored) =>
            stored.event.type === "turn-item.updated" && stored.event.payload.id === target.itemId
              ? observeCommandItem(state, stored.event.payload)
              : Effect.void,
          ),
          // A lost event stream cannot settle the row; end with an error.
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              state.lost = cause;
            }).pipe(Effect.andThen(Queue.offer(wake, undefined))),
          ),
          Effect.forkScoped,
        );
      const item = yield* hub.projections.getTurnItem(target);
      // Non-command rows would hold output subscriptions open forever.
      if (item === null || item.type !== "command_execution") {
        return yield* new ExecutionCommandOutputError({
          threadId: target.threadId,
          message: "No such command.",
        });
      }
      yield* observeCommandItem(state, item);
      yield* Queue.offer(wake, undefined);
      return Stream.fromEffectRepeat(readNextCommandOutputFrame(state)).pipe(
        Stream.filter((frame) => frame.kind !== "append" || frame.text.length > 0),
        Stream.takeUntil((frame) => !frame.running),
      );
    }).pipe(
      Effect.mapError((cause) =>
        isCommandOutputError(cause)
          ? cause
          : new ExecutionCommandOutputError({
              threadId: target.threadId,
              message: "Failed to read command output.",
              cause,
            }),
      ),
    ),
  );
}

export const make = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const tails = new Map<string, TerminalOutputState>();
  const finished = new Map<string, TerminalOutputState>();
  const subscribers = new Map<string, Set<Subscriber>>();
  const hub: HubState = { eventSink, projections, tails, finished, subscribers };

  const wakeAll = (key: string, chunk: string) =>
    Effect.forEach(
      subscribers.get(key) ?? [],
      (subscriber) => {
        if (!subscriber.needsReplace) {
          subscriber.pendingAppend += chunk;
          if (subscriber.pendingAppend.length > COMMAND_OUTPUT_MAX_APPEND_CHARS) {
            subscriber.needsReplace = true;
            subscriber.overflowed = true;
            subscriber.pendingAppend = "";
          }
        }
        return Queue.offer(subscriber.wake, undefined);
      },
      { discard: true },
    );

  const append: CommandOutputHubShape["append"] = ({ chunk, ...target }, isCurrent) =>
    Effect.suspend(() => {
      if (chunk.length === 0 || isCurrent?.() === false) return Effect.void;
      const key = commandKey(target);
      const tail = appendTerminalOutput(tails.get(key) ?? EMPTY_TERMINAL_OUTPUT, chunk);
      setBounded(tails, key, tail, MAX_LIVE_COMMANDS, (oldest) => {
        // Eviction invalidates viewers' state; resync on their next frame.
        for (const subscriber of subscribers.get(oldest) ?? []) {
          subscriber.needsReplace = true;
          subscriber.pendingAppend = "";
        }
      });
      return wakeAll(key, chunk);
    });

  const finish: CommandOutputHubShape["finish"] = (target) =>
    Effect.sync(() => {
      const key = commandKey(target);
      const tail = tails.get(key);
      if (tail === undefined) return;
      tails.delete(key);
      setBounded(finished, key, tail, MAX_FINISHED_COMMANDS);
    });

  const subscribe: CommandOutputHubShape["subscribe"] = (target) =>
    subscribeCommandOutput(hub, target);

  return CommandOutputHub.of({ append, finish, subscribe });
});

export const layer: Layer.Layer<
  CommandOutputHub,
  never,
  EventSink.EventSinkV2 | ProjectionStore.ProjectionStoreV2
> = Layer.effect(CommandOutputHub, make);
