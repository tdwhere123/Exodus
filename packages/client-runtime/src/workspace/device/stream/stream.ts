// @effect-diagnostics globalFetch:off globalTimers:off globalDate:off - This browser and WebView transport runs without an Effect runtime.

import * as Option from "effect/Option";
import { type DeviceFrameSink } from "./frame.ts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
import { createVideoTransport } from "./videoTransport.ts";
import {
  type DuoPanelSinks,
  IOS_TAG_INPUT_ADMITTED,
  decoder,
  decodeControlReply,
  IOS_TAG_SCREEN_CONFIG,
  decodeScreenConfig,
  leaseEnded,
  isVideoSessionMessage,
  parseSemuPacket,
  scanAccessUnit,
  avcCodecString,
  taggedJson,
  IOS_MSG_TOUCH,
  hidUsageForCode,
  IOS_MSG_KEY,
  ANDROID_KEYCODE_BY_KEY,
  type DeviceStreamClient,
  utf8ByteLength,
  ANDROID_MAX_TEXT_BYTES,
  ANDROID_MAX_TEXT_CHUNKS,
  HOME_DOUBLE_TAP_MS,
  IOS_MSG_BUTTON,
  IOS_ORIENTATIONS,
  IOS_MSG_ORIENTATION,
  type DeviceStreamTarget,
  type DeviceStreamEvents,
} from "./streamProtocol.ts";
import { createStreamPresentation } from "./streamSession.ts";

export {
  type DeviceStreamStatus,
  type DuoPanelSinks,
  type DeviceStreamEvents,
  type DeviceStreamTarget,
  type DeviceHardwareButton,
  avcCodecString,
  parseSemuPacket,
  scanAccessUnit,
  type AvccChunk,
  AvccDemuxer,
  type DeviceStreamClient,
} from "./streamProtocol.ts";

export type { DeviceScreenSize } from "./types.ts";

function createPanels(ctx: ReturnType<typeof createVideoTransport>) {
  const { target, events, access, sink, device, httpUrl, streamState, handleUnauthorized } = ctx;
  /**
   * serve-sim's helper only accepts HID and pushes its screen config once
   * screen capture is running, and the AVCC stream does not reliably start
   * it. Touching the MJPEG endpoint does; one aborted request is enough.
   */
  const primeIosHelper = async (session: number) => {
    const controller = new AbortController();
    streamState.primeController = controller;
    const timeout = setTimeout(() => controller.abort(), 2_000);
    try {
      const response = await fetch(httpUrl(`/helper/${device}/stream.mjpeg`), {
        signal: controller.signal,
        credentials: access.credentials ? "include" : "same-origin",
      });
      if (streamState.stopped || streamState.generation !== session) return;
      if (response.status === 401 || response.status === 403) return handleUnauthorized();
      await response.body?.getReader().read();
    } catch {
    } finally {
      clearTimeout(timeout);
      controller.abort();
      if (streamState.primeController === controller) streamState.primeController = null;
    }
  };

  // Both helpers advertise WebRTC here. A locked serve-sim refuses AVCC and MJPEG.
  const startDuoVideo = (panels: DuoPanelSinks) => {
    for (const panel of streamState.panelClients) panel.stop();
    // Physical handoff elects a native surface. Fixed-panel encoders can keep
    // an inactive shutdown frame after election, so this build uses one active
    // feed instead of decoding a third stream alongside the two fixed feeds.
    const ids = streamState.screen?.supportsPhysicalOrientation
      ? ([null] as const)
      : ([1, 3] as const);
    streamState.panelClients = ids.map((id) => {
      const output = id === 1 ? panels.cover : panels.inner;
      return createDeviceStreamClient(
        { ...target, ...(id === null ? {} : { panelId: id }), videoOnly: true },
        {
          present(source, width, height) {
            if (id === null) {
              return sink.present(source, width, height);
            }
            // An inactive native LCD can emit its shutdown black frame. Retain its last useful image.
            if (streamState.screen?.screenId !== id) return true;
            const retained = output.present(source, width, height);
            const primary = sink.present(source, width, height);
            return retained && primary;
          },
        },
        {
          onStatus: (status, detail) => {
            if (status === "error") events.onDuoUnavailable?.(detail);
          },
          onScreen: () => {},
          onInputConnected: () => {},
          onMjpegFallback: () => {},
          onUnauthorized: handleUnauthorized,
        },
      );
    });
    for (const panel of streamState.panelClients) panel.start();
  };

  return { ...ctx, primeIosHelper, startDuoVideo };
}

function createIosInput(ctx: ReturnType<typeof createPanels>) {
  const {
    events,
    resolve,
    access,
    serveSimOnly,
    device,
    wsUrl,
    streamState,
    duoControl,
    fail,
    scheduleRetry,
    handleUnauthorized,
    primeIosHelper,
    startDuoVideo,
  } = ctx;
  const connectIosInput = async () => {
    if (streamState.stopped) return;
    const session = streamState.generation;
    if (!serveSimOnly) await primeIosHelper(session);
    if (streamState.stopped || streamState.generation !== session) return;
    const ws = new WebSocket(wsUrl(`/helper/ws?device=${device}`));
    ws.binaryType = "arraybuffer";
    streamState.socket = ws;
    streamState.iosInputAdmitted = false;
    streamState.iosInputUnavailable = false;
    ws.onmessage = (event) => {
      if (streamState.stopped || streamState.socket !== ws) return;
      if (!(event.data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(event.data);
      if (streamState.socket !== ws || streamState.stopped || bytes.length < 1) return;
      if (bytes[0] === IOS_TAG_INPUT_ADMITTED) {
        streamState.iosInputAdmitted = true;
        events.onInputConnected(!streamState.iosInputUnavailable);
        return;
      }
      try {
        const payload: unknown = JSON.parse(decoder.decode(bytes.subarray(1)));
        if (bytes[0] === 0x90) {
          const reply = decodeControlReply(payload);
          if (Option.isSome(reply)) duoControl.receive(reply.value);
        } else if (bytes[0] === IOS_TAG_SCREEN_CONFIG) {
          const config = decodeScreenConfig(payload);
          if (Option.isSome(config)) {
            streamState.iosInputUnavailable = config.value.inputUnavailable === true;
            events.onInputConnected(
              streamState.iosInputAdmitted && !streamState.iosInputUnavailable,
              streamState.iosInputUnavailable
                ? resolve(msg("Simulator input is unavailable"))
                : undefined,
            );
            const previous = streamState.screen;
            streamState.screen = config.value;
            if (
              streamState.screen.hingePose &&
              streamState.screen.hingePose !== previous?.hingePose
            )
              streamState.rotationCursor =
                streamState.screen.hingePose === "laptop" ? "landscape_left" : "portrait";
            else if (streamState.screen.orientation !== previous?.orientation)
              streamState.rotationCursor = streamState.screen.orientation;
            streamState.panelSinks?.onScreen?.(streamState.screen);
            events.onScreen(streamState.screen);
            // A surface election can leave an existing decoder on the former
            // encoder description. Reopen only video to acquire the elected
            // surface's seed and codec configuration; HID and the viewer stay.
            if (
              streamState.panelSinks &&
              streamState.screen.supportsPhysicalOrientation &&
              previous &&
              streamState.screen.screenId !== previous.screenId
            )
              startDuoVideo(streamState.panelSinks);
            if (streamState.pendingOrientation) {
              const receipt = streamState.pendingOrientation;
              streamState.pendingOrientation = null;
              duoControl.receive({
                requestId: receipt.requestId,
                ok: true,
              });
            }
          }
        }
      } catch {}
    };
    ws.onclose = (event) => {
      if (streamState.socket !== ws) return;
      streamState.socket = null;
      streamState.iosInputAdmitted = false;
      duoControl.clear();
      streamState.rotationCursor = null;
      if (streamState.stopped) return;
      if (event.code === 4001)
        return fail(
          leaseEnded(
            event.reason || resolve(msg("ended", { $context: "device lease end reason" })),
            resolve,
          ),
        );
      events.onInputConnected(
        false,
        event.reason || (event.code === 1006 ? "input socket refused" : `closed ${event.code}`),
      );
      // A rejected HTTP upgrade surfaces as 1006, including an expired stream ticket.
      if (
        event.code === 1008 ||
        event.code === 4401 ||
        (event.code === 1006 && access.query.wsTicket)
      )
        return handleUnauthorized();
      scheduleRetry("input", () => void connectIosInput());
    };
    ws.onerror = () => ws.close();
  };

  /** `inputOnly` keeps a socket for input beside a WebRTC feed, so its reconnects leave video alone. */

  return { ...ctx, connectIosInput };
}

function createAndroidInput(ctx: ReturnType<typeof createIosInput>) {
  const {
    target,
    events,
    resolve,
    access,
    device,
    wsUrl,
    useWebCodecs,
    streamState,
    closeDecoder,
    fail,
    connecting,
    scheduleRetry,
    handleUnauthorized,
    probeWebRtc,
    readWebRtc,
    requestKeyframe,
    configureDecoder,
    decode,
  } = ctx;
  const connectAndroid = (inputOnly = false) => {
    if (streamState.stopped) return;
    const ws = new WebSocket(
      wsUrl(`/ws?device=${device}&${inputOnly ? "video=0" : "frame-meta=1"}`),
    );
    ws.binaryType = "arraybuffer";
    streamState.socket = ws;
    ws.onopen = () => {
      if (streamState.stopped || streamState.socket !== ws) return;
      if (!inputOnly) connecting();
      events.onInputConnected(true);
    };
    ws.onmessage = (event) => {
      if (streamState.stopped || streamState.socket !== ws || inputOnly) return;
      if (typeof event.data === "string") {
        // The encoder restarts at a new size when the device rotates; the
        // next keyframe carries a fresh SPS, so the decoder is rebuilt from it.
        if (isVideoSessionMessage(event.data)) {
          closeDecoder();
          streamState.configuring = false;
          connecting();
          requestKeyframe();
        }
        return;
      }
      if (!(event.data instanceof ArrayBuffer)) return;
      const packet = parseSemuPacket(event.data);
      const needsScan =
        packet.isKey === null ||
        (packet.isKey &&
          (!streamState.videoDecoder || streamState.videoDecoder.state !== "configured"));
      const scanned = needsScan ? scanAccessUnit(packet.data) : null;
      const isKey = packet.isKey ?? scanned?.isKey ?? false;
      if (
        scanned?.sps &&
        (!streamState.videoDecoder || streamState.videoDecoder.state !== "configured")
      ) {
        if (streamState.configuring) return;
        streamState.configuring = true;
        const epoch = streamState.decoderEpoch;
        const isCurrent = () => !streamState.stopped && streamState.socket === ws;
        void configureDecoder({ codec: avcCodecString(scanned.sps) }, isCurrent).then(
          (configured) => {
            if (!isCurrent() || epoch !== streamState.decoderEpoch) return;
            streamState.configuring = false;
            streamState.awaitingKeyframe = true;
            if (configured) requestKeyframe();
          },
        );
        return;
      }
      if (!streamState.videoDecoder || streamState.videoDecoder.state !== "configured") {
        if (!isKey) requestKeyframe();
        return;
      }
      decode(isKey, packet.data, packet.timestamp);
    };
    ws.onclose = (event) => {
      if (streamState.socket !== ws) return;
      streamState.socket = null;
      closeDecoder();
      if (streamState.stopped) return;
      events.onInputConnected(false, event.reason || `closed ${event.code}`);
      if (
        event.code === 1008 ||
        event.code === 4401 ||
        (event.code === 1006 && access.query.wsTicket)
      )
        return handleUnauthorized();
      if (!inputOnly) {
        streamState.configuring = false;
        connecting(event.reason || undefined);
      }
      // A full socket re-probes, so one failed /api read does not pin SEMU on a WebRTC host.
      scheduleRetry("input", () => (inputOnly ? connectAndroid(true) : void startAndroid()));
    };
    ws.onerror = () => ws.close();
  };

  const startAndroid = async () => {
    const session = streamState.generation;
    const settings = await probeWebRtc();
    if (streamState.stopped || streamState.generation !== session) return;
    if (settings) {
      if (typeof RTCPeerConnection === "undefined")
        return fail(resolve(msg("This browser cannot receive the device's WebRTC stream.")));
      if (!target.videoOnly) connectAndroid(true);
      void readWebRtc(settings);
    } else if (target.videoOnly) {
      fail(resolve(msg("Read-only Android viewing requires a device host with WebRTC.")));
    } else if (useWebCodecs) connectAndroid();
    else
      fail(resolve(msg("This browser cannot decode the Android stream (WebCodecs unavailable).")));
  };

  return { ...ctx, startAndroid };
}

function createControls(ctx: ReturnType<typeof createAndroidInput>) {
  const {
    target,
    resolve,
    platform,
    serveSimOnly,
    avcc,
    useWebCodecs,
    streamState,
    fail,
    connecting,
    fallBackToMjpeg,
    readIosVideo,
    connectIosInput,
    startAndroid,
  } = ctx;
  const start = () => {
    if (!streamState.stopped) return;
    streamState.stopped = false;
    streamState.generation++;
    streamState.configuring = false;
    streamState.iosInputAdmitted = false;
    streamState.iosInputUnavailable = false;
    connecting();
    if (serveSimOnly) {
      if (!target.videoOnly) void connectIosInput();
      if (useWebCodecs) void readIosVideo();
      else
        fail(
          resolve(msg("This browser cannot decode this device's stream (WebCodecs unavailable).")),
        );
    } else if (platform === "ios") {
      if (!target.videoOnly) void connectIosInput();
      if (useWebCodecs) void readIosVideo();
      else fallBackToMjpeg();
    } else void startAndroid();
  };

  const send = (payload: Uint8Array<ArrayBuffer> | string) => {
    if (
      !streamState.stopped &&
      (!avcc || (streamState.iosInputAdmitted && !streamState.iosInputUnavailable)) &&
      streamState.socket?.readyState === WebSocket.OPEN
    )
      streamState.socket.send(payload);
  };

  const rawPoint = (x: number, y: number) => {
    // serve-sim streams the raw framebuffer; rotated devices need input
    // remapped into that raw space.
    if (
      platform !== "ios" ||
      !streamState.screen ||
      streamState.screen.width > streamState.screen.height
    )
      return { x, y };
    switch (streamState.screen.orientation) {
      case "landscape_left":
        return { x: y, y: 1 - x };
      case "landscape_right":
        return { x: 1 - y, y: x };
      case "portrait_upside_down":
        return { x: 1 - x, y: 1 - y };
      default:
        return { x, y };
    }
  };

  return { ...ctx, start, send, rawPoint };
}

function createTouchControls(ctx: ReturnType<typeof createControls>) {
  const {
    target,
    platform,
    avcc,
    useWebCodecs,
    streamState,
    retryTimers,
    duoControl,
    closeDecoder,
    closePeer,
    stop,
    setMjpegImage,
    readIosVideo,
    startDuoVideo,
    start,
    send,
    rawPoint,
  } = ctx;
  return {
    start,
    stop,
    setMjpegImage,
    controlDuo: duoControl.enqueue,
    sendRawTouch: (phase, x, y) => {
      if (platform === "ios") send(taggedJson(IOS_MSG_TOUCH, { type: phase, x, y }));
    },
    setDuoPanels(panels) {
      if (
        platform !== "ios" ||
        target.videoOnly ||
        streamState.stopped ||
        streamState.panelSinks === panels
      )
        return;
      if (panels && !streamState.screen?.supportsHingeAngle) return;
      streamState.panelSinks = panels;
      streamState.videoGeneration++;
      streamState.controller?.abort();
      streamState.controller = null;
      closePeer();
      closeDecoder();
      const retry = retryTimers.get("video");
      if (retry) clearTimeout(retry);
      retryTimers.delete("video");
      for (const panel of streamState.panelClients) panel.stop();
      streamState.panelClients = [];
      if (!panels) {
        if (useWebCodecs) void readIosVideo();
        return;
      }
      startDuoVideo(panels);
    },
    sendTouch: (phase, x, y) => {
      if (avcc) {
        send(taggedJson(IOS_MSG_TOUCH, { type: phase, ...rawPoint(x, y) }));
        return;
      }
      const action = phase === "begin" ? "down" : phase === "move" ? "move" : "up";
      send(JSON.stringify({ type: "touch", action, x, y }));
    },
    sendKey: (event, phase) => {
      if (avcc) {
        const usage = hidUsageForCode(event.code);
        if (usage !== null) send(taggedJson(IOS_MSG_KEY, { type: phase, usage }));
        return;
      }
      if (phase !== "down") return;
      if (event.key === "Escape") return send(JSON.stringify({ type: "back" }));
      const keycode = ANDROID_KEYCODE_BY_KEY[event.key];
      if (keycode !== undefined) return send(JSON.stringify({ type: "key", keycode }));
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
        send(JSON.stringify({ type: "text", text: event.key }));
      }
    },
  } satisfies Pick<
    DeviceStreamClient,
    | "start"
    | "stop"
    | "setMjpegImage"
    | "controlDuo"
    | "sendRawTouch"
    | "setDuoPanels"
    | "sendTouch"
    | "sendKey"
  >;
}

function createHardwareControls(ctx: ReturnType<typeof createControls>) {
  const { platform, avcc, streamState, duoControl, send } = ctx;
  return {
    sendText: (text) => {
      if (avcc) return;
      let chunk = "";
      let chunkBytes = 0;
      let sentChunks = 0;
      for (const character of text) {
        const characterBytes = utf8ByteLength(character.codePointAt(0)!);
        if (chunkBytes + characterBytes > ANDROID_MAX_TEXT_BYTES) {
          send(JSON.stringify({ type: "text", text: chunk }));
          if (++sentChunks >= ANDROID_MAX_TEXT_CHUNKS) return;
          chunk = "";
          chunkBytes = 0;
        }
        chunk += character;
        chunkBytes += characterBytes;
      }
      if (chunk.length > 0) send(JSON.stringify({ type: "text", text: chunk }));
    },
    pressButton: (pressed) => {
      const now = Date.now();
      const doubleHome = pressed === "home" && now - streamState.lastHomePress < HOME_DOUBLE_TAP_MS;
      streamState.lastHomePress = pressed === "home" && !doubleHome ? now : -Infinity;
      const button = doubleHome ? "appSwitcher" : pressed;
      if (avcc) {
        const name =
          button === "home"
            ? "home"
            : button === "appSwitcher" || button === "recents"
              ? "app_switcher"
              : button === "power"
                ? "lock"
                : button === "back" && platform === "android"
                  ? "back"
                  : null;
        if (name) send(taggedJson(IOS_MSG_BUTTON, { button: name }));
        return;
      }
      const type = button === "appSwitcher" ? "recents" : button;
      if (type === "home" || type === "back" || type === "recents" || type === "power") {
        send(JSON.stringify({ type }));
      }
    },
    rotate: () => {
      if (platform !== "ios") return;
      const current = streamState.screen?.supportsHingeAngle
        ? (streamState.rotationCursor ?? streamState.screen.orientation)
        : (streamState.screen?.orientation ?? "portrait");
      const next =
        IOS_ORIENTATIONS[(IOS_ORIENTATIONS.indexOf(current) + 1) % IOS_ORIENTATIONS.length]!;
      if (streamState.screen?.supportsHingeAngle) {
        streamState.rotationCursor = next;
        duoControl.enqueue({ control: "orientation", value: next });
      } else send(taggedJson(IOS_MSG_ORIENTATION, { orientation: next }));
    },
    setOrientation: (orientation) => {
      if (platform === "ios") send(taggedJson(IOS_MSG_ORIENTATION, { orientation }));
    },
  } satisfies Pick<DeviceStreamClient, "sendText" | "pressButton" | "rotate" | "setOrientation">;
}

export function createDeviceStreamClient(
  target: DeviceStreamTarget,
  output: HTMLCanvasElement | DeviceFrameSink,
  events: DeviceStreamEvents,
  resolve: MFunctionType = mFallback,
): DeviceStreamClient {
  const presentationContext = createStreamPresentation(target, output, events, resolve);
  const avccReaderContext = createVideoTransport(presentationContext);
  const panelsContext = createPanels(avccReaderContext);
  const iosInputContext = createIosInput(panelsContext);
  const androidInputContext = createAndroidInput(iosInputContext);
  const controlsContext = createControls(androidInputContext);
  return { ...createTouchControls(controlsContext), ...createHardwareControls(controlsContext) };
}
