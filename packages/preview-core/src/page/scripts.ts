const CLIPBOARD_TEXT_LIMIT = 1024 * 1024;
export const CLIPBOARD_WORLD = "t3-preview-clipboard";

// Chromium shares its clipboard across contexts; capture real copy/cut keys in a page-inaccessible world instead.
export const CLIPBOARD_SCRIPT = `(() => {
  let keying = false;
  // One entry per copy or cut key, oldest first, so a later key cannot overwrite an unread copy.
  const copies = [];
  // The same Ctrl or Cmd + C or X that editingCommand sends as copy or cut.
  addEventListener("keydown", (event) => {
    if (!event.isTrusted || event.altKey || event.ctrlKey === event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key !== "c" && key !== "x") return;
    keying = true;
    copies.push({ at: Date.now(), text: "" });
    setTimeout(() => { keying = false; });
  }, true);
  const selection = () => {
    let field = document.activeElement;
    while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
    if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.selectionStart !== null)
      return field.value.slice(field.selectionStart, field.selectionEnd ?? field.selectionStart);
    return String(document.getSelection() ?? "");
  };
  const record = (text) => {
    const copy = copies.at(-1);
    if (copy) copy.text = String(text ?? "").slice(0, ${CLIPBOARD_TEXT_LIMIT});
  };
  // Capturing at window runs before page handlers can stop the event, and
  // before cut removes the selection.
  const snapshot = (event) => {
    if (keying && event.isTrusted) record(selection());
  };
  // Bubbling back to window picks up text a page handler set instead.
  const replace = (event) => {
    if (keying && event.isTrusted && event.defaultPrevented) record(event.clipboardData?.getData("text/plain"));
  };
  for (const type of ["copy", "cut"]) {
    addEventListener(type, snapshot, true);
    addEventListener(type, replace);
  }
  // A key's copy was keyed between its dispatch and acknowledgement; older copies are stale.
  globalThis.takeCopy = (since, until) => {
    while (copies.length > 0 && copies[0].at < since) copies.shift();
    return copies[0] && copies[0].at <= until ? copies.shift().text : "";
  };
})();`;

const NON_TEXT_INPUT_TYPES = [
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
] as const;

export const EDITABLE_AT_POINT_SCRIPT = `(x, y) => {
  let element = document.elementFromPoint(x, y);
  while (element && element.shadowRoot) {
    const inner = element.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === element) break;
    element = inner;
  }
  if (element && element.tagName === "LABEL" && element.control) element = element.control;
  if (!element) return false;
  if (element.tagName === "IFRAME" || element.tagName === "FRAME") return true;
  if (element.isContentEditable) return true;
  if (element.tagName === "TEXTAREA") return !element.disabled && !element.readOnly;
  if (element.tagName !== "INPUT") return false;
  const nonText = ${JSON.stringify(NON_TEXT_INPUT_TYPES)};
  return !nonText.includes(element.type) && !element.disabled && !element.readOnly;
}`;

/** Direct input reaches only the main-frame process; insertText crashes when a cross-site frame has focus. */
export const FOCUSED_DOCUMENT_SCRIPT = `(() => {
  let doc = document;
  for (;;) {
    const active = doc.activeElement;
    if (active?.tagName !== "IFRAME" && active?.tagName !== "FRAME") return doc;
    if (!active.contentDocument) return null;
    doc = active.contentDocument;
  }
})()`;

export interface FocusCandidate {
  readonly tagName: string;
  readonly type?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly isContentEditable?: boolean;
  readonly shadowRoot?: { readonly activeElement: FocusCandidate | null } | null;
  readonly focus?: () => void;
  getRootNode(): { readonly activeElement?: FocusCandidate | null };
  contains(other: FocusCandidate): boolean;
}

// Serialized into the page's main world, so it must not reference module scope.
export const focusTextTarget = (target: FocusCandidate | null) => {
  let element =
    target ??
    (globalThis as unknown as { document: { activeElement: FocusCandidate | null } }).document
      .activeElement;
  if (target === null) {
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    // Focus inside a frame cannot be checked from here, and an editable frame would pass as contentEditable.
    if (
      element &&
      ["IFRAME", "FRAME", "FENCEDFRAME", "OBJECT", "EMBED"].includes(element.tagName)
    ) {
      return false;
    }
  }
  if (element == null) return false;
  // Require an enabled, focused text target to avoid losing input or sending it to the previous field.
  const nonText = [
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
  ];
  const textControl =
    element.tagName === "TEXTAREA" ||
    (element.tagName === "INPUT" && !nonText.includes(element.type ?? "text"));
  if (!(textControl || element.isContentEditable) || element.disabled || element.readOnly) {
    return false;
  }
  element.focus?.();
  const active = element.getRootNode().activeElement;
  return active != null && (active === element || element.contains(active));
};

export const SNAPSHOT_SCRIPT = `(() => {
  return {
    url: location.href,
    title: document.title,
    loading: document.readyState !== "complete",
    visibleText: document.body?.innerText || "",
  };
})()`;

// Include password and CSS-masked text in open shadow roots, normalized like accessible text.
export const DOTTED_SCRIPT = `(() => {
  const values = [];
  const visit = (root) => {
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) visit(element.shadowRoot);
      const field = element.localName === "input" || element.localName === "textarea";
      if (!field && !element.isContentEditable) continue;
      const dots = getComputedStyle(element).getPropertyValue("-webkit-text-security");
      if (element.type !== "password" && (dots === "none" || dots === "")) continue;
      // Raw as page text shows it, and normalized as the tree does.
      for (const value of field ? [element.value, element.defaultValue] : [element.textContent ?? ""])
        values.push(value, value.replace(/[\\u200b\\u00ad]/g, "").trim().replace(/\\s+/g, " "));
    }
  };
  visit(document);
  return [...new Set(values.filter((value) => value.trim()))];
})()`;

/** Runs in the page's own isolated world, as the server has no image library. */
export const SHRINK_PNG_SCRIPT = `async function (png, width, height) {
  const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  // Namespaced, as an XML document's createElement makes a plain element with no getContext.
  const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return canvas.toDataURL("image/png").slice("data:image/png;base64,".length);
}`;

export const TITLE_WORLD = "t3-preview-title";

// Observe root replacement without subscribing to body subtree mutations.
export const titleChangeScript = (reported: string, titleLimit = 512) => `new Promise((resolve) => {
  const changed = () => document.title.slice(0, ${titleLimit}) !== ${JSON.stringify(reported)};
  if (changed()) return resolve();
  let head;
  let root;
  let title;
  const observer = new MutationObserver(() => {
    if (changed()) {
      observer.disconnect();
      resolve();
    } else if (head !== document.head || root !== document.documentElement || title !== document.querySelector('title')) {
      observe();
    }
  });
  const observe = () => {
    observer.disconnect();
    observer.observe(document, { childList: true });
    root = document.documentElement;
    head = document.head;
    title = document.querySelector('title');
    if (root) observer.observe(root, { childList: true });
    if (head) observer.observe(head, { subtree: true, childList: true, characterData: true });
    if (title && !head?.contains(title)) {
      observer.observe(title, { subtree: true, childList: true, characterData: true });
      for (let ancestor = title.parentElement; ancestor; ancestor = ancestor.parentElement) {
        observer.observe(ancestor, { childList: true });
      }
    }
  };
  observe();
})`;

export const STILL_IMAGE_PAINT_WORLD = "t3-preview-still-image";

export const stillImagePaintProbeExpression = (timeoutMs: number): string =>
  `new Promise(resolve => { let frame; const timer = setTimeout(() => { cancelAnimationFrame(frame); resolve(false); }, ${timeoutMs}); frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { clearTimeout(timer); resolve(true); }); }); })`;

// Capture the destination of finite transitions, not their initially transparent frame.
export const finalRecordingPaintExpression = (): string => `(async () => {
  const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await paint();
  await Promise.allSettled(document.getAnimations()
    .filter(animation => animation.playState === "running" && animation.effect?.getComputedTiming().iterations !== Infinity)
    .map(animation => animation.finished));
  await paint();
})()`;

export const requestRecordingCaptureExpression = (triggerKey: string, tabId: string): string =>
  `globalThis[${JSON.stringify(triggerKey)}]?.(${JSON.stringify(tabId)}) === true`;
