import type { TerminalResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  TerminalSurface,
  type TerminalFontOptions,
  type TerminalSurfaceOptions,
  type TerminalTheme,
} from "./terminalSurface";

export interface TerminalSurfaceConnection {
  readonly options: Omit<TerminalSurfaceOptions, "theme" | "font" | "visible">;
  readonly attach: (surface: TerminalSurface, onDispose: (dispose: () => void) => void) => void;
}

interface TerminalSurfaceProps {
  readonly resource: TerminalResourceRef;
  readonly visible: boolean;
  readonly readOnly: boolean;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly getTheme: (element: HTMLElement) => TerminalTheme;
  readonly connect:
    | ((
        mount: HTMLDivElement,
        signal: AbortSignal,
      ) => TerminalSurfaceConnection | Promise<TerminalSurfaceConnection>)
    | null;
  readonly onMount?: (mount: HTMLDivElement) => void | (() => void);
}

function terminalFontOptions(family: string, size: number): TerminalFontOptions {
  const trimmed = family.trim();
  return trimmed.length > 0 ? { family: trimmed, size } : { size };
}

function createTerminalSurface(
  mount: HTMLDivElement,
  options: Omit<TerminalSurfaceOptions, "visible">,
  readVisible: () => boolean,
) {
  return TerminalSurface.create(mount, {
    ...options,
    // The renderer reads visibility after its asynchronous initialization.
    get visible() {
      return readVisible();
    },
  });
}

export function KeepAliveTerminalSurface({
  resource,
  visible,
  readOnly,
  fontFamily,
  fontSize,
  getTheme,
  connect,
  onMount,
}: TerminalSurfaceProps) {
  const gt = useGT();
  const messages = useMessages();
  const [connection, setConnection] = useState<{ terminalId: string; error: string | null }>();
  const mountRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<TerminalSurface | null>(null);
  const activateMount = useEffectEvent((mount: HTMLDivElement) => onMount?.(mount));
  const openConnection = useEffectEvent((mount: HTMLDivElement, signal: AbortSignal) =>
    connect?.(mount, signal),
  );
  const readTheme = useEffectEvent((mount: HTMLElement) => getTheme(mount));
  const readVisible = useEffectEvent(() => visible);
  const readOnlyNow = useEffectEvent(() => readOnly);
  const readFont = useEffectEvent(() => terminalFontOptions(fontFamily, fontSize));
  const describeFailure = useEffectEvent((error: unknown) =>
    gt("{message}. Close and reopen the terminal to retry.", {
      message: thrownErrorMessage(error, messages) ?? gt("Unable to initialize terminal"),
    }),
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- applies visibility and input permission to the attached renderer
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    surface.setVisible(visible);
    surface.setReadOnly(readOnly);
  }, [visible, readOnly]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- font changes update the live renderer without replacing it
  useEffect(() => {
    void surfaceRef.current?.setFont(terminalFontOptions(fontFamily, fontSize));
  }, [fontFamily, fontSize]);

  const terminalId = resource.terminalId;
  const hasConnector = connect !== null;
  const current = hasConnector && connection?.terminalId === terminalId ? connection : undefined;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- attaches the terminal surface to the stable host and releases it when the resource is retired
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !hasConnector) return;
    const controller = new AbortController();
    const cleanups: Array<() => void> = [];
    let disposed = false;
    const releaseMount = activateMount(mount);
    if (releaseMount) cleanups.push(releaseMount);
    const release = () => {
      disposed = true;
      controller.abort();
      const surface = surfaceRef.current;
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
      surfaceRef.current = null;
      surface?.dispose();
    };
    const setup = async () => {
      const connection = await openConnection(mount, controller.signal);
      if (!connection || disposed) return;
      const initialFont = readFont();
      const surface = await createTerminalSurface(
        mount,
        {
          ...connection.options,
          theme: readTheme(mount),
          font: initialFont,
        },
        () => readVisible(),
      );
      if (disposed) {
        surface.dispose();
        return;
      }
      surfaceRef.current = surface;
      surface.setVisible(readVisible());
      surface.setTheme(readTheme(mount));
      surface.setReadOnly(readOnlyNow());
      surface.input.setAttribute("data-workspace-focus-default", "");
      const font = readFont();
      if (font.family !== initialFont.family || font.size !== initialFont.size) {
        void surface.setFont(font);
      }
      connection.attach(surface, (dispose) => cleanups.push(dispose));
      setConnection({ terminalId, error: null });

      const themeObserver = new MutationObserver(() => surface.setTheme(readTheme(mount)));
      const themeAttributes = {
        attributes: true,
        attributeFilter: ["class", "style", "data-exodus-theme"],
      };
      themeObserver.observe(document.documentElement, themeAttributes);
      const shell = mount.closest("[data-exodus-shell]");
      if (shell) themeObserver.observe(shell, themeAttributes);
      // A new split may initialize in parking, before it inherits the pane's palette.
      const portal = mount.closest("[data-ex-keepalive-portal]");
      if (portal) themeObserver.observe(portal, { attributeFilter: ["data-ex-view-lifecycle"] });
      cleanups.push(() => themeObserver.disconnect());
      const fitTimer = window.setTimeout(() => {
        const wasAtBottom = surface.isAtBottom();
        surface.fit();
        if (wasAtBottom) surface.scrollToBottom();
      }, 30);
      cleanups.push(() => window.clearTimeout(fitTimer));
    };
    void setup().catch((error: unknown) => {
      if (disposed) return;
      release();
      setConnection({ terminalId, error: describeFailure(error) });
    });

    return () => {
      const hadFocus = mount.contains(document.activeElement);
      release();
      if (!readOnlyNow() && hadFocus && mount.isConnected) mount.focus({ preventScroll: true });
    };
  }, [terminalId, hasConnector]);

  return (
    <div
      data-terminal-surface={terminalId}
      className="relative h-full w-full overflow-hidden bg-(--terminal-background)"
    >
      <div ref={mountRef} tabIndex={-1} className="absolute inset-0" />
      {!hasConnector ? (
        <p className="relative p-3 text-xs text-(color:--ex-text-muted)">
          <T>No terminal session.</T>
        </p>
      ) : current === undefined ? (
        <p role="status" className="relative p-3 text-xs text-(color:--ex-text-muted)">
          <T>Connecting terminal…</T>
        </p>
      ) : current.error !== null ? (
        <p role="alert" className="relative p-3 text-xs text-(--ex-error)">
          {current.error}
        </p>
      ) : null}
    </div>
  );
}
