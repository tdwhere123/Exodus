import {
  createDeviceStreamClient,
  type DeviceHubAccess,
  type DeviceScreenSize,
  type DeviceStreamStatus,
  type DeviceStreamTarget,
} from "@exodus/client-runtime/workspace/device";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { DeviceSession } from "@exodus/contracts/workspace";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  CaretLeft,
  DownloadSimple,
  House,
  Stack,
} from "~/ui/icons";
import { DeviceButton } from "./DeviceContainerView";
import { bindDeviceScreenInput } from "./deviceScreenInput";
import { deviceStreamAccess } from "./deviceRuntime";

function frameGeometry(screen: DeviceScreenSize | null, platform: DeviceStreamTarget["platform"]) {
  if (!screen) return { aspect: 9 / 19.5, rotation: 0 };
  const landscape =
    screen.orientation === "landscape_left" || screen.orientation === "landscape_right";
  const nativeAspect = screen.width / screen.height;
  const aspect = landscape
    ? Math.max(nativeAspect, 1 / nativeAspect)
    : Math.min(nativeAspect, 1 / nativeAspect);
  const rotations = {
    portrait: 0,
    portrait_upside_down: 180,
    landscape_left: 90,
    landscape_right: -90,
  };
  const rotation = platform === "ios" && nativeAspect <= 1 ? rotations[screen.orientation] : 0;
  return { aspect, rotation };
}

interface DeviceScreenProps {
  readonly reconnect: () => void;
  readonly session: DeviceSession;
  readonly access: DeviceHubAccess;
  readonly serveSimOnly: boolean;
  readonly canOperate: boolean;
  readonly rotateAndroid?: ((landscape: boolean) => void) | undefined;
}

function useDeviceScreen({ session, access, serveSimOnly, canOperate }: DeviceScreenProps) {
  const gt = useGT();
  const messages = useMessages();
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const controlsRef = useRef<ReturnType<typeof createDeviceStreamClient> | null>(null);
  const [stream, setStream] = useState<{ status: DeviceStreamStatus; detail?: string | undefined }>(
    {
      status: "connecting",
    },
  );
  const [input, setInput] = useState({ connected: false, detail: "" });
  const [screen, setScreen] = useState<DeviceScreenSize | null>(null);
  const [mjpeg, setMjpeg] = useState(false);
  const translate = useEffectEvent(messages);

  const unauthorized = useEffectEvent(() => {
    setStream({
      status: "error",
      detail: gt("Device stream access expired or was denied. Reconnect to check access."),
    });
  });
  const { deviceId, hostId, platform } = session;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to the mounted media transport and binds its DOM input surface
  useEffect(() => {
    const frame = frameRef.current;
    const canvas = canvasRef.current;
    if (!frame || !canvas) return;

    let streaming = false;
    let inputConnected = false;
    const client = createDeviceStreamClient(
      {
        platform,
        deviceId,
        access: { ...access, query: { ...access.query, hostId } },
        serveSimOnly,
        videoOnly: !canOperate,
      },
      canvas,
      {
        onStatus: (status, detail) => {
          streaming = status === "streaming";
          setStream({ status, detail });
          if (!streaming) binding.cancel();
        },
        onScreen: (next) => {
          binding.cancel();
          setScreen(next);
        },
        onMjpegFallback: () => setMjpeg(true),
        onCanvasVideo: () => setMjpeg(false),
        onUnauthorized: unauthorized,
        onInputConnected: (connected, detail) => {
          if (!connected) binding.cancel();
          inputConnected = connected;
          setInput({ connected, detail: detail ?? "" });
        },
      },
      translate,
    );
    controlsRef.current = client;
    const binding = bindDeviceScreenInput(
      frame,
      client,
      () => canOperate && streaming && inputConnected,
    );
    client.setMjpegImage(imageRef.current);
    client.start();
    return () => {
      binding.dispose();
      client.stop();
      controlsRef.current = null;
    };
  }, [access, canOperate, deviceId, hostId, platform, serveSimOnly]);

  return { frameRef, canvasRef, imageRef, controlsRef, stream, input, screen, mjpeg };
}

function DeviceScreen(props: DeviceScreenProps) {
  const gt = useGT();
  const {
    session: { platform },
    canOperate,
  } = props;
  const { frameRef, canvasRef, imageRef, controlsRef, stream, input, screen, mjpeg } =
    useDeviceScreen(props);
  const { aspect, rotation } = frameGeometry(screen, platform);
  const sideways = Math.abs(rotation) === 90;
  const mediaStyle = {
    width: sideways ? `${100 / aspect}%` : "100%",
    height: sideways ? `${100 * aspect}%` : "100%",
    transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
  };
  const [captureError, setCaptureError] = useState(false);
  const capture = () => {
    const media = mjpeg ? imageRef.current : canvasRef.current;
    if (!media) return;
    try {
      const width = media instanceof HTMLImageElement ? media.naturalWidth : media.width;
      const height = media instanceof HTMLImageElement ? media.naturalHeight : media.height;
      const copy = document.createElement("canvas");
      copy.width = sideways ? height : width;
      copy.height = sideways ? width : height;
      const ctx = copy.getContext("2d");
      if (!ctx || !width || !height) {
        setCaptureError(true);
        return;
      }
      ctx.translate(copy.width / 2, copy.height / 2);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.drawImage(media, -width / 2, -height / 2);
      const link = document.createElement("a");
      link.href = copy.toDataURL("image/png");
      link.download = "device.png";
      link.click();
      setCaptureError(false);
    } catch {
      setCaptureError(true);
    }
  };
  return (
    <>
      <div className="flex min-h-40 flex-1 flex-col items-stretch gap-1 rounded-xl bg-(--ex-surface-subtle) p-1 @md:flex-row">
        <div className="grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden [container-type:size]">
          <div
            ref={frameRef}
            role="group"
            aria-label={gt("Live device screen")}
            tabIndex={canOperate && input.connected ? 0 : -1}
            className="relative overflow-hidden rounded-lg shadow-sm select-none"
            style={{
              touchAction: canOperate && input.connected ? "none" : "auto",
              width: `min(100cqw, ${100 * aspect}cqh)`,
              height: `min(100cqh, ${100 / aspect}cqw)`,
            }}
          >
            <canvas
              ref={canvasRef}
              hidden={mjpeg}
              className="pointer-events-none absolute top-1/2 left-1/2"
              style={mediaStyle}
            />
            <img
              ref={imageRef}
              hidden={!mjpeg}
              alt=""
              draggable={false}
              className="pointer-events-none absolute top-1/2 left-1/2"
              style={mediaStyle}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-1 @md:flex-col">
          {canOperate && input.connected && stream.status === "streaming" && (
            <>
              {platform === "android" && (
                <DeviceButton
                  label={gt("Back")}
                  icon={CaretLeft}
                  onClick={() => controlsRef.current?.pressButton("back")}
                />
              )}
              <DeviceButton
                label={gt("Home")}
                icon={House}
                onClick={() => controlsRef.current?.pressButton("home")}
              />
              <DeviceButton
                label={gt("Recent apps")}
                icon={Stack}
                onClick={() => controlsRef.current?.pressButton("appSwitcher")}
              />
              {platform === "ios" && (
                <DeviceButton
                  label={gt("Rotate")}
                  icon={ArrowCounterClockwise}
                  onClick={() => controlsRef.current?.rotate()}
                />
              )}
            </>
          )}
          {props.rotateAndroid && screen && stream.status === "streaming" && (
            <DeviceButton
              label={gt("Rotate")}
              icon={ArrowCounterClockwise}
              onClick={() => props.rotateAndroid?.(aspect > 1)}
            />
          )}
          {stream.status === "streaming" && (
            <DeviceButton label={gt("Save screenshot")} icon={DownloadSimple} onClick={capture} />
          )}
          <DeviceButton
            label={gt("Reconnect screen")}
            icon={ArrowClockwise}
            onClick={props.reconnect}
          />
        </div>
      </div>
      {captureError && (
        <p role="alert">
          <T>Screenshot unavailable</T>
        </p>
      )}
      {stream.status !== "streaming" ? (
        <p role={stream.status === "error" ? "alert" : "status"}>
          {stream.detail ?? <T>Connecting to the device screen…</T>}
        </p>
      ) : !input.connected && canOperate ? (
        <p role="status">{input.detail || <T>Device input is unavailable.</T>}</p>
      ) : null}
    </>
  );
}

export function DeviceStreamSurface({
  environmentId,
  hubBasePath,
  session,
  canOperate,
  rotateAndroid,
  serveSimOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly hubBasePath: string;
  readonly session: DeviceSession;
  readonly canOperate: boolean;
  readonly rotateAndroid?: ((landscape: boolean) => void) | undefined;
  readonly serveSimOnly: boolean;
}) {
  const messages = useMessages();
  const query = useEnvironmentQuery(deviceStreamAccess(environmentId)(hubBasePath), messages);
  const [attempt, setAttempt] = useState(0);
  const gt = useGT();
  const reconnect = () => {
    setAttempt(attempt + 1);
    query.refresh();
  };
  return (
    <>
      {query.isSuccess && !query.isPending && query.data ? (
        <DeviceScreen
          key={attempt}
          session={session}
          access={query.data}
          canOperate={canOperate}
          serveSimOnly={serveSimOnly}
          reconnect={reconnect}
          rotateAndroid={rotateAndroid}
        />
      ) : query.error ? (
        <p role="alert">{query.error}</p>
      ) : (
        <p role="status">
          <T>Authorizing the device stream…</T>
        </p>
      )}
      {!query.isSuccess && (
        <DeviceButton
          label={gt("Reconnect screen")}
          icon={ArrowClockwise}
          disabled={query.isPending}
          onClick={reconnect}
        />
      )}
    </>
  );
}
