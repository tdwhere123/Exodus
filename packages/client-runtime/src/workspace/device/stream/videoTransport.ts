// @effect-diagnostics globalFetch:off globalTimers:off globalDate:off - This browser and WebView transport runs without an Effect runtime.

import { flow } from "effect/Function";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { createStreamPresentation } from "./streamSession.ts";
import {
  type WebRtcSettings,
  TRANSPORT_PROBE_TIMEOUT_MS,
  decodeServeSimApi,
  decodeWebRtcSettings,
  webRtcSessionId,
  WEBRTC_STALL_CHECK_MS,
  WEBRTC_STALL_TIMEOUT_MS,
  ICE_GATHERING_TIMEOUT_MS,
  ICE_GATHERING_MAX_TIMEOUT_MS,
  decodeWebRtcAnswer,
  MJPEG_FRAME_CHECK_MS,
  SOFT_DECODE_QUEUE,
  FRAME_DURATION_US,
  type AvccChunk,
  avcCodecString,
  AvccDemuxer,
  decodeTransportLocked,
  FIRST_FRAME_TIMEOUT_MS,
  decodeLeaseEnd,
  decoder,
  leaseEnded,
} from "./streamProtocol.ts";

function createPeer(ctx: ReturnType<typeof createStreamPresentation>) {
  const { access, device, httpUrl, streamState, closePeer } = ctx;
  const probeWebRtc = async (): Promise<WebRtcSettings | null> => {
    const probe = new AbortController();
    const timeout = setTimeout(() => probe.abort(), TRANSPORT_PROBE_TIMEOUT_MS);
    try {
      const response = await fetch(httpUrl(`/api?device=${device}`), {
        signal: probe.signal,
        credentials: access.credentials ? "include" : "same-origin",
      });
      if (!response.ok) return null;
      const api = decodeServeSimApi(await response.json());
      if (Option.isNone(api)) return null;
      const settings = decodeWebRtcSettings(api.value.streamSettings ?? api.value.stream);
      return Option.isSome(settings) ? settings.value : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  };

  const openPeer = (settings: WebRtcSettings) => {
    const lifecycle = streamState.generation;
    const feedGeneration = ++streamState.videoGeneration;
    closePeer();
    const connection = new RTCPeerConnection({
      ...(settings.iceServers
        ? {
            iceServers: settings.iceServers.map((server) => ({
              ...server,
              urls: typeof server.urls === "string" ? server.urls : [...server.urls],
            })),
          }
        : {}),
      iceTransportPolicy: settings.iceTransportPolicy ?? "all",
    });
    // Frames only reach requestVideoFrameCallback from a video that is in the
    // document; it stays invisible because the sink paints them.
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("aria-hidden", "true");
    video.style.cssText =
      "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:0;top:0";
    document.body.append(video);
    const current = { connection, sessionId: webRtcSessionId(), video };
    streamState.peer = current;
    const isCurrent = () =>
      !streamState.stopped &&
      streamState.generation === lifecycle &&
      streamState.videoGeneration === feedGeneration &&
      streamState.peer === current;
    return { current, connection, video, isCurrent };
  };
  return { ...ctx, probeWebRtc, openPeer };
}

function createPeerMonitor(ctx: ReturnType<typeof createPeer>) {
  const { resolve, streamState, closePeer, connecting, paint, scheduleRetry, openPeer } = ctx;
  const watchPeer = (
    { video, connection, isCurrent }: ReturnType<typeof openPeer>,
    reconnect: () => void,
  ) => {
    // After the first frame nothing else bounds a feed that stops: the peer
    // can sit `disconnected` with the last frame on the canvas. A long gap
    // between frames reconnects through the same path as a failed connection.
    let checksWithoutFrame = 0;
    let watchdog: ReturnType<typeof setInterval> | null = null;
    const clearWatchdog = () => {
      if (watchdog !== null) clearInterval(watchdog);
      watchdog = null;
    };
    const retry = (detail: string) => {
      clearWatchdog();
      if (!isCurrent()) return;
      closePeer();
      connecting(detail);
      scheduleRetry("video", reconnect);
    };
    const presentFrame = () => {
      if (!isCurrent()) {
        clearWatchdog();
        return;
      }
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        paint(video, video.videoWidth, video.videoHeight);
        checksWithoutFrame = 0;
        watchdog ??= setInterval(() => {
          if (!isCurrent()) return clearWatchdog();
          checksWithoutFrame++;
          if (checksWithoutFrame * WEBRTC_STALL_CHECK_MS >= WEBRTC_STALL_TIMEOUT_MS) {
            retry(resolve(msg("Device stream stalled. Reconnecting…")));
          }
        }, WEBRTC_STALL_CHECK_MS);
      }
      video.requestVideoFrameCallback(presentFrame);
    };
    const transceiver = connection.addTransceiver("video", { direction: "recvonly" });
    const codecs = RTCRtpReceiver.getCapabilities("video")?.codecs ?? [];
    if (codecs.length > 0) {
      // serve-sim encodes H.264; other codecs stay as fallbacks it may refuse.
      transceiver.setCodecPreferences([
        ...codecs.filter((codec) => codec.mimeType.toLowerCase() === "video/h264"),
        ...codecs.filter((codec) => codec.mimeType.toLowerCase() !== "video/h264"),
      ]);
    }
    connection.ontrack = (event) => {
      if (!isCurrent()) return;
      streamState.iceGatheringDeadlineMs = ICE_GATHERING_TIMEOUT_MS;
      video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      void video.play().catch(() => {});
      video.requestVideoFrameCallback(presentFrame);
    };
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === "failed")
        retry(resolve(msg("Device stream connection failed. Reconnecting…")));
    };
    return retry;
  };
  return { ...ctx, watchPeer };
}

function createWebRtc(ctx: ReturnType<typeof createPeerMonitor>) {
  const {
    events,
    resolve,
    access,
    streamState,
    webRtcUrl,
    fail,
    connecting,
    handleUnauthorized,
    probeWebRtc,
    openPeer,
    watchPeer,
  } = ctx;
  const readWebRtc = async (settings: WebRtcSettings) => {
    const peer = openPeer(settings);
    const { connection, current, isCurrent } = peer;
    const retry = watchPeer(peer, () => void readWebRtc(settings));
    try {
      await connection.setLocalDescription(await connection.createOffer());
      const gathered = await new Promise<boolean>((resolve) => {
        if (connection.iceGatheringState === "complete") return resolve(true);
        const timer = setTimeout(() => done(false), streamState.iceGatheringDeadlineMs);
        function done(complete: boolean) {
          clearTimeout(timer);
          connection.removeEventListener("icegatheringstatechange", changed);
          resolve(complete);
        }
        function changed() {
          if (connection.iceGatheringState === "complete") done(true);
        }
        connection.addEventListener("icegatheringstatechange", changed);
      });
      if (!isCurrent()) return;
      // serve-sim takes all candidates in the offer; later candidates never trickle.
      // Cloud simulators need a reflexive or relay candidate, so retry incomplete offers with
      // longer deadlines up to the bound, then send what was gathered.
      const sdp = connection.localDescription?.sdp ?? "";
      if (
        !gathered &&
        !/^a=candidate:.* typ (?:srflx|relay)\b/m.test(sdp) &&
        streamState.iceGatheringDeadlineMs < ICE_GATHERING_MAX_TIMEOUT_MS
      ) {
        streamState.iceGatheringDeadlineMs = Math.min(
          streamState.iceGatheringDeadlineMs * 2,
          ICE_GATHERING_MAX_TIMEOUT_MS,
        );
        return retry(resolve(msg("Device stream found no network candidates yet. Retrying…")));
      }
      const response = await fetch(webRtcUrl("offer"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "offer",
          sdp: connection.localDescription?.sdp,
          sessionId: current.sessionId,
          codec: "h264",
        }),
        credentials: access.credentials ? "include" : "same-origin",
      });
      if (!isCurrent()) {
        await response.body?.cancel();
        return;
      }
      if (response.status === 401 || response.status === 403) return handleUnauthorized();
      // 409: another viewer is still negotiating with this simulator.
      if (!response.ok)
        return retry(
          resolve(
            msg("Device stream offer failed ({status}). Retrying…", { status: response.status }),
          ),
        );
      const answer = decodeWebRtcAnswer(await response.json());
      if (!isCurrent()) return;
      if (Option.isNone(answer))
        return retry(resolve(msg("Device stream returned an invalid answer. Retrying…")));
      await connection.setRemoteDescription(answer.value);
    } catch (cause) {
      retry((cause as Error).message);
    }
  };

  /**
   * Called once AVCC or MJPEG was refused. `locked` means serve-sim already
   * said it streams WebRTC only, so a missing /api answer still switches.
   */
  const switchToWebRtc = async (failure: string, locked: boolean) => {
    const session = streamState.generation;
    if (typeof RTCPeerConnection === "undefined") return fail(failure);
    const settings = (await probeWebRtc()) ?? (locked ? { transport: "webrtc" as const } : null);
    if (streamState.stopped || streamState.generation !== session) return;
    if (!settings) return fail(failure);
    if (streamState.mjpeg) {
      streamState.mjpeg = false;
      streamState.releaseImage?.();
      streamState.releaseImage = null;
      events.onCanvasVideo?.();
    }
    // MJPEG may have shown frames already: say the stream is connecting again
    // rather than leave a blank canvas until the first WebRTC frame.
    connecting(resolve(msg("Switching to WebRTC.")));
    void readWebRtc(settings);
  };

  return { ...ctx, readWebRtc, switchToWebRtc };
}

function createMjpeg(ctx: ReturnType<typeof createWebRtc>) {
  const {
    events,
    resolve,
    streamState,
    mjpegUrl,
    closeDecoder,
    fail,
    connecting,
    frameReceived,
    switchToWebRtc,
  } = ctx;
  const observeMjpegImage = () => {
    streamState.releaseImage?.();
    streamState.releaseImage = null;
    const image = streamState.mjpegImage;
    if (!image || streamState.stopped || !streamState.mjpeg) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let released = false;
    const check = () => {
      if (released || streamState.stopped) return;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (image.naturalWidth > 0 && image.naturalHeight > 0) frameReceived();
      else {
        // Multipart images may not emit load until the response ends.
        timer = setTimeout(check, MJPEG_FRAME_CHECK_MS);
      }
    };
    const error = () => {
      if (released) return;
      const failure = resolve(msg("Could not receive the device stream. Reconnect to try again."));
      // An <img> cannot read the 409 that a WebRTC-only serve-sim answers with.
      if (typeof RTCPeerConnection === "undefined") fail(failure);
      else void switchToWebRtc(failure, false);
    };
    image.addEventListener("load", check);
    image.addEventListener("error", error);
    streamState.releaseImage = () => {
      released = true;
      if (timer !== null) clearTimeout(timer);
      image.removeEventListener("load", check);
      image.removeEventListener("error", error);
      image.removeAttribute("src");
    };
    image.src = mjpegUrl();
    check();
  };

  const setMjpegImage = (image: HTMLImageElement | null) => {
    if (streamState.mjpegImage === image) return;
    streamState.releaseImage?.();
    streamState.releaseImage = null;
    streamState.mjpegImage = image;
    observeMjpegImage();
  };

  const fallBackToMjpeg = () => {
    if (streamState.stopped || streamState.mjpeg) return;
    streamState.mjpeg = true;
    streamState.controller?.abort();
    streamState.controller = null;
    closeDecoder();
    connecting();
    events.onMjpegFallback(mjpegUrl());
    if (!streamState.releaseImage) observeMjpegImage();
  };

  return { ...ctx, setMjpegImage, fallBackToMjpeg };
}

function createDecoder(ctx: ReturnType<typeof createMjpeg>) {
  const {
    resolve,
    platform,
    serveSimOnly,
    avcc,
    streamState,
    closeDecoder,
    fail,
    connecting,
    paint,
    fallBackToMjpeg,
  } = ctx;
  const requestKeyframe = () => {
    if (platform === "android" && streamState.socket?.readyState === WebSocket.OPEN) {
      streamState.socket.send(JSON.stringify({ type: "reset-video", ack: false }));
    }
  };

  const recoverDecoder = () => {
    if (serveSimOnly) {
      // A new AVCC request starts a fresh capture with a keyframe; there is no MJPEG.
      closeDecoder();
      streamState.controller?.abort();
    } else if (platform === "ios") fallBackToMjpeg();
    else {
      closeDecoder();
      connecting(resolve(msg("Video decoder restarted.")));
      requestKeyframe();
    }
  };

  const makeDecoder = () => {
    const feedGeneration = streamState.videoGeneration;
    const decoder = new VideoDecoder({
      output: (frame) => {
        try {
          if (
            streamState.videoDecoder === decoder &&
            (!avcc || feedGeneration === streamState.videoGeneration)
          ) {
            streamState.decodedVideoGeneration = feedGeneration;
            paint(frame, frame.displayWidth, frame.displayHeight);
          }
        } finally {
          frame.close();
        }
      },
      error: () => {
        if (
          streamState.stopped ||
          streamState.videoDecoder !== decoder ||
          (avcc && feedGeneration !== streamState.videoGeneration)
        )
          return;
        recoverDecoder();
      },
    });
    return decoder;
  };

  const configureDecoder = async (
    config: VideoDecoderConfig,
    isCurrent = () => !streamState.stopped,
  ): Promise<boolean> => {
    const epoch = streamState.decoderEpoch;
    const full: VideoDecoderConfig = { ...config, optimizeForLatency: true };
    const support = await VideoDecoder.isConfigSupported(full).catch(() => ({ supported: false }));
    if (!isCurrent() || epoch !== streamState.decoderEpoch) return false;
    if (!support.supported) {
      if (platform === "android")
        fail(resolve(msg("This browser cannot decode {codec}.", { codec: config.codec })));
      return false;
    }
    try {
      if (!streamState.videoDecoder || streamState.videoDecoder.state === "closed")
        streamState.videoDecoder = makeDecoder();
      streamState.videoDecoder.configure(full);
      return true;
    } catch (cause) {
      if (platform === "android")
        fail(resolve(msg("Video decoder: {message}", { message: (cause as Error).message })));
      return false;
    }
  };

  return { ...ctx, requestKeyframe, recoverDecoder, configureDecoder };
}

function createFrameReader(ctx: ReturnType<typeof createDecoder>) {
  const {
    target,
    resolve,
    serveSimOnly,
    avcc,
    streamState,
    setStatus,
    closeDecoder,
    paint,
    fallBackToMjpeg,
    recoverDecoder,
  } = ctx;
  const decode = (isKey: boolean, data: Uint8Array, pts?: number | null) => {
    if (!streamState.videoDecoder || streamState.videoDecoder.state !== "configured") return;
    if (streamState.awaitingKeyframe) {
      if (!isKey) return;
      streamState.awaitingKeyframe = false;
    }
    if (streamState.videoDecoder.decodeQueueSize > SOFT_DECODE_QUEUE) {
      if (!avcc) {
        recoverDecoder();
        return;
      }
      // Native IDRs are spaced by frame count, so an idle simulator may take
      // minutes to produce one. A new AVCC subscription forces a fresh IDR.
      streamState.controller?.abort();
      closeDecoder();
      return;
    }
    try {
      streamState.videoDecoder.decode(
        new EncodedVideoChunk({
          type: isKey ? "key" : "delta",
          timestamp: pts ?? streamState.timestamp,
          data,
        }),
      );
      streamState.timestamp += FRAME_DURATION_US;
    } catch {
      recoverDecoder();
    }
  };

  const presentSeed = (chunk: AvccChunk, isCurrent: () => boolean, feedGeneration: number) => {
    void createImageBitmap(new Blob([chunk.payload as BlobPart], { type: "image/jpeg" }))
      .then((bitmap) => {
        try {
          if (isCurrent() && streamState.decodedVideoGeneration !== feedGeneration)
            paint(bitmap, bitmap.width, bitmap.height);
        } finally {
          bitmap.close();
        }
      })
      .catch(() => {});
  };
  const unsupportedCodec = (chunk: AvccChunk) => {
    if (serveSimOnly)
      setStatus(
        "error",
        resolve(
          msg("This browser cannot decode this device's {codec} stream.", {
            codec: avcCodecString(chunk.payload),
          }),
        ),
      );
    else if (target.videoOnly)
      setStatus(
        "error",
        resolve(
          msg("This browser cannot decode the Duo panel's {codec} stream.", {
            codec: avcCodecString(chunk.payload),
          }),
        ),
      );
    else fallBackToMjpeg();
  };
  return { ...ctx, decode, presentSeed, unsupportedCodec };
}

function createAvccReader(ctx: ReturnType<typeof createFrameReader>) {
  const readIosVideo = async () => {
    const lifecycle = ctx.streamState.generation;
    const feedGeneration = ++ctx.streamState.videoGeneration;
    const demuxer = new AvccDemuxer();
    const videoController = new AbortController();
    ctx.streamState.controller = videoController;
    const isCurrent = () =>
      !ctx.streamState.stopped &&
      ctx.streamState.generation === lifecycle &&
      ctx.streamState.videoGeneration === feedGeneration &&
      ctx.streamState.controller === videoController;
    let retryDetail: string | undefined;
    let leaseEnd: string | undefined;
    try {
      const response = await fetch(ctx.httpUrl(ctx.videoPath), {
        signal: videoController.signal,
        credentials: ctx.access.credentials ? "include" : "same-origin",
      });
      if (!isCurrent()) {
        await response.body?.cancel();
        return;
      }
      if (response.status === 401 || response.status === 403) return ctx.handleUnauthorized();
      if (response.status === 409 && !ctx.target.panelId) {
        const locked = decodeTransportLocked(await response.json().catch(() => null));
        if (Option.isSome(locked)) {
          if (!isCurrent()) return;
          ctx.streamState.controller = null;
          void ctx.switchToWebRtc(
            ctx.resolve(msg("This browser cannot play this device's WebRTC stream.")),
            true,
          );
          return;
        }
      }
      if (ctx.target.panelId && [400, 404, 405, 410].includes(response.status)) {
        await response.body?.cancel();
        ctx.setStatus(
          "error",
          ctx.resolve(msg("This Device Hub does not provide fixed Duo display feeds.")),
        );
        return;
      }
      if (!response.ok || !response.body) throw new Error(`stream ${response.status}`);
      const reader = response.body.getReader();
      for (;;) {
        // An AVCC body can stay open after its helper stops producing frames.
        const timer = setTimeout(() => {
          if (!isCurrent()) return;
          retryDetail = ctx.resolve(msg("Device stream stopped receiving video. Reconnecting…"));
          videoController.abort();
        }, FIRST_FRAME_TIMEOUT_MS);
        ctx.streamState.videoReadTimer = timer;
        let result: ReadableStreamReadResult<Uint8Array>;
        try {
          result = await reader.read();
        } finally {
          clearTimeout(timer);
          if (ctx.streamState.videoReadTimer === timer) ctx.streamState.videoReadTimer = null;
        }
        const { done, value } = result;
        if (!isCurrent()) return;
        if (done) break;
        for (const chunk of demuxer.push(value)) {
          if (videoController.signal.aborted) break;
          switch (chunk.type) {
            case "seed":
              ctx.presentSeed(chunk, isCurrent, feedGeneration);
              break;
            case "description": {
              ctx.streamState.awaitingKeyframe = true;
              const configured = await ctx.configureDecoder(
                {
                  codec: avcCodecString(chunk.payload),
                  description: chunk.payload,
                },
                isCurrent,
              );
              if (!isCurrent()) return;
              if (!configured) {
                await reader.cancel().catch(() => {});
                if (!isCurrent()) return;
                ctx.unsupportedCodec(chunk);
                return;
              }
              break;
            }
            case "keyframe":
            case "delta":
              ctx.decode(chunk.type === "keyframe", chunk.payload);
              break;
            case "end": {
              const end = decodeLeaseEnd(decoder.decode(chunk.payload));
              leaseEnd = Option.isSome(end) ? end.value.reason : "ended";
              break;
            }
          }
        }
      }
    } catch (cause) {
      if (!isCurrent()) return;
      retryDetail ??= videoController.signal.aborted
        ? ctx.resolve(msg("Video decoder fell behind. Reconnecting…"))
        : (cause as Error).message;
    }
    if (isCurrent()) {
      if (leaseEnd !== undefined) return ctx.fail(leaseEnded(leaseEnd, ctx.resolve));
      ctx.streamState.controller = null;
      videoController.abort();
      ctx.closeDecoder();
      ctx.connecting(retryDetail);
      ctx.scheduleRetry("video", () => void readIosVideo());
    }
  };

  return { ...ctx, readIosVideo };
}

export const createVideoTransport = flow(
  createPeer,
  createPeerMonitor,
  createWebRtc,
  createMjpeg,
  createDecoder,
  createFrameReader,
  createAvccReader,
);
