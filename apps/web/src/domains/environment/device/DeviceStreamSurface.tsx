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
import { Button } from "~/ui/primitives/button";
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
  readonly session: DeviceSession;
  readonly access: DeviceHubAccess;
  readonly serveSimOnly: boolean;
  readonly canOperate: boolean;
  readonly onHumanIntent?: () => void;
}

function useDeviceScreen({
  session,
  access,
  serveSimOnly,
  canOperate,
  onHumanIntent,
}: DeviceScreenProps) {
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
  const reportHumanIntent = useEffectEvent(() => {
    onHumanIntent?.();
  });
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
      () => reportHumanIntent(),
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
  return (
    <div className="space-y-2">
      <div className="grid h-[min(55dvh,34rem)] place-items-center overflow-hidden bg-muted [container-type:size]">
        <div
          ref={frameRef}
          role="group"
          aria-label={gt("Live device screen")}
          tabIndex={canOperate && input.connected ? 0 : -1}
          className="relative touch-none select-none"
          style={{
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
      {stream.status !== "streaming" ? (
        <p role={stream.status === "error" ? "alert" : "status"}>
          {stream.detail ?? <T>Connecting to the device screen…</T>}
        </p>
      ) : !input.connected && canOperate ? (
        <p role="status">{input.detail || <T>Device input is unavailable.</T>}</p>
      ) : null}
      {canOperate && input.connected && stream.status === "streaming" && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => controlsRef.current?.pressButton("home")}
          >
            <T>Home</T>
          </Button>
          {platform === "android" && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => controlsRef.current?.pressButton("back")}
            >
              <T>Back</T>
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => controlsRef.current?.pressButton("appSwitcher")}
          >
            <T>Recent apps</T>
          </Button>
        </div>
      )}
    </div>
  );
}

export function DeviceStreamSurface({
  environmentId,
  hubBasePath,
  session,
  canOperate,
  serveSimOnly,
  onHumanIntent,
}: {
  readonly environmentId: EnvironmentId;
  readonly hubBasePath: string;
  readonly session: DeviceSession;
  readonly canOperate: boolean;
  readonly serveSimOnly: boolean;
  readonly onHumanIntent?: () => void;
}) {
  const messages = useMessages();
  const query = useEnvironmentQuery(deviceStreamAccess(environmentId)(hubBasePath), messages);
  const [attempt, setAttempt] = useState(0);
  return (
    <div className="space-y-2">
      {query.isSuccess && !query.isPending && query.data ? (
        <DeviceScreen
          key={attempt}
          session={session}
          access={query.data}
          canOperate={canOperate}
          serveSimOnly={serveSimOnly}
          {...(onHumanIntent ? { onHumanIntent } : {})}
        />
      ) : query.error ? (
        <p role="alert">{query.error}</p>
      ) : (
        <p role="status">
          <T>Authorizing the device stream…</T>
        </p>
      )}
      <Button
        size="sm"
        variant="secondary"
        disabled={query.isPending}
        onClick={() => {
          setAttempt(attempt + 1);
          query.refresh();
        }}
      >
        <T>Reconnect screen</T>
      </Button>
    </div>
  );
}
