function isWindowsPlatform(platform: string): boolean {
  return /^win(dows)?/i.test(platform);
}

const WCO_CLASS_NAME = "wco";
const ELECTRON_CLASS_NAME = "electron";
const ELECTRON_WINDOWS_CLASS_NAME = "electron-windows";
const LEFT_INSET = "--desktop-window-controls-inset";
const RIGHT_INSET = "--desktop-window-controls-trailing-inset";
const TITLEBAR_HEIGHT = "--native-titlebar-height";

interface WindowControlsOverlayLike {
  readonly visible: boolean;
  getTitlebarAreaRect(): DOMRect;
  addEventListener(type: "geometrychange", listener: EventListener): void;
  removeEventListener(type: "geometrychange", listener: EventListener): void;
}

interface NavigatorWithWindowControlsOverlay extends Navigator {
  readonly windowControlsOverlay?: WindowControlsOverlayLike;
}

export function syncDocumentWindowControlsOverlayClass(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const overlay = (navigator as NavigatorWithWindowControlsOverlay).windowControlsOverlay;
  if (!overlay) return () => {};

  const { classList, style } = document.documentElement;
  const clearGeometry = () => {
    style.removeProperty(LEFT_INSET);
    style.removeProperty(RIGHT_INSET);
    style.removeProperty(TITLEBAR_HEIGHT);
  };
  const update = () => {
    classList.toggle(WCO_CLASS_NAME, overlay.visible);
    if (overlay.visible) {
      const { x, y, width, height } = overlay.getTitlebarAreaRect();
      if (width > 0 && height > 0) {
        style.setProperty(LEFT_INSET, `${Math.max(0, x)}px`);
        style.setProperty(RIGHT_INSET, `${Math.max(0, window.innerWidth - x - width)}px`);
        style.setProperty(TITLEBAR_HEIGHT, `${y + height}px`);
        return;
      }
    }

    // An empty rectangle must not override Chromium's CSS geometry during a transition.
    clearGeometry();
  };

  update();
  overlay.addEventListener("geometrychange", update);
  window.addEventListener("resize", update);
  return () => {
    window.removeEventListener("resize", update);
    overlay.removeEventListener("geometrychange", update);
    classList.remove(WCO_CLASS_NAME);
    clearGeometry();
  };
}

function getElectronPlatformClassNames(
  platform: string,
):
  | readonly [typeof ELECTRON_CLASS_NAME]
  | readonly [typeof ELECTRON_CLASS_NAME, typeof ELECTRON_WINDOWS_CLASS_NAME] {
  return isWindowsPlatform(platform)
    ? [ELECTRON_CLASS_NAME, ELECTRON_WINDOWS_CLASS_NAME]
    : [ELECTRON_CLASS_NAME];
}

export function syncDocumentElectronPlatformClasses(platform: string): () => void {
  if (typeof document === "undefined") {
    return () => {};
  }

  const classNames = getElectronPlatformClassNames(platform);
  document.documentElement.classList.add(...classNames);
  return () => {
    document.documentElement.classList.remove(...classNames);
  };
}
