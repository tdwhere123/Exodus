// @effect-diagnostics globalFetch:off globalTimers:off globalDate:off - This browser and WebView transport runs without an Effect runtime.

import { flow } from "effect/Function";
import { createDuoControl } from "./duoControl.ts";
import { createCanvasFrameSink, type DeviceFrameSink } from "./frame.ts";
import { withDeviceHubQuery } from "./hubAccess.ts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
import type { DeviceScreenSize } from "./types.ts";
import {
  type DeviceStreamClient,
  type DuoPanelSinks,
  ICE_GATHERING_TIMEOUT_MS,
  type DeviceStreamTarget,
  type DeviceStreamEvents,
  isWebCodecsSupported,
  taggedJson,
  IOS_MSG_ORIENTATION,
  type DeviceStreamStatus,
  FIRST_FRAME_TIMEOUT_MS,
  RETRY_DELAY_MS,
} from "./streamProtocol.ts";

class StreamState {
  stopped = true;
  lastHomePress = -Infinity;
  socket: WebSocket | null = null;
  controller: AbortController | null = null;

  primeController: AbortController | null = null;
  videoDecoder: VideoDecoder | null = null;
  decodedVideoGeneration: number | null = null;
  iosInputAdmitted = false;
  iosInputUnavailable = false;
  timestamp = 0;
  awaitingKeyframe = true;
  screen: DeviceScreenSize | null = null;
  firstFrame = false;
  configuring = false;
  mjpeg = false;
  generation = 0;
  decoderEpoch = 0;
  frameTimer: ReturnType<typeof setTimeout> | null = null;
  videoReadTimer: ReturnType<typeof setTimeout> | null = null;
  mjpegImage: HTMLImageElement | null = null;
  releaseImage: (() => void) | null = null;
  videoGeneration = 0;
  panelClients: DeviceStreamClient[] = [];
  panelSinks: DuoPanelSinks | null = null;
  rotationCursor: DeviceScreenSize["orientation"] | null = null;
  pendingOrientation: { requestId: number } | null = null;
  iceGatheringDeadlineMs = ICE_GATHERING_TIMEOUT_MS;
  peer: { connection: RTCPeerConnection; sessionId: string; video: HTMLVideoElement } | null = null;
}

function createStreamSession(
  target: DeviceStreamTarget,
  output: HTMLCanvasElement | DeviceFrameSink,
  events: DeviceStreamEvents,
  resolve: MFunctionType = mFallback,
) {
  const { access, platform, deviceId } = target;
  const sink = "present" in output ? output : createCanvasFrameSink(output);
  // Android normally streams over serve-emu's socket; a serve-sim-only host serves it like iOS.
  const serveSimOnly = target.serveSimOnly === true;
  const avcc = platform === "ios" || serveSimOnly;
  const vendor = avcc ? "/vendor/serve-sim" : "/vendor/serve-emu";
  const device = encodeURIComponent(deviceId);
  const httpUrl = (path: string) =>
    withDeviceHubQuery(`${access.httpBase}${vendor}${path}`, access);
  const wsUrl = (path: string) => withDeviceHubQuery(`${access.wsBase}${vendor}${path}`, access);
  const useWebCodecs =
    isWebCodecsSupported() && !(platform === "ios" && target.preferMjpeg && !serveSimOnly);

  const streamState = new StreamState();
  const retryTimers = new Map<"video" | "input", ReturnType<typeof setTimeout>>();
  const duoControl = createDuoControl({
    send(request) {
      if (
        !streamState.iosInputAdmitted ||
        streamState.iosInputUnavailable ||
        streamState.socket?.readyState !== WebSocket.OPEN ||
        !streamState.screen?.supportsHingeAngle
      )
        return false;
      if (request.command.control === "physical" && !streamState.screen.supportsPhysicalOrientation)
        return false;
      try {
        streamState.pendingOrientation = null;
        if (request.command.control === "orientation") {
          const value = request.command.value;
          streamState.pendingOrientation = { requestId: request.requestId };
          streamState.rotationCursor = value;
          // Upstream serializes orientation with hinge commands, then broadcasts config.
          // An orientation-locked app can keep its framebuffer orientation after the sensor rotates.
          streamState.socket.send(taggedJson(IOS_MSG_ORIENTATION, { orientation: value }));
        } else streamState.socket.send(taggedJson(0x10, request));
        return true;
      } catch {
        return false;
      }
    },
    onChange(state) {
      if (!state.pending) streamState.pendingOrientation = null;
      events.onDuoControl?.(state);
    },
  });
  const videoPath = `/helper/${device}${target.panelId ? `/panel/${target.panelId}` : ""}/stream.avcc`;

  const mjpegUrl = () => httpUrl(`/helper/${device}/stream.mjpeg`);

  const setStatus = (status: DeviceStreamStatus, detail?: string) => {
    if (!streamState.stopped) events.onStatus(status, detail);
  };

  const clearFrameTimer = () => {
    if (streamState.frameTimer !== null) clearTimeout(streamState.frameTimer);
    streamState.frameTimer = null;
  };

  return {
    target,
    events,
    resolve,
    access,
    platform,
    sink,
    serveSimOnly,
    avcc,
    device,
    httpUrl,
    wsUrl,
    useWebCodecs,
    streamState,
    retryTimers,
    duoControl,
    videoPath,
    mjpegUrl,
    setStatus,
    clearFrameTimer,
  };
}

function createShutdown(ctx: ReturnType<typeof createStreamSession>) {
  const { access, avcc, device, httpUrl, streamState, retryTimers, duoControl, clearFrameTimer } =
    ctx;
  const closeDecoder = () => {
    streamState.decoderEpoch++;
    try {
      streamState.videoDecoder?.close();
    } catch {}
    streamState.videoDecoder = null;
    streamState.awaitingKeyframe = true;
  };

  const webRtcUrl = (action: "offer" | "close") =>
    httpUrl(avcc ? `/helper/${device}/webrtc/${action}` : `/webrtc/${action}?device=${device}`);

  const closePeer = () => {
    const current = streamState.peer;
    if (!current) return;
    streamState.peer = null;
    current.connection.close();
    current.video.srcObject = null;
    current.video.remove();
    // Releases the capture session; best effort because the page may be unloading.
    void fetch(webRtcUrl("close"), {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: current.sessionId }),
      credentials: access.credentials ? "include" : "same-origin",
    }).catch(() => {});
  };

  const stop = () => {
    if (streamState.stopped) return;
    streamState.stopped = true;
    streamState.generation++;
    streamState.videoGeneration++;
    duoControl.clear();
    streamState.rotationCursor = null;
    for (const panel of streamState.panelClients) panel.stop();
    streamState.panelClients = [];
    streamState.panelSinks = null;
    streamState.mjpeg = false;
    clearFrameTimer();
    if (streamState.videoReadTimer !== null) clearTimeout(streamState.videoReadTimer);
    streamState.videoReadTimer = null;
    streamState.releaseImage?.();
    streamState.releaseImage = null;
    streamState.mjpegImage = null;
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
    streamState.primeController?.abort();
    streamState.primeController = null;
    streamState.controller?.abort();
    streamState.controller = null;
    closePeer();
    const discarded = streamState.socket;
    streamState.socket = null;
    discarded?.close();
    closeDecoder();
  };

  return { ...ctx, closeDecoder, webRtcUrl, closePeer, stop };
}

function createPresentation(ctx: ReturnType<typeof createShutdown>) {
  const {
    events,
    resolve,
    sink,
    avcc,
    streamState,
    retryTimers,
    setStatus,
    clearFrameTimer,
    stop,
  } = ctx;
  const fail = (detail: string) => {
    if (streamState.stopped) return;
    stop();
    events.onInputConnected(false, detail);
    events.onStatus("error", detail);
  };

  const connecting = (detail?: string) => {
    streamState.firstFrame = false;
    if (streamState.frameTimer === null) {
      streamState.frameTimer = setTimeout(
        () => fail(resolve(msg("No video received from the device. Reconnect to try again."))),
        FIRST_FRAME_TIMEOUT_MS,
      );
    }
    setStatus("connecting", detail);
  };

  const frameReceived = () => {
    if (streamState.firstFrame) return;
    streamState.firstFrame = true;
    clearFrameTimer();
    setStatus("streaming");
  };

  const paint = (source: CanvasImageSource, width: number, height: number) => {
    if (streamState.stopped) return;
    if (!avcc && (streamState.screen?.width !== width || streamState.screen.height !== height)) {
      streamState.screen = {
        width,
        height,
        orientation: width > height ? "landscape_left" : "portrait",
      };
      events.onScreen(streamState.screen);
    }
    if (!sink.present(source, width, height)) {
      fail(resolve(msg("Could not display the device stream. Reconnect to try again.")));
      return;
    }
    frameReceived();
  };

  const scheduleRetry = (channel: "video" | "input", run: () => void) => {
    if (streamState.stopped || retryTimers.has(channel)) return;
    retryTimers.set(
      channel,
      setTimeout(() => {
        retryTimers.delete(channel);
        run();
      }, RETRY_DELAY_MS),
    );
  };

  const handleUnauthorized = () => {
    stop();
    events.onInputConnected(false);
    events.onUnauthorized();
  };

  return { ...ctx, fail, connecting, frameReceived, paint, scheduleRetry, handleUnauthorized };
}

export const createStreamPresentation = flow(
  createStreamSession,
  createShutdown,
  createPresentation,
);
