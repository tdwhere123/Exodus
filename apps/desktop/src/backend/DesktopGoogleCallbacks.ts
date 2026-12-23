// @effect-diagnostics nodeBuiltinImport:off - Private WSL launcher capability.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { DesktopBackendBootstrap } from "@exodus/contracts/host";
import {
  CONTROL_MARKER,
  encodeCallbackFrame,
  openOAuthLoopback,
  parseOpenFrame,
  signFrame,
  stateDigest,
  verifyFrame,
} from "@exodus/shared/desktopGoogleCallback";

type Attempt = {
  readonly close: (status?: number) => void;
  port?: number;
  digest?: string;
};

const MAX_CONCURRENT_ATTEMPTS = 16;
const MAX_CONTROL_FRAME_LENGTH = 1024;

/** One instance per child process, never per application or renderer. */
export function createHostOAuthProxy(
  key: string,
  reply: (line: string) => void,
  makeDeadline: () => AbortSignal = () => AbortSignal.timeout(610_000),
) {
  const pending = new Map<number, Attempt>();
  let lastOpened = 0;
  let stopped = false;

  function command(line: string) {
    if (stopped) return;
    const frame = verifyFrame(key, "host", line);
    if (!frame) return;
    const { id, data } = frame;
    const send = (body: string) => reply(signFrame(key, "desktop", id, body) + "\n");
    if ((data === "open" || data.startsWith("open:")) && id > lastOpened) {
      lastOpened = id;
      const openSpec = parseOpenFrame(data);
      if (!openSpec || pending.size >= MAX_CONCURRENT_ATTEMPTS) return send("failed");
      const close = (status?: number) => {
        if (!pending.delete(id)) return;
        deadline.removeEventListener("abort", expire);
        stop(status);
      };
      const deadline = makeDeadline();
      const expire = () => close(408);
      deadline.addEventListener("abort", expire, { once: true });
      const attempt: Attempt = { close };
      pending.set(id, attempt);
      const stop = openOAuthLoopback({
        provider: openSpec.provider,
        callbackPath: openSpec.callbackPath,
        validState: (state) => attempt.digest === stateDigest(state),
        receive: ({ state, code, iss }) => {
          if (attempt.port === undefined) return;
          send(encodeCallbackFrame(attempt.port, state, code, iss));
        },
        ready: (port) => {
          attempt.port = port;
          send(`port:${port}`);
        },
        failed: () => {
          close();
          send("failed");
        },
      });
      return;
    }
    const attempt = pending.get(id);
    if (!attempt) return;
    if (attempt.port && !attempt.digest && data.startsWith(`bind:${attempt.port}:`)) {
      const digest = data.slice(`bind:${attempt.port}:`.length);
      if (!/^[a-f0-9]{64}$/.test(digest)) return;
      attempt.digest = digest;
      send(`bound:${attempt.port}`);
    } else if (/^finish:(200|400|408|409|502)$/.test(data)) {
      attempt.close(Number(data.slice(7)));
    }
  }

  // Keep ordinary stdout as bytes. Suppress reserved records even across chunk
  // boundaries, bounding retained data if a malformed line has no terminator.
  let frame: string | undefined;
  const filterOutput = (chunk: Uint8Array) => {
    if (frame === undefined && !chunk.includes(CONTROL_MARKER)) return chunk;
    const output = new Uint8Array(chunk.length);
    let length = 0;
    for (const byte of chunk) {
      if (byte === CONTROL_MARKER) frame = "";
      else if (frame === undefined) output[length++] = byte;
      else if (byte === 10) {
        command(frame.replace(/\r$/, ""));
        frame = undefined;
      } else if (frame.length < MAX_CONTROL_FRAME_LENGTH) frame += String.fromCharCode(byte);
    }
    return output.subarray(0, length);
  };
  const shutdown = () => {
    stopped = true;
    for (const attempt of pending.values()) attempt.close();
  };
  return { filterOutput, shutdown };
}

const encode = Schema.encodeEffect(Schema.fromJsonString(DesktopBackendBootstrap));

export const makeDesktopBootstrap = Effect.fn("HostOAuthProxy.bootstrap")(function* (options: {
  readonly bootstrap: DesktopBackendBootstrap;
  readonly bootstrapDelivery: "stdin" | "fd3";
  readonly captureOutput: boolean;
  readonly runningDistro?: string;
}) {
  const wsl =
    options.bootstrapDelivery === "stdin" && options.captureOutput && options.runningDistro;
  const key = wsl ? NodeCrypto.randomBytes(32).toString("hex") : undefined;
  const json = yield* encode({
    ...options.bootstrap,
    ...(key ? { desktopGoogleCallbackKey: key } : {}),
  }).pipe(Effect.mapError(() => "Invalid desktop bootstrap configuration." as const));
  const first = Stream.make(json + "\n");
  if (!key)
    return {
      bootstrapStream: Stream.encodeText(first),
      filterOutput: (chunk: Uint8Array) => chunk,
    };
  const replies = yield* Queue.unbounded<string>();
  const { filterOutput } = yield* Effect.acquireRelease(
    Effect.sync(() => createHostOAuthProxy(key, (line) => Queue.offerUnsafe(replies, line))),
    (relay) => Effect.sync(relay.shutdown).pipe(Effect.andThen(Queue.shutdown(replies))),
  );
  return {
    bootstrapStream: Stream.encodeText(Stream.concat(first, Stream.fromQueue(replies))),
    filterOutput,
  };
});
