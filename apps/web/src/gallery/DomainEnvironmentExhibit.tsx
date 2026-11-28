import { DeviceHostId, DeviceId } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { DeviceContainerView } from "~/domains/environment/device/DeviceContainerView";
import { PreviewContainerView } from "~/domains/environment/preview/PreviewContainerView";
import {
  KeepAliveTerminalSurface,
  type TerminalSurfaceConnection,
} from "~/domains/environment/terminal/KeepAliveTerminalSurface";
import { Button } from "~/ui/primitives/button";

import type { ExhibitState } from "./galleryRegistry";

const DEVICE_RESOURCE = {
  kind: "device",
  hostId: DeviceHostId.make("gallery-host"),
  deviceId: DeviceId.make("gallery-device"),
} as const;
const PREVIEW_RESOURCE = { kind: "preview", sessionId: "gallery-preview" } as const;
function terminalColor(token: string) {
  const hex = token.trim().slice(1);
  const digits = hex.length === 3 ? [...hex].map((digit) => digit.repeat(2)).join("") : hex;
  const color = Number.parseInt(digits, 16);
  return { r: (color >> 16) & 255, g: (color >> 8) & 255, b: color & 255 };
}

export function DomainEnvironmentExhibit({ state }: { readonly state: ExhibitState }) {
  const gt = useGT();
  const connect = (
    _mount: HTMLDivElement,
    signal: AbortSignal,
  ): TerminalSurfaceConnection | Promise<TerminalSurfaceConnection> => {
    if (state === "loading") {
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    if (state === "error") throw new Error(gt("Sample terminal connection failed"));
    let write: ((data: string) => void) | undefined;
    return {
      options: {
        onData: (data) => write?.(data),
        onBinary: () => {},
        onReply: () => {},
        onResize: () => {},
        onSelectionChange: () => {},
        beforeKey: () => true,
        onLinkActivate: () => {},
      },
      attach(surface, onDispose) {
        surface.write("$ git status --short\r\n M src/preview.ts\r\n$ ");
        write = (data) => surface.write(data);
        onDispose(() => {
          write = undefined;
        });
      },
    };
  };
  const ready = state === "normal" || state === "interactive";
  const [previewVisible, setPreviewVisible] = useState(true);
  const [deviceState, setDeviceState] = useState<"docked" | "floating" | "off">("docked");
  return (
    <>
      <div data-ex-domain-terminal="">
        <KeepAliveTerminalSurface
          resource={{ kind: "terminal", terminalId: "gallery-terminal" }}
          visible
          readOnly={state !== "interactive"}
          fontFamily="JetBrains Mono Variable"
          fontSize={13}
          getTheme={(element) => {
            const style = getComputedStyle(element);
            return {
              foreground: terminalColor(style.getPropertyValue("--ex-text")),
              background: terminalColor(style.getPropertyValue("--ex-canvas")),
              cursor: terminalColor(style.getPropertyValue("--ex-text")),
            };
          }}
          connect={state === "empty" ? null : connect}
        />
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={!ready}
        aria-pressed={previewVisible}
        onClick={() => setPreviewVisible(!previewVisible)}
      >
        <T>Toggle browser preview</T>
      </Button>
      <PreviewContainerView
        resource={PREVIEW_RESOURCE}
        visible={previewVisible}
        adapter={{
          kind: "stream",
          renderStream: (_resource, visible) => (
            <div role={state === "error" ? "alert" : "status"}>
              {state === "loading" ? (
                <T>Connecting browser preview…</T>
              ) : state === "empty" ? (
                <T>No browser preview.</T>
              ) : state === "error" ? (
                <T>Browser preview unavailable.</T>
              ) : visible ? (
                <T>Browser preview connected</T>
              ) : (
                <T>Browser preview hidden</T>
              )}
            </div>
          ),
        }}
      />
      {deviceState === "off" ? (
        <Button size="sm" variant="outline" onClick={() => setDeviceState("docked")}>
          <T>Restart sample device</T>
        </Button>
      ) : (
        <DeviceContainerView
          resource={DEVICE_RESOURCE}
          visible
          onClose={() => setDeviceState("off")}
          onPowerOff={() => setDeviceState("off")}
          onFloat={() => setDeviceState(deviceState === "floating" ? "docked" : "floating")}
          adapter={{
            renderWorkspace: ({ onFloat, onPowerOff }) =>
              !ready ? (
                <div role={state === "error" ? "alert" : "status"}>
                  {state === "loading" ? (
                    <T>Pairing device…</T>
                  ) : state === "empty" ? (
                    <T>No device selected.</T>
                  ) : (
                    <T>Device unavailable.</T>
                  )}
                </div>
              ) : (
                <div data-ex-gallery-action-row="">
                  <Button size="sm" variant="outline" onClick={onFloat}>
                    {deviceState === "floating" ? (
                      <T>Dock sample device</T>
                    ) : (
                      <T>Float sample device</T>
                    )}
                  </Button>
                  <Button size="sm" variant="outline" onClick={onPowerOff}>
                    <T>Power off sample device</T>
                  </Button>
                </div>
              ),
          }}
        />
      )}
    </>
  );
}
