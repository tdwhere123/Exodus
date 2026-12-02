// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off - Playwright callbacks run outside the Effect runtime.
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@exodus/contracts/content";
import { constVoid } from "effect/Function";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { PENDING_ATTACHMENT_THREAD_SEGMENT } from "../../../platform/filesystem/rootPath.ts";
import * as ServerBrowserPage from "./ServerBrowserPage.ts";
import {
  ServerBrowserLaunchError,
  UNATTACHED_FILL_VIEWPORT,
  asRecord,
  num,
  sleepUntil,
  type EncoderWindow,
  type Recording,
  type ServerBrowserViewer,
  type ServerBrowserViewerOutput,
  modifiersOf,
  type ServerTab,
  type ViewerState,
} from "./host/ServerBrowserTab.ts";
import type { CDPSession } from "playwright-core";
import type { ServerBrowserRuntime } from "./host/ServerBrowserRuntime.ts";

const SCREENCAST_ACK_PACE_MS = 100;
const SCREENCAST_SETTLE_MS = 200;
const SCREENCAST_MOTION_FRAMES = 4;
const SCREENCAST_MOTION_WINDOW_MS = 300;
const SCREENCAST_MOTION_QUALITY = 50;
const VIEWER_STILL_TIMEOUT_MS = 2_000;
const VIEWER_OUTPUT_LIMIT = 64;
const RECORDING_SCREENCAST = { format: "jpeg", quality: 90, everyNthFrame: 1 } as const;
const RECORDING_BINARY_EXPORT_MIN_BYTES = 8 * 1024 * 1024;
const RECORDING_DOWNLOAD_TIMEOUT_MS = 5_000;
const AGENT_CURSOR_MOVE_MS = 160;
const AGENT_CURSOR_CLICK_LEAD_MS = 40;

export const installScreencast = (rt: ServerBrowserRuntime) => {
  const desktopChannel = rt.desktopChannel;
  const contexts = rt.contexts;
  const config = rt.config;
  const runFork = rt.runFork;
  const runSyncExit = rt.runSyncExit;
  const findTab = ((...args: Parameters<ServerBrowserRuntime["findTab"]>) =>
    rt.findTab(...args)) as ServerBrowserRuntime["findTab"];
  const broadcastControl = ((...args: Parameters<ServerBrowserRuntime["broadcastControl"]>) =>
    rt.broadcastControl(...args)) as ServerBrowserRuntime["broadcastControl"];
  const pushFileChooser = ((...args: Parameters<ServerBrowserRuntime["pushFileChooser"]>) =>
    rt.pushFileChooser(...args)) as ServerBrowserRuntime["pushFileChooser"];
  const broadcastViewport = ((...args: Parameters<ServerBrowserRuntime["broadcastViewport"]>) =>
    rt.broadcastViewport(...args)) as ServerBrowserRuntime["broadcastViewport"];
  const releaseViewerInput = ((...args: Parameters<ServerBrowserRuntime["releaseViewerInput"]>) =>
    rt.releaseViewerInput(...args)) as ServerBrowserRuntime["releaseViewerInput"];
  const dispatchViewerInput = ((...args: Parameters<ServerBrowserRuntime["dispatchViewerInput"]>) =>
    rt.dispatchViewerInput(...args)) as ServerBrowserRuntime["dispatchViewerInput"];
  const resolveDialog = ((...args: Parameters<ServerBrowserRuntime["resolveDialog"]>) =>
    rt.resolveDialog(...args)) as ServerBrowserRuntime["resolveDialog"];
  const reportLiveTabs = ((...args: Parameters<ServerBrowserRuntime["reportLiveTabs"]>) =>
    rt.reportLiveTabs(...args)) as ServerBrowserRuntime["reportLiveTabs"];

  const withCaptureLock = <A>(tab: ServerTab, operation: () => Promise<A>): Promise<A> => {
    const run = tab.captureLock.then(() => {
      if (tab.closing) throw new Error("The preview tab closed.");
      return operation();
    });
    tab.captureLock = run.then(constVoid, constVoid);
    return run;
  };

  const startRecording = (tab: ServerTab): Promise<Recording> => {
    const started = withCaptureLock(tab, async () => {
      if (tab.recording) return tab.recording;
      const encoder = await contexts.scratchPage();
      let session: CDPSession | null = null;
      try {
        await encoder.evaluate(ServerBrowserPage.recordingEncoderScript(rt.recordingFrameRate));
        // Seed idle pages before returning so an immediate stop has a frame to encode.
        const firstFrame = await ServerBrowserPage.captureViewport(tab.cdp, {
          format: "jpeg",
          quality: RECORDING_SCREENCAST.quality,
        });
        await encoder.evaluate(
          ([data, width]) =>
            (globalThis as unknown as EncoderWindow).__t3Recorder.frame(data, width),
          [firstFrame, tab.page.viewportSize()?.width ?? UNATTACHED_FILL_VIEWPORT.width] as const,
        );
        const opened = await tab.page.context().newCDPSession(tab.page);
        session = opened;
        const framesInFlight = new Set<Promise<void>>();
        // Chrome withholds frames while acks are outstanding, so ack on arrival and let a
        // slow encoder skip to the newest frame instead of throttling the capture.
        let pendingFrame: readonly [string, number] | null = null;
        const deliverPending = async () => {
          while (pendingFrame) {
            const next = pendingFrame;
            pendingFrame = null;
            const accepted = await encoder
              .evaluate(
                ([data, width]) =>
                  (globalThis as unknown as EncoderWindow).__t3Recorder.frame(data, width),
                next,
              )
              .catch(() => true);
            if (!accepted) {
              pendingFrame = null;
              await opened.send("Page.stopScreencast").catch(constVoid);
            }
          }
        };
        opened.on("Page.screencastFrame", (frame) => {
          void opened
            .send("Page.screencastFrameAck", { sessionId: frame.sessionId })
            .catch(constVoid);
          const cssWidth = tab.page.viewportSize()?.width ?? frame.metadata.deviceWidth;
          const delivering = framesInFlight.size > 0;
          pendingFrame = [frame.data, cssWidth];
          if (delivering) return;
          const delivered: Promise<void> = deliverPending().finally(() =>
            framesInFlight.delete(delivered),
          );
          framesInFlight.add(delivered);
        });
        await opened.send("Page.startScreencast", RECORDING_SCREENCAST);
        if (tab.closing) throw new Error("The tab closed while the recording started.");
        const recording: Recording = {
          encoder,
          session: opened,
          startedAt: new Date().toISOString(),
          framesInFlight,
        };
        tab.recording = recording;
        return recording;
      } catch (cause) {
        await encoder.close().catch(constVoid);
        await session?.detach().catch(constVoid);
        throw cause;
      }
    }).finally(() => {
      if (tab.recordingStart === started) tab.recordingStart = null;
    });
    tab.recordingStart = started;
    return started;
  };

  const withScreencastsPaused = <A>(tab: ServerTab, capture: () => Promise<A>): Promise<A> =>
    withCaptureLock(tab, async () => {
      tab.capturing += 1;
      const recording = tab.recording;
      try {
        await Promise.all([
          ...[...tab.viewers].map((viewer) => viewer.pause()),
          recording?.session.send("Page.stopScreencast").catch(constVoid),
        ]);
        return await capture();
      } finally {
        tab.capturing -= 1;

        await Promise.all([
          ...[...tab.viewers].map((viewer) => viewer.resume()),
          recording && tab.recording === recording
            ? recording.session.send("Page.startScreencast", RECORDING_SCREENCAST).catch(constVoid)
            : undefined,
        ]);
      }
    });

  const stopRecording = (tab: ServerTab) =>
    withCaptureLock(tab, async () => {
      const recording = tab.recording;
      if (!recording) {
        throw new ServerBrowserPage.ServerBrowserOperationError({
          tag: "PreviewAutomationRecordingNotActiveError",
          message: "No recording is active for this tab.",
        });
      }
      try {
        await recording.session.send("Page.stopScreencast").catch(constVoid);
        await Promise.all(recording.framesInFlight);
        await recording.session.detach().catch(constVoid);
        // A screencast can miss the last paint when the page goes idle.
        if (!tab.closing && !tab.dialog) {
          const finalFrame = await ServerBrowserPage.captureFinalRecordingFrame(
            tab.cdp,
            RECORDING_SCREENCAST.quality,
          );
          if (finalFrame !== undefined) {
            await recording.encoder
              .evaluate(
                ([data, width]) =>
                  (globalThis as unknown as EncoderWindow).__t3Recorder.frame(data, width),
                [
                  finalFrame,
                  tab.page.viewportSize()?.width ?? UNATTACHED_FILL_VIEWPORT.width,
                ] as const,
              )
              .catch(constVoid);
          }
        }
        const { mimeType, count, bytes } = await recording.encoder.evaluate(() =>
          (globalThis as unknown as EncoderWindow).__t3Recorder.stop(),
        );
        // Checked before the transfer so an oversized video never lands in this process.
        if (bytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationRecordingTooLargeError",
            message: "The recording is larger than the attachment limit.",
          });
        }
        if (!mimeType || bytes === 0) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message: "The recording captured no frames.",
          });
        }
        const extension = mimeType.startsWith("video/mp4") ? "mp4" : "webm";
        const pendingId = `${PENDING_ATTACHMENT_THREAD_SEGMENT}-${NodeCrypto.randomUUID()}-${extension}`;
        const path = NodePath.join(config.attachmentsDir, `${pendingId}.${extension}`);
        await NodeFSP.mkdir(config.attachmentsDir, { recursive: true });
        if (bytes >= RECORDING_BINARY_EXPORT_MIN_BYTES) {
          const stagedPath = `${path}.partial`;
          try {
            const [download] = await Promise.all([
              recording.encoder.waitForEvent("download", {
                timeout: RECORDING_DOWNLOAD_TIMEOUT_MS,
              }),
              recording.encoder.evaluate(() =>
                (globalThis as unknown as EncoderWindow).__t3Recorder.download(),
              ),
            ]);
            await download.saveAs(stagedPath);
            if ((await NodeFSP.stat(stagedPath)).size !== bytes) {
              throw new Error("The recording download is incomplete.");
            }
            await NodeFSP.rename(stagedPath, path);
          } finally {
            await NodeFSP.rm(stagedPath, { force: true }).catch(constVoid);
          }
        } else {
          const chunks: Array<Buffer> = [];
          for (let index = 0; index < count; index += 1) {
            const chunk = await recording.encoder.evaluate(
              (chunkIndex) =>
                (globalThis as unknown as EncoderWindow).__t3Recorder.chunk(chunkIndex),
              index,
            );
            chunks.push(Buffer.from(chunk, "base64"));
          }
          const data = Buffer.concat(chunks);
          if (data.byteLength !== bytes) throw new Error("The recording transfer is incomplete.");
          await NodeFSP.writeFile(path, data);
        }
        return {
          id: pendingId,
          tabId: tab.tabId,
          path,
          mimeType: mimeType.split(";")[0]!,
          sizeBytes: bytes,
          createdAt: new Date().toISOString(),
          uploadedAttachmentId: pendingId,
        };
      } finally {
        await recording.encoder.close().catch(constVoid);
        tab.recording = null;
      }
    });

  let pointerSequence = 0;
  const pointerFor =
    (tab: ServerTab): ServerBrowserPage.PointerReporter =>
    async ({ x, y }, phase) => {
      const encoder = tab.recording?.encoder;

      if (tab.viewers.size === 0 && !encoder && !tab.desktop) return;
      const show = (next: "move" | "click") => {
        const sequence = ++pointerSequence;
        for (const viewer of tab.viewers)
          viewer.push({ _tag: "pointer", phase: next, x, y, sequence });
        if (tab.desktop)
          runFork(
            desktopChannel.pointer(
              { threadId: tab.threadId, tabId: tab.tabId },
              { phase: next, x, y },
            ),
          );
        void encoder
          ?.evaluate(
            ([px, py, click]) =>
              (globalThis as unknown as EncoderWindow).__t3Recorder?.cursor(px, py, click),
            [x, y, next === "click"] as const,
          )
          .catch(constVoid);
      };
      show("move");
      await sleepUntil(Date.now() + AGENT_CURSOR_MOVE_MS);
      if (phase !== "click") return;
      show("click");
      await sleepUntil(Date.now() + AGENT_CURSOR_CLICK_LEAD_MS);
    };

  const attachViewer: ServerBrowserRuntime["attachViewer"] = Effect.fn(
    "ServerBrowser.attachViewer",
  )(function* (input) {
    const tab = yield* findTab(input.threadId, input.tabId);
    const output = yield* Queue.make<ServerBrowserViewerOutput>({
      capacity: VIEWER_OUTPUT_LIMIT,
      strategy: "dropping",
    });
    const session = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => tab.page.context().newCDPSession(tab.page),
        catch: (cause) => new ServerBrowserLaunchError({ cause }),
      }),
      (session) =>
        Effect.promise(() =>
          session
            .send("Page.stopScreencast")
            .catch(constVoid)
            .then(() => session.detach())
            .catch(constVoid),
        ),
    );
    const quality = Math.min(100, Math.max(1, Math.round(input.quality)));
    // Chromium may drop the final frame during a burst; send a still when it settles.
    let framesInFlight = 0;
    let mayHaveDropped = false;
    let motion = false;
    const recentFrames: Array<number> = [];
    let screencastParams = Promise.resolve();
    let screencastScale = 1;
    const startScreencast = (scale: number) => {
      screencastScale = scale;
      screencastParams = screencastParams.then(async () => {
        if (tab.capturing > 0) return;
        await session.send("Page.stopScreencast").catch(constVoid);
        await session
          .send("Page.startScreencast", {
            format: "jpeg",
            quality: screencastScale < 1 ? Math.min(quality, SCREENCAST_MOTION_QUALITY) : quality,
            maxWidth: Math.max(1, Math.round(input.maxWidth * screencastScale)),
            maxHeight: Math.max(1, Math.round(input.maxHeight * screencastScale)),
          })
          .catch(constVoid);
      });
      return screencastParams;
    };
    const viewer: ViewerState = {
      id: NodeCrypto.randomUUID(),
      canOperate: input.canOperate,
      pressedKeys: new Map(),
      pressedButtons: new Map(),
      push: (next) => {
        // Dropped frames must still release Chromium.
        if (Queue.offerUnsafe(output, next)) return;
        if (next._tag === "frame") runFork(next.ack);
        // State a stalled viewer cannot miss compacts its backlog. It runs
        // synchronously so an older compaction can never land after a newer one.
        else if (["gone", "reconnect", "control", "viewport", "fileChooser"].includes(next._tag)) {
          const dropped = runSyncExit(Queue.clear(output));
          if (dropped._tag === "Failure") return;
          const items = [...dropped.value, next];
          // Without its latest size and control the viewer cannot map input at all.
          const state = (["control", "viewport"] as const).flatMap(
            (tag) => items.findLast((item) => item._tag === tag) ?? [],
          );
          // Everything else is one-time; if it no longer fits, the oldest goes first.
          const rest = items.filter(
            (item) => item._tag !== "frame" && item._tag !== "control" && item._tag !== "viewport",
          );
          for (const item of [...rest.slice(state.length - VIEWER_OUTPUT_LIMIT), ...state])
            Queue.offerUnsafe(output, item);
          for (const item of dropped.value) if (item._tag === "frame") runFork(item.ack);
        }
      },
      pause: () => {
        screencastParams = screencastParams.then(() =>
          session.send("Page.stopScreencast").then(constVoid, constVoid),
        );
        return screencastParams;
      },
      resume: () => startScreencast(screencastScale),
      scrolledAt: 0,
      requestedSize: null,
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        tab.viewers.add(viewer);
        tab.viewerAttached?.resolve();
        tab.viewerAttached = null;
        reportLiveTabs();
      }),
      () =>
        Effect.promise(async () => {
          await tab.control.disconnect(viewer.id, () => releaseViewerInput(viewer, session));
          tab.viewers.delete(viewer);
          broadcastControl(tab);
          reportLiveTabs();
        }),
    );
    if (input.canOperate && tab.control.agentId === null && tab.control.controller === null) {
      yield* Effect.promise(() => tab.control.take(viewer.id));
    }
    broadcastControl(tab);
    pushFileChooser(tab);
    const pushStill = async () => {
      const data = await withCaptureLock(tab, async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            ServerBrowserPage.captureViewport(session, { format: "jpeg", quality }),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), VIEWER_STILL_TIMEOUT_MS);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }).catch(() => null);
      if (data) viewer.push({ _tag: "frame", data: Buffer.from(data, "base64"), ack: Effect.void });
    };
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (settleTimer !== null) clearTimeout(settleTimer);
      }),
    );
    let screencastStarted = false;
    session.on("Page.screencastFrame", (frame) => {
      screencastStarted = true;
      if (framesInFlight > 0) mayHaveDropped = true;
      framesInFlight += 1;
      const arrivedAt = Date.now();
      recentFrames.push(arrivedAt);
      while (recentFrames[0]! < arrivedAt - SCREENCAST_MOTION_WINDOW_MS) recentFrames.shift();
      if (
        !motion &&
        recentFrames.length >= SCREENCAST_MOTION_FRAMES &&
        arrivedAt - viewer.scrolledAt < SCREENCAST_MOTION_WINDOW_MS
      ) {
        motion = true;
        void startScreencast(0.5);
      } else if (motion && arrivedAt - viewer.scrolledAt > SCREENCAST_SETTLE_MS) {
        motion = false;
        recentFrames.length = 0;
        void startScreencast(1);
      }
      if (settleTimer !== null) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        if (!motion && !mayHaveDropped) return;
        mayHaveDropped = false;
        if (motion) {
          motion = false;
          recentFrames.length = 0;
          void startScreencast(1);
        }
        void pushStill();
      }, SCREENCAST_SETTLE_MS);
      viewer.push({
        _tag: "frame",
        data: Buffer.from(frame.data, "base64"),
        ack: Effect.promise(() =>
          sleepUntil(arrivedAt + SCREENCAST_ACK_PACE_MS).then(() => {
            framesInFlight -= 1;
            return session
              .send("Page.screencastFrameAck", { sessionId: frame.sessionId })
              .catch(constVoid);
          }),
        ),
      });
    });
    void broadcastViewport(tab).catch(constVoid);
    yield* Effect.promise(() => startScreencast(1));
    // An idle page does not repaint for a new screencast, so the viewer
    // starts from a still unless a live frame beat it.
    if (!screencastStarted) yield* Effect.forkScoped(Effect.promise(pushStill));
    return {
      output,
      input: (raw: unknown) =>
        Effect.promise(async () => {
          if (!viewer.canOperate) return;
          const message = asRecord(raw);
          if (!message) return;
          try {
            if (message.type === "takeControl") {
              const taking = tab.control.take(viewer.id);
              broadcastControl(tab);
              await taking;
              pushFileChooser(tab);
            } else if (message.type === "releaseControl") {
              const releasing = tab.control.release(viewer.id, () =>
                releaseViewerInput(viewer, session),
              );
              broadcastControl(tab);
              await releasing;
            } else if (
              message.type === "dialog" &&
              tab.control.controller === viewer.id &&
              typeof message.accept === "boolean"
            ) {
              await resolveDialog(tab, {
                accept: message.accept,
                ...(typeof message.promptText === "string"
                  ? { promptText: message.promptText }
                  : {}),
              });
            } else {
              const dispatch = async (input: Record<string, unknown>) => {
                await dispatchViewerInput(tab, session, viewer, input);
              };
              if (
                message.type === "mouse" &&
                message.action === "move" &&
                message.button === "none" &&
                message.buttons === 0
              ) {
                await tab.control.humanLatest(
                  viewer.id,
                  `hover:${modifiersOf(message)}`,
                  message,
                  dispatch,
                );
              } else if (message.type === "wheel") {
                // A reversal stays separate so scrolling clamped at an edge behaves as if unmerged.
                await tab.control.humanLatest(
                  viewer.id,
                  `wheel:${num(message.x)}:${num(message.y)}:${modifiersOf(message)}:${Math.sign(num(message.deltaX))}:${Math.sign(num(message.deltaY))}`,
                  message,
                  dispatch,
                  (waiting, next) => ({
                    ...next,
                    deltaX: num(waiting.deltaX) + num(next.deltaX),
                    deltaY: num(waiting.deltaY) + num(next.deltaY),
                  }),
                );
              } else {
                const copyRead = await tab.control.human(viewer.id, () =>
                  dispatchViewerInput(tab, session, viewer, message),
                );
                await copyRead?.();
              }
            }
          } catch {
            broadcastControl(tab);
          }
        }),
    } satisfies ServerBrowserViewer;
  });

  rt.withCaptureLock = withCaptureLock;
  rt.startRecording = startRecording;
  rt.withScreencastsPaused = withScreencastsPaused;
  rt.stopRecording = stopRecording;
  rt.pointerFor = pointerFor;
  rt.attachViewer = attachViewer;
};
