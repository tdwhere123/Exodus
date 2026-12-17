import { PreviewPicker, type PreviewPick } from "./PreviewPicker";
import type { PreviewStreamElement } from "@exodus/client-runtime/workspace";
import {
  createPreviewFramePainter,
  createPreviewStreamClient,
  type PreviewStreamClient,
  type PreviewStreamControl,
  type PreviewStreamFileChooser,
  previewStreamHostSetupMessage,
  type PreviewStreamInput,
  previewStreamModifiers,
  type PreviewStreamMouseButton,
  type PreviewStreamViewport,
  uploadPreviewStreamFiles,
} from "@exodus/client-runtime/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { PreviewStreamHostSetup } from "@exodus/contracts/workspace";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { observeResize } from "~/ui/dom/observeResize";
import {
  refreshPreviewStreamAccess,
  usePreviewStreamAccess,
} from "~/environments/workspace/previewStream";
import { ArrowClockwise, WarningCircle } from "~/ui/icons";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/ui/layout/empty";
import { Spinner } from "~/ui/layout/spinner";
import { AiOperationTakeoverBar } from "~/domains/files/writer-status/FileWriterBanner";
import { Button } from "~/ui/primitives/button";
import { previewStreamPhase } from "./previewTakeover";

export interface PreviewStreamCommandHandle {
  readonly send: (input: PreviewStreamInput) => boolean;
}

export interface PreviewStreamSurfaceProps {
  readonly pick?: PreviewPick | null;
  readonly onPickReady?: (ready: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly tabId: string;
  readonly visible: boolean;
  readonly reloadSignal: number;
  readonly onCommandHandle?: (handle: PreviewStreamCommandHandle | null) => void;
  readonly onConnectedChange?: (connected: boolean) => void;
  readonly onGone?: () => void;
  readonly onHostSetup?: (message: string) => void;
}

function canInspect(control: PreviewStreamControl | null) {
  return control?.canOperate === true && control.controller === "you" && !control.dialog;
}

function mouseButtonFromEvent(button: number): PreviewStreamMouseButton {
  if (button === 0) return "left";
  if (button === 1) return "middle";
  if (button === 2) return "right";
  return "none";
}

function streamPoint(
  canvas: HTMLCanvasElement,
  viewport: PreviewStreamViewport | null,
  clientX: number,
  clientY: number,
): { readonly x: number; readonly y: number } {
  const rect = canvas.getBoundingClientRect();
  const width = viewport?.width ?? rect.width;
  const height = viewport?.height ?? rect.height;
  const rx = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
  const ry = rect.height > 0 ? Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)) : 0;
  return {
    x: Math.round(rx * width),
    y: Math.round(ry * height),
  };
}

/**
 * Clean server browser stream surface built on `@exodus/client-runtime/workspace` without
 * legacy container coupling.
 */
export function PreviewStreamSurface(props: PreviewStreamSurfaceProps) {
  const gt = useGT();
  const messages = useMessages();
  const access = usePreviewStreamAccess(props.environmentId, { retry: props.visible });

  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const requestId = useRef(0);
  const response = useRef<((id: number, element: PreviewStreamElement | null) => void) | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const clientRef = useRef<PreviewStreamClient | null>(null);
  const controlRef = useRef<PreviewStreamControl | null>(null);
  const pendingCommandRef = useRef<PreviewStreamInput | null>(null);
  const lastReloadRef = useRef(props.reloadSignal);

  const [connected, setConnected] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [viewport, setViewport] = useState<PreviewStreamViewport | null>(null);
  const [control, setControl] = useState<PreviewStreamControl | null>(null);
  const [chooser, setChooser] = useState<PreviewStreamFileChooser | null>(null);
  const [hostSetup, setHostSetup] = useState<PreviewStreamHostSetup | null>(null);

  const ready = connected && hasFrame && canInspect(control) && !hostSetup;
  const notifyReady = useEffectEvent((value: boolean) => props.onPickReady?.(value));

  const notifyCommandHandle = useEffectEvent((handle: PreviewStreamCommandHandle | null) =>
    props.onCommandHandle?.(handle),
  );
  const notifyConnected = useEffectEvent((next: boolean) => props.onConnectedChange?.(next));
  const notifyGone = useEffectEvent(() => props.onGone?.());
  const notifyHostSetup = useEffectEvent((setup: PreviewStreamHostSetup) => {
    props.onHostSetup?.(previewStreamHostSetupMessage(setup, messages));
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- maintain websocket preview frame client and resize forwarding
  useEffect(() => {
    const canvas = canvasRef.current;
    const viewportEl = viewportRef.current;
    if (!access || !canvas || !viewportEl) return;

    const dpr = typeof window !== "undefined" ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const rect = viewportEl.getBoundingClientRect();
    let painted = false;
    const painter = createPreviewFramePainter(canvas, () => {
      if (!painted) {
        painted = true;
        notifyReady(canInspect(controlRef.current));
      }
      setHasFrame(true);
    });

    const client = createPreviewStreamClient(
      {
        access,
        threadId: props.threadId,
        tabId: props.tabId,
        maxWidth: Math.max(320, Math.round(rect.width * dpr)),
        maxHeight: Math.max(240, Math.round(rect.height * dpr)),
        interactive: true,
      },
      {
        onInspect: (id, element) => response.current?.(id, element),
        onFrame: (jpeg) => {
          painter.paint(jpeg);
        },
        onViewport: (nextViewport) => {
          setViewport(nextViewport);
        },
        onControl: (nextControl) => {
          controlRef.current = nextControl;
          setControl(nextControl);
          notifyReady(painted && canInspect(nextControl));
          if (nextControl.controller === "you" && pendingCommandRef.current !== null) {
            const pending = pendingCommandRef.current;
            pendingCommandRef.current = null;
            client.send(pending);
          }
        },
        onFileChooser: (nextChooser) => {
          setChooser(nextChooser);
          if (nextChooser && fileInputRef.current) {
            fileInputRef.current.click();
          }
        },
        onConnectedChange: (next) => {
          setConnected(next);
          if (!next) {
            painted = false;
            controlRef.current = null;
            notifyReady(false);
            setHasFrame(false);
            setControl(null);
          }
          notifyConnected(next);
          if (next) {
            const currentRect = viewportEl.getBoundingClientRect();
            if (currentRect.width > 0 && currentRect.height > 0) {
              client.send({
                type: "resize",
                width: Math.round(currentRect.width),
                height: Math.round(currentRect.height),
              });
            }
          }
        },
        onUnauthorized: () => {
          refreshPreviewStreamAccess(props.environmentId);
        },
        onGone: () => {
          notifyGone();
        },
        onHostSetup: (setup) => {
          setHostSetup(setup);
          notifyHostSetup(setup);
        },
      },
    );

    clientRef.current = client;
    notifyCommandHandle({
      send: (input) => {
        if (
          input.type !== "takeControl" &&
          input.type !== "releaseControl" &&
          controlRef.current?.canOperate &&
          controlRef.current.controller !== "you"
        ) {
          pendingCommandRef.current = input;
          return client.send({ type: "takeControl" });
        }
        return client.send(input);
      },
    });
    const stopResize = observeResize(viewportEl, () => {
      const nextRect = viewportEl.getBoundingClientRect();
      if (nextRect.width > 0 && nextRect.height > 0) {
        client.send({
          type: "resize",
          width: Math.round(nextRect.width),
          height: Math.round(nextRect.height),
        });
      }
    });

    return () => {
      stopResize();
      painter.stop();
      client.stop();
      clientRef.current = null;
      controlRef.current = null;
      pendingCommandRef.current = null;
      notifyCommandHandle(null);
      notifyReady(false);
    };
  }, [access, props.environmentId, props.threadId, props.tabId]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- forward explicit reload triggers from toolbar to active stream client
  useEffect(() => {
    if (props.reloadSignal === lastReloadRef.current) return;
    lastReloadRef.current = props.reloadSignal;
    clientRef.current?.send({ type: "reload" });
  }, [props.reloadSignal]);

  if (hostSetup) {
    return (
      <div data-slot="preview-centered-state">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <WarningCircle />
            </EmptyMedia>
            <EmptyTitle>
              <T>Browser runtime setup required</T>
            </EmptyTitle>
            <EmptyDescription>
              {previewStreamHostSetupMessage(hostSetup, messages)}
            </EmptyDescription>
          </EmptyHeader>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setHostSetup(null);
              refreshPreviewStreamAccess(props.environmentId);
            }}
          >
            <ArrowClockwise />
            <T>Retry</T>
          </Button>
        </Empty>
      </div>
    );
  }

  const canTakeControl = Boolean(control?.canOperate && control.controller !== "you");

  const sendMouse = (
    action: "move" | "down" | "up",
    event: React.MouseEvent<HTMLCanvasElement>,
  ) => {
    const client = clientRef.current;
    const canvas = canvasRef.current;
    if (!client || !canvas || !connected) return;
    const point = streamPoint(canvas, viewport, event.clientX, event.clientY);
    client.send({
      type: "mouse",
      action,
      x: point.x,
      y: point.y,
      button: mouseButtonFromEvent(event.button),
      buttons: event.buttons,
      clickCount: event.detail || 1,
      modifiers: previewStreamModifiers(event),
    });
  };

  return (
    <div data-slot="preview-stream-surface" data-connected={connected ? "true" : "false"}>
      {control ? (
        <AiOperationTakeoverBar
          surface="preview"
          phase={previewStreamPhase(control)}
          step={control.dialog?.message ?? null}
          {...(canTakeControl
            ? { onTake: () => clientRef.current?.send({ type: "takeControl" }) }
            : {})}
          {...(control.controller === "you"
            ? { onRelease: () => clientRef.current?.send({ type: "releaseControl" }) }
            : {})}
        />
      ) : null}

      <div
        ref={viewportRef}
        data-slot="preview-stream-viewport"
        tabIndex={0}
        aria-label={gt("Interactive browser preview")}
        onKeyDown={(event) => {
          if (props.pick) return;
          const client = clientRef.current;
          if (!client || !connected) return;
          const printable =
            event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
          client.send({
            type: "key",
            action: "down",
            key: event.key,
            code: event.code,
            ...(printable ? { text: event.key } : {}),
            modifiers: previewStreamModifiers(event),
          });
        }}
        onKeyUp={(event) => {
          if (props.pick) return;
          const client = clientRef.current;
          if (!client || !connected) return;
          client.send({
            type: "key",
            action: "up",
            key: event.key,
            code: event.code,
            modifiers: previewStreamModifiers(event),
          });
        }}
      >
        <canvas
          ref={canvasRef}
          data-slot="preview-stream-canvas"
          onMouseMove={(event) => sendMouse("move", event)}
          onMouseDown={(event) => {
            viewportRef.current?.focus({ preventScroll: true });
            sendMouse("down", event);
          }}
          onMouseUp={(event) => sendMouse("up", event)}
          onWheel={(event) => {
            const client = clientRef.current;
            const canvas = canvasRef.current;
            if (!client || !canvas || !connected) return;
            const point = streamPoint(canvas, viewport, event.clientX, event.clientY);
            client.send({
              type: "wheel",
              x: point.x,
              y: point.y,
              deltaX: Math.round(event.deltaX),
              deltaY: Math.round(event.deltaY),
              modifiers: previewStreamModifiers(event),
            });
          }}
        />

        {props.pick && ready && (
          <PreviewPicker
            pick={props.pick}
            canvasRef={canvasRef}
            response={response}
            inspect={(point, details) => {
              const id = ++requestId.current;
              return clientRef.current?.send({ type: "inspect", id, ...point, details })
                ? id
                : null;
            }}
          />
        )}
        {(!connected || !hasFrame) && (
          <div data-slot="preview-centered-state">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Spinner size="md" />
                </EmptyMedia>
                <EmptyTitle>
                  <T>Connecting browser stream</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>Waiting for the page to render…</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        hidden
        multiple={chooser?.multiple ?? false}
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          if (chooser && files.length > 0) {
            void uploadPreviewStreamFiles(chooser, files);
          }
          event.target.value = "";
        }}
      />
    </div>
  );
}
