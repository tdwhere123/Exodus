// @effect-diagnostics-next-line nodeBuiltinImport:off - flushSync must write before the process exits.
import * as NodeFS from "node:fs";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as ExitRuntime from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Tracer from "effect/Tracer";
import { OtlpSerialization } from "effect/observability";
import { makeAsyncRotatingFileSink } from "./logging.ts";
import { type TraceRecord, type EffectTraceRecord, spanToTraceRecord } from "./traceRecords.ts";
export {
  type TraceAttributes,
  type TraceRecordEvent,
  type TraceRecordLink,
  type EffectTraceRecord,
  type OtlpTraceRecord,
  type TraceRecord,
  errorTag,
  causeErrorTag,
  compactTraceAttributes,
  truncateTraceAttributes,
  decodeOtlpTraceRecords,
} from "./traceRecords.ts";

export const OtlpProtocol = Schema.Literals(["http/json", "http/protobuf"]);
export type OtlpProtocol = typeof OtlpProtocol.Type;
export const layerOtlpSerialization = (protocol: OtlpProtocol) =>
  protocol === "http/protobuf" ? OtlpSerialization.layerProtobuf : OtlpSerialization.layerJson;

export interface SignalExport {
  readonly protocol: OtlpProtocol;
  readonly headers: Readonly<Record<string, string>> | undefined;
  readonly exportIntervalMs: number;
}

/**
 * `process.runtime.*` resource attributes for a Node process, matching the
 * OpenTelemetry Node process detector. Electron embeds Node, so an Electron
 * process reports Node and names Electron in the description.
 */
export const nodeProcessRuntimeAttributes = (): Record<string, string> => ({
  "process.runtime.name": "nodejs",
  "process.runtime.version": process.versions.node,
  "process.runtime.description": process.versions.electron
    ? `Electron ${process.versions.electron}`
    : "Node.js",
});
let generatedServiceInstanceId: string | undefined;

/**
 * `service.instance.id` shared by every resource this process exports. Effect lets code
 * attributes beat `OTEL_RESOURCE_ATTRIBUTES`, so callers pass the operator's in to keep it winning.
 */
export const processServiceInstanceId = (
  operatorAttributes: Readonly<Record<string, string>> = {},
): string => {
  if (operatorAttributes["service.instance.id"]) return operatorAttributes["service.instance.id"];
  // @effect-diagnostics-next-line cryptoRandomUUID:off -- Resources are built synchronously, outside any Effect.
  generatedServiceInstanceId ??= crypto.randomUUID();
  return generatedServiceInstanceId;
};

export const DEFAULT_SIGNAL_EXPORT: SignalExport = {
  protocol: "http/json",
  headers: undefined,
  exportIntervalMs: 10_000,
};

const FLUSH_BUFFER_THRESHOLD = 256;

export interface TraceSinkOptions {
  readonly filePath: string;
  readonly maxBytes: number;
  readonly maxFiles: number;
  readonly batchWindowMs: number;
  readonly onFlush?: (stats: TraceSinkFlushStats) => Effect.Effect<void>;
}

export interface TraceSinkFlushStats {
  readonly logicalWriteBytes: number;
  readonly count: number;
  readonly durationMs: number;
}

export interface TraceSink {
  readonly filePath: string;
  push: (record: TraceRecord) => void;
  flush: Effect.Effect<void>;
  /** Appends buffered records synchronously, for process exit where async writes never land. */
  flushSync: () => void;
  close: () => Effect.Effect<void>;
}

export interface LocalFileTracerOptions extends TraceSinkOptions {
  readonly delegate?: Tracer.Tracer;
  readonly sink?: TraceSink;
}

// WebSocket tickets and their DPoP proofs ride in URL queries and stay valid after the request.
const URL_CREDENTIAL_PARAMS = /(^|[?&"\s])(wsTicket|dpop)=[^&#"\\\s]*/g;

const redactUrlCredentials = (text: string) =>
  text.replace(URL_CREDENTIAL_PARAMS, "$1$2=<redacted>");

interface TraceWriteState {
  writeFailing: boolean;
  droppedCount: number;
  pendingFlushStats: TraceSinkFlushStats;
}

type BufferedTrace = { readonly text: string; readonly bytes: number };
// Flushing trace records must not create more spans.
const persistRecords = Effect.fnUntraced(function* (
  records: BufferedTrace[],
  sink: Effect.Success<ReturnType<typeof makeAsyncRotatingFileSink>>,
  options: TraceSinkOptions,
  state: TraceWriteState,
) {
  let persistedCount = 0;

  while (persistedCount < records.length) {
    const firstRecordBytes = records[persistedCount]!.bytes;
    let nextIndex = persistedCount + 1;
    let chunkBytes = firstRecordBytes;
    while (nextIndex < records.length) {
      const nextRecordBytes = records[nextIndex]!.bytes;
      if (chunkBytes + nextRecordBytes > options.maxBytes) break;
      chunkBytes += nextRecordBytes;
      nextIndex += 1;
    }

    const chunk = records
      .slice(persistedCount, nextIndex)
      .map((record) => record.text)
      .join("");
    const startedAt = performance.now();
    const written = yield* sink.write(chunk).pipe(Effect.result);
    if (Result.isFailure(written)) {
      // Drop the batch after disk failure to avoid an ever-growing retry backlog.
      state.writeFailing = true;
      state.droppedCount += records.length - persistedCount;
      return;
    }
    state.writeFailing = false;
    state.pendingFlushStats = {
      logicalWriteBytes: state.pendingFlushStats.logicalWriteBytes + chunkBytes,
      count: state.pendingFlushStats.count + nextIndex - persistedCount,
      durationMs: state.pendingFlushStats.durationMs + Math.max(0, performance.now() - startedAt),
    };
    persistedCount = nextIndex;
  }
});

export const makeTraceSink = Effect.fn("makeTraceSink")(function* (options: TraceSinkOptions) {
  const sink = yield* makeAsyncRotatingFileSink({
    filePath: options.filePath,
    maxBytes: options.maxBytes,
    maxFiles: options.maxFiles,
  }).pipe(Effect.orDie);

  let buffer: BufferedTrace[] = [];
  let bufferBytes = 0;
  const maxBufferBytes = Math.max(options.maxBytes, 4 * 1024 * 1024);
  const flushRequests = yield* Queue.sliding<void>(1);
  const flushSemaphore = yield* Semaphore.make(1);
  const state: TraceWriteState = {
    writeFailing: false,
    droppedCount: 0,
    pendingFlushStats: { logicalWriteBytes: 0, count: 0, durationMs: 0 },
  };
  let failureReported = false;
  const flushBuffered = Effect.gen(function* () {
    if (buffer.length === 0) {
      return;
    }

    const records = buffer;
    buffer = [];
    bufferBytes = 0;
    yield* persistRecords(records, sink, options, state);
  });

  const flush = flushSemaphore
    .withPermits(1)(
      Effect.gen(function* () {
        const droppedAtStart = state.droppedCount;
        yield* flushBuffered;
        const stats = state.pendingFlushStats;
        state.pendingFlushStats = {
          logicalWriteBytes: 0,
          count: 0,
          durationMs: 0,
        };
        if (stats.count > 0 && options.onFlush) {
          yield* options.onFlush(stats).pipe(Effect.ignore);
        }
        if (state.droppedCount > 0 && !failureReported) {
          failureReported = true;
          yield* Effect.logWarning(
            "Trace writer could not keep up, dropping records until it recovers",
            {
              filePath: options.filePath,
            },
          );
        } else if (
          failureReported &&
          !state.writeFailing &&
          state.droppedCount === droppedAtStart
        ) {
          yield* Effect.logInfo("Trace writes recovered", {
            filePath: options.filePath,
            droppedCount: state.droppedCount,
          });
          failureReported = false;
          state.droppedCount = 0;
        }
      }),
    )
    .pipe(
      // Cancelled OS writes still finish; await completion before rotation or finalizer drain.
      Effect.uninterruptible,
      Effect.withTracerEnabled(false),
      // Drop the ended makeTraceSink parent span so timed-fiber logs cannot accumulate on it.
      Effect.updateContext(Context.omit(Tracer.ParentSpan)<never>),
    );

  yield* Effect.addFinalizer(() => flush.pipe(Effect.ignore));
  yield* Effect.forkScoped(
    Queue.take(flushRequests).pipe(
      Effect.timeoutOption(`${options.batchWindowMs} millis`),
      Effect.andThen(flush),
      Effect.forever,
    ),
  );

  return {
    filePath: options.filePath,
    push(record) {
      try {
        const text = `${redactUrlCredentials(JSON.stringify(record))}\n`;
        const bytes = Buffer.byteLength(text);
        if (bytes > options.maxBytes) return;
        if (bufferBytes + bytes > maxBufferBytes) {
          state.droppedCount++;
          return;
        }
        buffer.push({ text, bytes });
        bufferBytes += bytes;
        if (buffer.length >= FLUSH_BUFFER_THRESHOLD) {
          Queue.offerUnsafe(flushRequests, undefined);
        }
      } catch {
        return;
      }
    },
    flush,
    flushSync() {
      if (buffer.length === 0) return;
      const text = buffer.map((record) => record.text).join("");
      buffer = [];
      bufferBytes = 0;
      try {
        NodeFS.appendFileSync(options.filePath, text);
      } catch {
        return;
      }
    },
    close: () => flush,
  } satisfies TraceSink;
});

// Effect's HTTP errors, including failed upgrades, put the request URL in their message.
export function redactCauseCredentials(cause: Cause.Cause<unknown>): Cause.Cause<unknown> {
  if (cause.reasons.length === 0 || Cause.hasInterruptsOnly(cause)) {
    return cause;
  }
  const pretty = Cause.pretty(cause);
  const redacted = redactUrlCredentials(pretty);
  return redacted === pretty ? cause : Cause.die(new Error(redacted));
}

function redactExitCredentials(exit: Exit.Exit<unknown, unknown>): Exit.Exit<unknown, unknown> {
  if (ExitRuntime.isSuccess(exit)) {
    return exit;
  }
  const cause = redactCauseCredentials(exit.cause);
  return cause === exit.cause ? exit : ExitRuntime.failCause(cause);
}

class LocalFileSpan implements Tracer.Span {
  readonly _tag = "Span";
  readonly name: string;
  readonly spanId: string;
  readonly traceId: string;
  readonly parent: Option.Option<Tracer.AnySpan>;
  readonly annotations: Tracer.Span["annotations"];
  readonly links: Array<Tracer.SpanLink>;
  readonly sampled: boolean;
  readonly kind: Tracer.SpanKind;

  status: Tracer.SpanStatus;
  attributes: Map<string, unknown>;
  events: Array<[name: string, startTime: bigint, attributes: Record<string, unknown>]>;
  private readonly delegate: Tracer.Span;
  private readonly push: (record: EffectTraceRecord) => void;

  constructor(
    options: Parameters<Tracer.Tracer["span"]>[0],
    delegate: Tracer.Span,
    push: (record: EffectTraceRecord) => void,
  ) {
    this.delegate = delegate;
    this.push = push;
    this.name = delegate.name;
    this.spanId = delegate.spanId;
    this.traceId = delegate.traceId;
    this.parent = options.parent;
    this.annotations = options.annotations;
    this.links = [...options.links];
    this.sampled = delegate.sampled;
    this.kind = delegate.kind;
    this.status = {
      _tag: "Started",
      startTime: options.startTime,
    };
    this.attributes = new Map();
    this.events = [];
  }

  end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
    // Cached lookup fibers retain parent spans. Traces need success status, not result payloads.
    const traceExit = ExitRuntime.isSuccess(exit) ? ExitRuntime.void : exit;
    this.status = {
      _tag: "Ended",
      startTime: this.status.startTime,
      endTime,
      exit: traceExit,
    };
    this.delegate.end(endTime, redactExitCredentials(traceExit));

    if (this.sampled) {
      this.push(spanToTraceRecord(this));
    }
  }

  attribute(key: string, value: unknown): void {
    const recorded =
      (key === "url.full" || key === "url.query") && typeof value === "string"
        ? redactUrlCredentials(value)
        : value;
    this.attributes.set(key, recorded);
    this.delegate.attribute(key, recorded);
  }

  event(name: string, startTime: bigint, attributes?: Record<string, unknown>): void {
    const cause = attributes?.["effect.cause"];
    const nextAttributes =
      typeof cause === "string"
        ? { ...attributes, "effect.cause": redactUrlCredentials(cause) }
        : (attributes ?? {});
    this.events.push([name, startTime, nextAttributes]);
    this.delegate.event(name, startTime, nextAttributes);
  }

  addLinks(links: ReadonlyArray<Tracer.SpanLink>): void {
    this.links.push(...links);
    this.delegate.addLinks(links);
  }
}

export const makeLocalFileTracer = Effect.fn("makeLocalFileTracer")(function* (
  options: LocalFileTracerOptions,
) {
  const sink =
    options.sink ??
    (yield* makeTraceSink({
      filePath: options.filePath,
      maxBytes: options.maxBytes,
      maxFiles: options.maxFiles,
      batchWindowMs: options.batchWindowMs,
      ...(options.onFlush ? { onFlush: options.onFlush } : {}),
    }));

  const delegate =
    options.delegate ??
    Tracer.make({
      span: (spanOptions) => new Tracer.NativeSpan(spanOptions),
    });

  return Tracer.make({
    span(spanOptions) {
      return new LocalFileSpan(spanOptions, delegate.span(spanOptions), sink.push);
    },
    ...(delegate.context ? { context: delegate.context } : {}),
  });
});

export const OtlpHeadersFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Record(Schema.String, Schema.String),
    SchemaTransformation.transformEffect({
      decode: (input) => {
        const headers: Record<string, string> = {};
        for (const pair of input.split(",")) {
          if (pair.trim() === "") {
            continue;
          }
          const separator = pair.indexOf("=");
          const key = separator === -1 ? "" : pair.slice(0, separator).trim();
          if (key === "") {
            return Effect.fail(
              new SchemaIssue.InvalidValue({
                message: `Expected key=value but received ${JSON.stringify(pair.trim())}.`,
              }),
            );
          }
          try {
            headers[key] = decodeURIComponent(pair.slice(separator + 1).trim());
          } catch {
            return Effect.fail(
              new SchemaIssue.InvalidValue({
                message: `Header ${JSON.stringify(key)} has a malformed percent-encoded value.`,
              }),
            );
          }
        }
        return Effect.succeed(headers);
      },
      encode: (headers) =>
        Effect.succeed(
          Object.entries(headers)
            .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
            .join(","),
        ),
    }),
  ),
);
