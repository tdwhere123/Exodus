// @effect-diagnostics nodeBuiltinImport:off - Scoped WSL bootstrap pipe; no network or public RPC.
import * as NodeReadline from "node:readline";
import type * as NodeStream from "node:stream";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  CONTROL_MARKER,
  callbackUri,
  encodeOpenFrame,
  normalizeCallbackPath,
  parseCallbackFrame,
  signFrame,
  stateDigest,
  verifyFrame,
} from "@exodus/shared/desktopGoogleCallback";

const unavailable = Effect.fail("callback_unavailable" as const);
const awaitReply = <A>(reply: Deferred.Deferred<A, "callback_unavailable">) =>
  Deferred.await(reply).pipe(
    Effect.timeout("5 seconds"),
    Effect.mapError(() => "callback_unavailable" as const),
  );

export type HostOAuthProxyDelivery = {
  readonly code: string | null;
  readonly iss?: string;
};

export type HostOAuthProxyListenOptions = {
  readonly provider?: string;
  readonly callbackPath?: string;
  readonly currentState: () => string | undefined;
  readonly accept: (delivery: HostOAuthProxyDelivery, finish: (status: number) => void) => void;
};

export const DesktopGoogleCallbacks = Context.Reference<
  ReturnType<typeof createChannel>["listen"] | undefined
>("@exodus/server/platform/http/DesktopGoogleCallbacks", { defaultValue: () => undefined });

function createChannel(key: string, input: NodeStream.Readable, write: (data: string) => void) {
  let serial = 0;
  let closed = false;
  const active = new Map<number, (data: string) => void>();
  const reader = NodeReadline.createInterface({ input, crlfDelay: Infinity });
  reader.on("line", (line) => {
    if (line.length > 16384) return;
    const frame = verifyFrame(key, "desktop", line);
    if (frame) active.get(frame.id)?.(frame.data);
  });
  const shutdown = () => {
    if (closed) return;
    closed = true;
    for (const receive of active.values()) receive("failed");
    active.clear();
    input.off("error", shutdown);
    reader.close();
    input.destroy();
  };
  reader.once("close", shutdown);
  reader.once("error", shutdown);
  input.once("error", shutdown);

  const listen = Effect.fn("HostOAuthProxy.listen")(function* (
    options: HostOAuthProxyListenOptions,
  ) {
    const callbackPath = normalizeCallbackPath(options.callbackPath);
    if (closed || !callbackPath) return yield* unavailable;
    const id = ++serial;
    const opened = yield* Deferred.make<number, "callback_unavailable">();
    const bound = yield* Deferred.make<void, "callback_unavailable">();
    const send = (data: string) => {
      if (!closed)
        write(String.fromCharCode(CONTROL_MARKER) + signFrame(key, "host", id, data) + "\n");
    };
    const finish = (status: number) => {
      if (active.delete(id)) send(`finish:${status}`);
    };
    let port: number | undefined;
    let issued: string | undefined;
    let ready = false;
    let consumed = false;
    const receive = (data: string) => {
      if (data === "failed") {
        Deferred.doneUnsafe(opened, unavailable);
        Deferred.doneUnsafe(bound, unavailable);
        return;
      }
      if (port === undefined && /^port:[1-9]\d{0,4}$/.test(data)) {
        const candidate = Number(data.slice(5));
        if (candidate < 1024 || candidate > 65535) return;
        port = candidate;
        Deferred.doneUnsafe(opened, Effect.succeed(port));
      } else if (issued && data === `bound:${port}`) {
        ready = true;
        Deferred.doneUnsafe(bound, Effect.void);
      } else if (
        ready &&
        !consumed &&
        port !== undefined &&
        issued &&
        issued === options.currentState()
      ) {
        const parsed = parseCallbackFrame(data, port, issued);
        if (!parsed) return;
        consumed = true;
        options.accept(parsed, finish);
      }
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => active.set(id, receive)),
      () => Effect.sync(() => finish(409)),
    );
    send(encodeOpenFrame(callbackPath, options.provider));
    const actualPort = yield* awaitReply(opened);
    const bindState = (state: string) =>
      Effect.suspend(() => {
        if (closed || !state || issued || state !== options.currentState()) return unavailable;
        issued = state;
        send(`bind:${actualPort}:${stateDigest(state)}`);
        return awaitReply(bound);
      });
    return { redirectUri: callbackUri(actualPort, callbackPath), bindState };
  });
  return { listen, shutdown };
}

/** No fallback to a Linux listener once the Windows launcher has negotiated the relay. */
export const withDesktopGoogleCallbacks = <A, E, R>(
  run: Effect.Effect<A, E, R>,
  key: Redacted.Redacted<string>,
  input: NodeStream.Readable = process.stdin,
  write: (data: string) => void = (line) => process.stdout.write(line),
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => createChannel(Redacted.value(key), input, write)),
    ({ listen }) => Effect.provideService(run, DesktopGoogleCallbacks, listen),
    ({ shutdown }) => Effect.sync(shutdown),
  );
