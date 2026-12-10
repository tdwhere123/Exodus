import { assert, beforeEach, describe, it } from "@effect/vitest";
import * as NodeEvents from "node:events";
import { vi } from "vite-plus/test";

const workerConstructorMock = vi.hoisted(() => vi.fn());

vi.mock("node:worker_threads", () => ({
  Worker: function Worker(...args: ReadonlyArray<unknown>) {
    return workerConstructorMock(...args);
  },
}));

import {
  activateWindowsForegroundWithApi,
  startWindowsForegroundFocusThread,
  type WindowsForegroundApi,
} from "./WindowsForeground.ts";

function nativeHandle(value: bigint, bytes = 8): Buffer {
  const handle = Buffer.alloc(bytes);
  if (bytes === 8) handle.writeBigUInt64LE(value);
  else handle.writeUInt32LE(Number(value));
  return handle;
}

function makeApi(input: {
  readonly foregroundWindow?: bigint;
  readonly currentThreadId?: number;
  readonly foregroundThreadId?: number;
  readonly attached?: boolean;
  readonly activated?: boolean;
}) {
  return {
    getCurrentThreadId: vi.fn(() => input.currentThreadId ?? 10),
    getForegroundWindow: vi.fn(() => input.foregroundWindow ?? 99n),
    getWindowClassName: vi.fn(() => "Chrome_WidgetWin_1"),
    getWindowThreadId: vi.fn(() => input.foregroundThreadId ?? 20),
    getWindowThreadAndProcessId: vi.fn(() => ({
      threadId: input.foregroundThreadId ?? 20,
      processId: 500,
    })),
    getWindowText: vi.fn(() => ""),
    getWindowRect: vi.fn(() => undefined),
    getProcessImagePath: vi.fn(() => ""),
    isKeyDown: vi.fn(() => false),
    attachThreadInput: vi.fn((_source, _target, attach) =>
      attach ? (input.attached ?? true) : true,
    ),
    setForegroundWindow: vi.fn(() => input.activated ?? true),
  } satisfies WindowsForegroundApi;
}

describe("Windows foreground activation", () => {
  it.each([4, 8])("activates a %i-byte native window handle", (bytes) => {
    const api = makeApi({});
    const handle = nativeHandle(41n, bytes);

    assert.isTrue(activateWindowsForegroundWithApi(handle, api));

    assert.deepEqual(api.attachThreadInput.mock.calls, [
      [10, 20, true],
      [10, 20, false],
    ]);
    assert.deepEqual(api.setForegroundWindow.mock.calls, [[41n]]);
  });

  it("rejects malformed native handles", () => {
    const api = makeApi({});

    assert.throws(() => activateWindowsForegroundWithApi(Buffer.alloc(6), api));
    assert.lengthOf(api.getForegroundWindow.mock.calls, 0);
  });
});

const makeWorker = () =>
  Object.assign(new NodeEvents.EventEmitter(), {
    postMessage: vi.fn(),
    terminate: vi.fn(async () => 0),
    unref: vi.fn(),
  });

describe("WindowsForeground focus thread", () => {
  let worker = makeWorker();
  const target = {
    windowId: 7,
    processId: 42,
    title: "T3 Code (Dev)",
    bounds: { x: 100, y: 50, width: 1_200, height: 800 },
    contentBounds: { x: 108, y: 50, width: 1_184, height: 792 },
  };

  beforeEach(() => {
    worker = makeWorker();
    workerConstructorMock.mockReset().mockReturnValue(worker);
  });

  it("queues focus until the helper is ready", async () => {
    const thread = startWindowsForegroundFocusThread("focus.cjs");
    const focused = thread.focus(target);

    assert.lengthOf(worker.postMessage.mock.calls, 0);
    worker.emit("message", "ready");
    assert.deepEqual(worker.postMessage.mock.calls[0]?.[0], {
      type: "focus",
      requestId: 1,
      target,
    });
    worker.emit("message", { type: "result", requestId: 1, focused: true });

    assert.isTrue(await focused);
    assert.deepEqual(workerConstructorMock.mock.calls, [["focus.cjs"]]);
    thread.close();
  });

  it("fails pending focus when the helper exits", async () => {
    const replacement = makeWorker();
    workerConstructorMock.mockReturnValueOnce(worker).mockReturnValueOnce(replacement);
    const thread = startWindowsForegroundFocusThread("focus.cjs");
    const focused = thread.focus(target);

    worker.emit("exit", 1);

    assert.isFalse(await focused);
    assert.lengthOf(workerConstructorMock.mock.calls, 1);
    const prepared = thread.prepare(target);
    replacement.emit("message", "ready");
    replacement.emit("message", { type: "result", requestId: 2, focused: true });
    assert.isTrue(await prepared);
    assert.lengthOf(workerConstructorMock.mock.calls, 2);
    thread.close();
  });
});
