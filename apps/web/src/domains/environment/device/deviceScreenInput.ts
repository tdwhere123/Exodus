import type { DeviceStreamClient } from "@exodus/client-runtime/workspace/device";

function clamp(value: number, min = 0, max = 1): number {
  return Math.max(min, Math.min(max, value));
}

export function bindDeviceScreenInput(
  frame: HTMLDivElement,
  client: DeviceStreamClient,
  acceptsInput: () => boolean,
  onHumanIntent?: () => void,
) {
  let pointerId: number | null = null;
  let wheelTimer: ReturnType<typeof setInterval> | undefined;
  let last = { x: 0, y: 0 };
  const keys = new Map<string, KeyboardEvent>();
  const sendTouch = (phase: "begin" | "move" | "end", x: number, y: number) => {
    last = { x, y };
    client.sendTouch(phase, x, y);
  };
  const endTouch = () => {
    if (wheelTimer !== undefined) clearInterval(wheelTimer);
    if (pointerId !== null || wheelTimer !== undefined) sendTouch("end", last.x, last.y);
    const captured = pointerId;
    wheelTimer = undefined;
    pointerId = null;
    if (captured !== null && frame.hasPointerCapture(captured))
      frame.releasePointerCapture(captured);
  };
  const cancelInput = () => {
    endTouch();
    for (const key of keys.values()) client.sendKey(key, "up");
    keys.clear();
  };
  const pointerPoint = (event: PointerEvent) => {
    const rect = frame.getBoundingClientRect();
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    };
  };
  const pointerDown = (event: PointerEvent) => {
    if (!acceptsInput() || event.button !== 0 || pointerId !== null) return;
    onHumanIntent?.();
    endTouch();
    event.preventDefault();
    frame.focus();
    frame.setPointerCapture(event.pointerId);
    pointerId = event.pointerId;
    const { x, y } = pointerPoint(event);
    sendTouch("begin", x, y);
  };
  const pointerMove = (event: PointerEvent) => {
    if (pointerId !== event.pointerId) return;
    const { x, y } = pointerPoint(event);
    sendTouch("move", x, y);
  };
  const pointerEnd = (event: PointerEvent) => {
    if (pointerId === event.pointerId) endTouch();
  };
  const wheel = (event: WheelEvent) => {
    if (!acceptsInput() || event.ctrlKey || pointerId !== null) return;
    onHumanIntent?.();
    const rect = frame.getBoundingClientRect();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
    const dx = clamp((event.deltaX * unit) / rect.width, -0.4, 0.4);
    const dy = clamp((event.deltaY * unit) / rect.height, -0.4, 0.4);
    if (!dx && !dy) return;
    event.preventDefault();
    if (wheelTimer !== undefined) return;
    const x = clamp((event.clientX - rect.left) / rect.width, 0.4, 0.6);
    const y = clamp((event.clientY - rect.top) / rect.height, 0.4, 0.6);
    sendTouch("begin", x, y);
    let step = 0;
    wheelTimer = setInterval(() => {
      step += 1;
      sendTouch("move", x - (dx * step) / 4, y - (dy * step) / 4);
      if (step === 4) endTouch();
    }, 25);
  };
  const keyDown = (event: KeyboardEvent) => {
    if (!acceptsInput() || event.key === "Tab" || event.metaKey || event.ctrlKey || event.altKey)
      return;
    onHumanIntent?.();
    event.preventDefault();
    event.stopPropagation();
    keys.set(event.code, event);
    client.sendKey(event, "down");
  };
  const keyUp = (event: KeyboardEvent) => {
    if (keys.delete(event.code)) client.sendKey(event, "up");
  };
  const listeners = new AbortController();
  const { signal } = listeners;
  frame.addEventListener("pointerdown", pointerDown, { signal });
  frame.addEventListener("pointermove", pointerMove, { signal });
  frame.addEventListener("pointerup", pointerEnd, { signal });
  frame.addEventListener("pointercancel", pointerEnd, { signal });
  frame.addEventListener("lostpointercapture", pointerEnd, { signal });
  frame.addEventListener("wheel", wheel, { passive: false, signal });
  frame.addEventListener("keydown", keyDown, { signal });
  frame.addEventListener("keyup", keyUp, { signal });
  frame.addEventListener("blur", cancelInput, { signal });
  return {
    cancel: cancelInput,
    dispose: () => {
      listeners.abort();
      cancelInput();
    },
  };
}
