import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeStream from "@effect/platform-node/NodeStream";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as DesktopBrowserChannel from "../../../../src/workspace/preview/browser/DesktopBrowserChannel.ts";

const { mockSocketCtor } = vi.hoisted(() => ({
  mockSocketCtor: vi.fn((_options?: unknown) => {}),
}));

vi.mock("@effect/platform-node/NodeStream", () => ({ fromReadable: vi.fn() }));
vi.mock("node:net", () => ({
  Socket: class {
    constructor(options?: unknown) {
      mockSocketCtor(options);
    }
    destroy() {}
  },
}));

it.effect("protects unknown desktop visibility until an explicit hidden report arrives", () =>
  Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array>();
    vi.mocked(NodeStream.fromReadable).mockReturnValue(Stream.fromQueue(input));
    const config = yield* ServerConfig.ServerConfig;
    yield* Effect.gen(function* () {
      const channel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
      const key = { threadId: "thread-1", tabId: "tab-1" };
      const send = (event: object) =>
        Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(event)}\n`));

      expect(channel.isShown(key)).toBe(true);
      yield* send({ type: "attached", ...key });
      yield* channel.awaitAttached(key, "5 seconds");
      expect(channel.isShown(key)).toBe(true);

      yield* send({ type: "shown", ...key, shown: false });
      yield* send({ type: "attached", threadId: key.threadId, tabId: "sentinel-1" });
      yield* channel.awaitAttached({ threadId: key.threadId, tabId: "sentinel-1" }, "5 seconds");
      expect(channel.isShown(key)).toBe(false);

      const shown = yield* channel.awaitShown(key, "5 seconds").pipe(Effect.forkChild);
      yield* send({ type: "shown", ...key, shown: true });
      expect(yield* Fiber.join(shown)).toBe(true);
      expect(channel.isShown(key)).toBe(true);

      yield* send({ type: "shown", ...key, shown: false });
      yield* send({ type: "detached", ...key });
      yield* send({ type: "attached", threadId: key.threadId, tabId: "sentinel-3" });
      yield* channel.awaitAttached({ threadId: key.threadId, tabId: "sentinel-3" }, "5 seconds");
      expect(channel.isShown(key)).toBe(true);
    }).pipe(
      Effect.provide(
        DesktopBrowserChannel.layer.pipe(
          Layer.provide(
            ServerConfig.layer({ ...config, desktopBrowserFd: 41, desktopBrowserControlFd: 42 }),
          ),
        ),
      ),
    );
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "desktop-browser-channel-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("retains native takeover requests until the browser service subscribes", () =>
  Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array>();
    vi.mocked(NodeStream.fromReadable).mockReturnValue(Stream.fromQueue(input));
    const config = yield* ServerConfig.ServerConfig;
    yield* Effect.gen(function* () {
      const channel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
      const key = { threadId: "thread-native", tabId: "native" };
      const send = (event: object) =>
        Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(event)}\n`));
      yield* send({ type: "attached", ...key });
      yield* send({ type: "nativeControl", ...key, requestId: "first", active: true });
      yield* send({ type: "attached", threadId: key.threadId, tabId: "sentinel" });
      yield* channel.awaitAttached({ threadId: key.threadId, tabId: "sentinel" }, "5 seconds");
      const first = yield* channel.nativeControlRequests.pipe(Stream.runHead);
      expect(first).toMatchObject({ value: { ...key, requestId: "first", active: true } });
    }).pipe(
      Effect.provide(
        DesktopBrowserChannel.layer.pipe(
          Layer.provide(
            ServerConfig.layer({ ...config, desktopBrowserFd: 43, desktopBrowserControlFd: 44 }),
          ),
        ),
      ),
    );
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "desktop-native-channel-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);

it.live("closes a tab's relay connection when the desktop detaches the tab", () =>
  Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array>();
    vi.mocked(NodeStream.fromReadable).mockReturnValue(Stream.fromQueue(input));
    const config = yield* ServerConfig.ServerConfig;
    yield* Effect.gen(function* () {
      const channel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
      const key = { threadId: "thread-1", tabId: "tab-1" };
      const send = (event: object) =>
        Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(event)}\n`));

      yield* send({ type: "attached", ...key });
      yield* channel.awaitAttached(key, "5 seconds");
      const url = yield* channel.endpoint(key);
      const socket = new WebSocket(url);
      yield* Effect.addFinalizer(() => Effect.sync(() => socket.close()));
      const closed = new Promise<void>((resolve) =>
        socket.addEventListener("close", () => resolve()),
      );
      yield* Effect.promise(
        () => new Promise<void>((resolve) => socket.addEventListener("open", () => resolve())),
      );

      // Playwright waits on this socket for CDP replies; it must learn the tab is gone.
      yield* send({ type: "detached", ...key });
      yield* Effect.promise(() => closed).pipe(Effect.timeout("2 seconds"));
    }).pipe(
      Effect.scoped,
      Effect.provide(
        DesktopBrowserChannel.layer.pipe(
          Layer.provide(
            ServerConfig.layer({ ...config, desktopBrowserFd: 41, desktopBrowserControlFd: 42 }),
          ),
        ),
      ),
    );
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "desktop-browser-channel-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("refuses concurrent double-wrap of the same input fd and recovers after release", () =>
  Effect.gen(function* () {
    mockSocketCtor.mockReset();
    const input = yield* Queue.unbounded<Uint8Array>();
    vi.mocked(NodeStream.fromReadable).mockReturnValue(Stream.fromQueue(input));
    const config = yield* ServerConfig.ServerConfig;
    const channelLayer = DesktopBrowserChannel.layer.pipe(
      Layer.provide(
        ServerConfig.layer({ ...config, desktopBrowserFd: 61, desktopBrowserControlFd: 62 }),
      ),
    );

    const firstScope = yield* Scope.make();
    const firstCtx = yield* Layer.buildWithScope(channelLayer, firstScope);
    const first = Context.get(firstCtx, DesktopBrowserChannel.DesktopBrowserChannel);
    expect(first.available).toBe(true);
    expect(mockSocketCtor).toHaveBeenCalledTimes(1);

    const secondScope = yield* Scope.make();
    const secondCtx = yield* Layer.buildWithScope(channelLayer, secondScope);
    const second = Context.get(secondCtx, DesktopBrowserChannel.DesktopBrowserChannel);
    expect(second.available).toBe(false);
    expect(mockSocketCtor).toHaveBeenCalledTimes(1);

    yield* Scope.close(secondScope, Exit.void);
    yield* Scope.close(firstScope, Exit.void);

    const thirdScope = yield* Scope.make();
    const thirdCtx = yield* Layer.buildWithScope(channelLayer, thirdScope);
    const third = Context.get(thirdCtx, DesktopBrowserChannel.DesktopBrowserChannel);
    expect(third.available).toBe(true);
    expect(mockSocketCtor).toHaveBeenCalledTimes(2);
    yield* Scope.close(thirdScope, Exit.void);
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "desktop-browser-channel-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("degrades to unavailable without defecting when opening the input fd throws", () =>
  Effect.gen(function* () {
    mockSocketCtor.mockReset();
    const input = yield* Queue.unbounded<Uint8Array>();
    vi.mocked(NodeStream.fromReadable).mockReturnValue(Stream.fromQueue(input));
    const config = yield* ServerConfig.ServerConfig;
    const channelLayer = DesktopBrowserChannel.layer.pipe(
      Layer.provide(
        ServerConfig.layer({ ...config, desktopBrowserFd: 63, desktopBrowserControlFd: 64 }),
      ),
    );

    mockSocketCtor.mockImplementationOnce(() => {
      throw new TypeError("Unsupported fd type: UNKNOWN");
    });
    const first = yield* Effect.scoped(
      Layer.build(channelLayer).pipe(
        Effect.map((ctx) => Context.get(ctx, DesktopBrowserChannel.DesktopBrowserChannel)),
      ),
    );
    expect(first.available).toBe(false);

    mockSocketCtor.mockImplementationOnce(() => {
      throw Object.assign(new Error("open EEXIST"), { code: "EEXIST" });
    });
    const second = yield* Effect.scoped(
      Layer.build(channelLayer).pipe(
        Effect.map((ctx) => Context.get(ctx, DesktopBrowserChannel.DesktopBrowserChannel)),
      ),
    );
    expect(second.available).toBe(false);

    const third = yield* Effect.scoped(
      Layer.build(channelLayer).pipe(
        Effect.map((ctx) => Context.get(ctx, DesktopBrowserChannel.DesktopBrowserChannel)),
      ),
    );
    expect(third.available).toBe(true);
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "desktop-browser-channel-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);
