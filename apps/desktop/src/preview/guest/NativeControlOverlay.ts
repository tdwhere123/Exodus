/** Native-page chrome reflects the server receipt; inactivity never hands control back. */
export function installNativeControlOverlay(document: Document, release: () => void) {
  // Create the closed chrome during preload, before page scripts can intercept its callbacks.
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:2147483647";
  const root = host.attachShadow({ mode: "closed" });
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  status.style.cssText = "font:13px system-ui;background:Canvas;color:CanvasText;padding:6px";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Hand back to AI / 交还 AI";
  let confirmed = false;
  button.onclick = (event) => {
    event.stopPropagation();
    if (event.isTrusted && confirmed) release();
  };
  root.append(status, button);
  for (const type of ["pointerdown", "keydown", "keyup", "click"])
    host.addEventListener(type, (event) => event.stopPropagation());
  return (phase: unknown) => {
    if (phase !== "pending" && phase !== "human" && phase !== "agent" && phase !== "denied") return;
    confirmed = phase === "human";
    button.hidden = !confirmed;
    host.remove();
    if (phase === "agent") return;
    host.dataset.exodusNativeControl = phase;
    status.textContent =
      phase === "pending"
        ? "Taking control… / 接管中…"
        : phase === "human"
          ? "Manual control / 人工控制"
          : "Control not confirmed / 控制权未确认";
    document.documentElement.append(host);
  };
}
