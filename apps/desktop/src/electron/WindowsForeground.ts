// @effect-diagnostics globalTimers:off -- The helper timeout runs at a worker callback boundary outside any Effect fiber.
// @effect-diagnostics nodeBuiltinImport:off -- This desktop-only helper owns a Node worker.
import * as NodeWorkerThreads from "node:worker_threads";

import type * as Electron from "electron";

export interface WindowsForegroundApi {
  readonly getCurrentThreadId: () => number;
  readonly getForegroundWindow: () => bigint;
  readonly getWindowClassName: (windowHandle: bigint) => string;
  readonly getWindowThreadId: (windowHandle: bigint) => number;
  readonly getWindowThreadAndProcessId: (windowHandle: bigint) => {
    readonly threadId: number;
    readonly processId: number;
  };
  readonly getWindowText: (windowHandle: bigint) => string;
  readonly getWindowRect: (
    windowHandle: bigint,
  ) =>
    | { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
    | undefined;
  readonly getProcessImagePath: (processId: number) => string;
  readonly isKeyDown: (virtualKey: number) => boolean;
  readonly attachThreadInput: (
    sourceThreadId: number,
    targetThreadId: number,
    attach: boolean,
  ) => boolean;
  readonly setForegroundWindow: (windowHandle: bigint) => boolean;
}

const WINDOWS_SHELL_HOSTED_WINDOW_CLASSES = new Set(["ApplicationFrameWindow"]);

function nativeWindowHandle(buffer: Buffer): bigint {
  if (buffer.length === 8) return buffer.readBigUInt64LE();
  if (buffer.length === 4) return BigInt(buffer.readUInt32LE());
  throw new Error(`Unsupported Windows window handle size: ${String(buffer.length)} bytes.`);
}

export function activateWindowsForegroundWithApi(
  handleBuffer: Buffer,
  api: WindowsForegroundApi,
): boolean {
  const targetWindow = nativeWindowHandle(handleBuffer);
  const foregroundWindow = api.getForegroundWindow();
  if (targetWindow === foregroundWindow) return true;

  const currentThreadId = api.getCurrentThreadId();
  const foregroundThreadId = foregroundWindow === 0n ? 0 : api.getWindowThreadId(foregroundWindow);
  const shouldAttach =
    currentThreadId !== 0 && foregroundThreadId !== 0 && currentThreadId !== foregroundThreadId;
  const attached = shouldAttach && api.attachThreadInput(currentThreadId, foregroundThreadId, true);

  try {
    return api.setForegroundWindow(targetWindow);
  } finally {
    if (attached) {
      api.attachThreadInput(currentThreadId, foregroundThreadId, false);
    }
  }
}

function isWindowsShellHostedForegroundWithApi(api: WindowsForegroundApi): boolean {
  const foregroundWindow = api.getForegroundWindow();
  return (
    foregroundWindow !== 0n &&
    WINDOWS_SHELL_HOSTED_WINDOW_CLASSES.has(api.getWindowClassName(foregroundWindow))
  );
}

let windowsForegroundApiPromise: Promise<WindowsForegroundApi> | undefined;

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

export function loadWindowsForegroundApi(): Promise<WindowsForegroundApi> {
  windowsForegroundApiPromise ??= import("ffi-rs").then(({ DataType, load, open }) => {
    const kernel32 = "exodus-kernel32";
    const user32 = "exodus-user32";
    open({ library: kernel32, path: "kernel32.dll" });
    open({ library: user32, path: "user32.dll" });

    return {
      getCurrentThreadId: () =>
        load({
          library: kernel32,
          funcName: "GetCurrentThreadId",
          retType: DataType.U32,
          paramsType: [],
          paramsValue: [],
        }),
      getForegroundWindow: () =>
        load({
          library: user32,
          funcName: "GetForegroundWindow",
          retType: DataType.BigInt,
          paramsType: [],
          paramsValue: [],
        }) as bigint,
      getWindowClassName: (windowHandle) => {
        const buffer = Buffer.alloc(512);
        const length = load({
          library: user32,
          funcName: "GetClassNameW",
          retType: DataType.I32,
          paramsType: [DataType.BigInt, DataType.U8Array, DataType.I32],
          paramsValue: [windowHandle, buffer, buffer.byteLength / 2],
        });
        return length > 0 ? buffer.subarray(0, length * 2).toString("utf16le") : "";
      },
      getWindowThreadId: (windowHandle) =>
        load({
          library: user32,
          funcName: "GetWindowThreadProcessId",
          retType: DataType.U32,
          paramsType: [DataType.BigInt, DataType.BigInt],
          paramsValue: [windowHandle, 0n],
        }),
      getWindowThreadAndProcessId: (windowHandle) => {
        const out = Buffer.alloc(4);
        const threadId = load({
          library: user32,
          funcName: "GetWindowThreadProcessId",
          retType: DataType.U32,
          paramsType: [DataType.BigInt, DataType.U8Array],
          paramsValue: [windowHandle, out],
        });
        return { threadId, processId: out.readUInt32LE(0) };
      },
      getWindowText: (windowHandle) => {
        const buffer = Buffer.alloc(2 * 1024);
        const length = load({
          library: user32,
          funcName: "GetWindowTextW",
          retType: DataType.I32,
          paramsType: [DataType.BigInt, DataType.U8Array, DataType.I32],
          paramsValue: [windowHandle, buffer, buffer.byteLength / 2],
        });
        return length > 0 ? buffer.subarray(0, length * 2).toString("utf16le") : "";
      },
      getWindowRect: (windowHandle) => {
        const rect = Buffer.alloc(16);
        const ok = load({
          library: user32,
          funcName: "GetWindowRect",
          retType: DataType.Boolean,
          paramsType: [DataType.BigInt, DataType.U8Array],
          paramsValue: [windowHandle, rect],
        });
        if (!ok) return undefined;
        const left = rect.readInt32LE(0);
        const top = rect.readInt32LE(4);
        return {
          x: left,
          y: top,
          width: Math.max(0, rect.readInt32LE(8) - left),
          height: Math.max(0, rect.readInt32LE(12) - top),
        };
      },
      getProcessImagePath: (processId) => {
        const handle = load({
          library: kernel32,
          funcName: "OpenProcess",
          retType: DataType.BigInt,
          paramsType: [DataType.U32, DataType.Boolean, DataType.U32],
          paramsValue: [PROCESS_QUERY_LIMITED_INFORMATION, false, processId],
        }) as bigint;
        if (handle === 0n) return "";
        try {
          const buffer = Buffer.alloc(2 * 32_768);
          const size = Buffer.alloc(4);
          size.writeUInt32LE(buffer.byteLength / 2, 0);
          const ok = load({
            library: kernel32,
            funcName: "QueryFullProcessImageNameW",
            retType: DataType.Boolean,
            paramsType: [DataType.BigInt, DataType.U32, DataType.U8Array, DataType.U8Array],
            paramsValue: [handle, 0, buffer, size],
          });
          return ok ? buffer.subarray(0, size.readUInt32LE(0) * 2).toString("utf16le") : "";
        } finally {
          load({
            library: kernel32,
            funcName: "CloseHandle",
            retType: DataType.Boolean,
            paramsType: [DataType.BigInt],
            paramsValue: [handle],
          });
        }
      },
      isKeyDown: (virtualKey) =>
        (load({
          library: user32,
          funcName: "GetAsyncKeyState",
          retType: DataType.I16,
          paramsType: [DataType.I32],
          paramsValue: [virtualKey],
        }) &
          0x8000) !==
        0,
      attachThreadInput: (sourceThreadId, targetThreadId, attach) =>
        load({
          library: user32,
          funcName: "AttachThreadInput",
          retType: DataType.Boolean,
          paramsType: [DataType.U32, DataType.U32, DataType.Boolean],
          paramsValue: [sourceThreadId, targetThreadId, attach],
        }),
      setForegroundWindow: (windowHandle) =>
        load({
          library: user32,
          funcName: "SetForegroundWindow",
          retType: DataType.Boolean,
          paramsType: [DataType.BigInt],
          paramsValue: [windowHandle],
        }),
    } satisfies WindowsForegroundApi;
  });
  return windowsForegroundApiPromise;
}

export async function activateWindowsForeground(handleBuffer: Buffer): Promise<void> {
  const api = await loadWindowsForegroundApi();
  if (activateWindowsForegroundWithApi(handleBuffer, api)) return;
  throw new Error("Windows refused to activate the Exodus window.");
}

export async function isWindowsShellHostedForeground(): Promise<boolean> {
  return isWindowsShellHostedForegroundWithApi(await loadWindowsForegroundApi());
}

const FOCUS_TIMEOUT_MS = 1_000;

export type WindowsForegroundFocusTarget = {
  readonly windowId: number;
  readonly processId: number;
  readonly title: string;
  readonly bounds: Electron.Rectangle;
  readonly contentBounds: Electron.Rectangle;
};

export type WindowsForegroundFocusThread = {
  readonly prepare: (target: WindowsForegroundFocusTarget) => Promise<boolean>;
  readonly focus: (target: WindowsForegroundFocusTarget) => Promise<boolean>;
  readonly close: () => void;
};

type FocusRequest = {
  readonly type: "prepare" | "focus";
  readonly requestId: number;
  readonly target: WindowsForegroundFocusTarget;
};

type FocusResult = {
  readonly type: "result";
  readonly requestId: number;
  readonly focused: boolean;
};

const unavailableThread = (): WindowsForegroundFocusThread => ({
  prepare: async () => false,
  focus: async () => false,
  close: () => undefined,
});

export function startWindowsForegroundFocusThread(
  workerPath: string,
): WindowsForegroundFocusThread {
  let worker: NodeWorkerThreads.Worker | undefined;
  let ready = false;
  let closed = false;
  let nextRequestId = 1;
  const pending = new Map<
    number,
    {
      readonly request: FocusRequest;
      readonly resolve: (focused: boolean) => void;
      readonly timeout: ReturnType<typeof setTimeout>;
    }
  >();

  const finish = (requestId: number, focused: boolean) => {
    const request = pending.get(requestId);
    if (!request) return;
    pending.delete(requestId);
    clearTimeout(request.timeout);
    request.resolve(focused);
  };
  const send = (request: FocusRequest, targetWorker: NodeWorkerThreads.Worker) => {
    if (!ready || closed || worker !== targetWorker) return;
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
      targetWorker.postMessage(request);
    } catch {
      finish(request.requestId, false);
    }
  };
  const start = (): boolean => {
    if (closed) return false;
    let nextWorker: NodeWorkerThreads.Worker;
    try {
      nextWorker = new NodeWorkerThreads.Worker(workerPath);
      nextWorker.unref();
    } catch {
      return false;
    }

    worker = nextWorker;
    ready = false;
    const reset = () => {
      if (worker !== nextWorker) return;
      worker = undefined;
      ready = false;
      for (const requestId of pending.keys()) finish(requestId, false);
    };
    nextWorker.on("message", (rawMessage) => {
      if (worker !== nextWorker) return;
      if (rawMessage === "ready") {
        ready = true;
        for (const request of pending.values()) send(request.request, nextWorker);
        return;
      }
      const message = rawMessage as FocusResult;
      if (message.type === "result") finish(message.requestId, message.focused);
    });
    nextWorker.once("error", reset);
    nextWorker.once("exit", reset);
    return true;
  };

  if (!start()) return unavailableThread();

  const restart = (timedOutWorker: NodeWorkerThreads.Worker | undefined) => {
    if (!timedOutWorker || worker !== timedOutWorker) return;
    worker = undefined;
    ready = false;
    for (const requestId of pending.keys()) finish(requestId, false);
    void timedOutWorker.terminate();
    start();
  };
  const request = (type: FocusRequest["type"], target: WindowsForegroundFocusTarget) =>
    new Promise<boolean>((resolve) => {
      if (closed || (!worker && !start())) {
        resolve(false);
        return;
      }
      const requestId = nextRequestId++;
      const focusRequest = { type, requestId, target } satisfies FocusRequest;
      const requestWorker = worker!;
      const timeout = setTimeout(() => {
        finish(requestId, false);
        restart(requestWorker);
      }, FOCUS_TIMEOUT_MS);
      timeout.unref();
      pending.set(requestId, { request: focusRequest, resolve, timeout });
      send(focusRequest, requestWorker);
    });

  return {
    prepare: (target) => request("prepare", target),
    focus: (target) => request("focus", target),
    close: () => {
      if (closed) return;
      closed = true;
      const activeWorker = worker;
      worker = undefined;
      ready = false;
      for (const requestId of pending.keys()) finish(requestId, false);
      if (activeWorker) void activeWorker.terminate();
    },
  };
}
