import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import type { WebglAddon } from "@xterm/addon-webgl";
import {
  Terminal,
  type IBuffer,
  type IBufferCell,
  type IBufferLine,
  type IBufferRange,
  type IEvent,
  type ILink,
  type ITheme,
} from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { msg } from "gt-react";
import { isMonospaceFamily } from "~/appearance/appearanceFonts";
import { m } from "~/i18n/messages";
import { terminalNavigationShortcutData } from "~/shortcuts/keybindings";
import { observeResize } from "~/ui/dom/observeResize";
import {
  collectWrappedTerminalLinkLine,
  extractTerminalLinks,
  isTerminalUrl,
  type TerminalLinkKind,
  type TerminalLinkMatch,
  type WrappedTerminalLinkLine,
} from "./terminal-links";

const DEFAULT_SCROLLBACK = 5000;
const DEFAULT_FONT_SIZE = 13;
const NERD_FONT_FAMILY = "Symbols Nerd Font Mono";
const DEFAULT_FONT_STACK = `"JetBrains Mono Variable", "JetBrains Mono", "${NERD_FONT_FAMILY}", monospace`;
const HEX_PREFIX = String.fromCharCode(35);
const ANSI_THEME_KEYS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

// Fallback classifier for VT device-query replies if xterm internals ever omit `onUserInput`.
const VT_DEVICE_REPLY_PATTERN =
  /^(?:\x1b\[[?>=][\d;]*[cRn$y]|\x1b\[[\d;]*[Rn]|\x1b\](?:1[012]|[45]);[^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[!>]\|[^\x1b]*\x1b\\)$/;

export interface TerminalColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface TerminalTheme {
  readonly foreground?: TerminalColor | string;
  readonly background?: TerminalColor | string;
  readonly cursor?: TerminalColor | string;
  readonly selectionForeground?: TerminalColor | string;
  readonly selectionBackground?: TerminalColor | string;
  readonly palette?: ReadonlyArray<TerminalColor | string>;
}

export interface TerminalFontOptions {
  readonly family?: string;
  readonly size?: number;
}

export interface TerminalBeforeKeyContext {
  readonly key: string;
  readonly code: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
}

export interface TerminalSurfaceOptions {
  readonly cols?: number;
  readonly rows?: number;
  readonly scrollback?: number;
  readonly readOnly?: boolean;
  readonly visible?: boolean;
  readonly theme?: TerminalTheme;
  readonly font?: TerminalFontOptions;
  readonly onData?: (data: string) => void;
  readonly onBinary?: (data: string) => void;
  readonly onReply?: (data: string) => void;
  readonly onResize?: (cols: number, rows: number) => void;
  readonly onSelectionChange?: (selection: string) => void;
  readonly onLinkActivate?: (href: string, kind: TerminalLinkKind) => void;
  readonly beforeKey?: (event: KeyboardEvent, context?: TerminalBeforeKeyContext) => boolean;
}

interface XtermCoreWithUserInput {
  readonly coreService?: { readonly onUserInput?: IEvent<void> };
}

let nerdFontLoadPromise: Promise<void> | null = null;

function loadNerdFontOnce(): Promise<void> {
  if (typeof document === "undefined" || typeof FontFace === "undefined") {
    return Promise.resolve();
  }
  if (!nerdFontLoadPromise) {
    nerdFontLoadPromise = import("./fonts/SymbolsNerdFontMono-Regular.woff2")
      .then(async ({ default: fontUrl }) => {
        const face = new FontFace(NERD_FONT_FAMILY, `url(${fontUrl})`, {
          style: "normal",
          weight: "400",
        });
        document.fonts.add(await face.load());
      })
      .catch(() => {
        nerdFontLoadPromise = null;
      });
  }
  return nerdFontLoadPromise;
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

function formatColor(color: TerminalColor | string | undefined): string | undefined {
  if (color === undefined) return undefined;
  if (typeof color === "string") {
    const trimmed = color.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return `${HEX_PREFIX}${toHexByte(color.r)}${toHexByte(color.g)}${toHexByte(color.b)}`;
}

function toXtermTheme(theme?: TerminalTheme): ITheme {
  if (!theme) return {};
  const mapped: Record<string, string | undefined> = {
    foreground: formatColor(theme.foreground),
    background: formatColor(theme.background),
    cursor: formatColor(theme.cursor),
    selectionForeground: formatColor(theme.selectionForeground),
    selectionBackground: formatColor(theme.selectionBackground),
  };
  if (theme.palette) {
    for (const [index, key] of ANSI_THEME_KEYS.entries()) {
      const color = formatColor(theme.palette[index]);
      if (color) mapped[key] = color;
    }
  }
  return mapped as ITheme;
}

function resolveFontFamily(family?: string): string {
  const trimmed = family?.trim() ?? "";
  if (trimmed.length === 0 || !isMonospaceFamily(trimmed)) return DEFAULT_FONT_STACK;
  const quoted =
    trimmed.includes(",") || trimmed.includes('"') || trimmed.includes("'")
      ? trimmed
      : `"${trimmed}"`;
  const withNerdFont = quoted.includes(NERD_FONT_FAMILY)
    ? quoted
    : `${quoted}, "${NERD_FONT_FAMILY}"`;
  return /\bmonospace\b/i.test(withNerdFont) ? withNerdFont : `${withNerdFont}, monospace`;
}

function mapCharOffsetToCellCol(
  line: IBufferLine,
  targetOffset: number,
  cell: IBufferCell,
  isEnd: boolean,
): number {
  let offset = 0;
  for (let col = 0; col < line.length; col += 1) {
    const entry = line.getCell(col, cell);
    if (!entry) break;
    const width = entry.getWidth();
    if (width === 0) continue;
    const chars = entry.getChars();
    const len = chars.length === 0 ? 1 : chars.length;
    if (targetOffset < offset + len) return isEnd ? col + width : col + 1;
    offset += len;
  }
  return Math.max(1, line.length);
}

function resolveWrappedLinkRange(
  buffer: IBuffer,
  wrappedLine: WrappedTerminalLinkLine,
  match: TerminalLinkMatch,
  cell: IBufferCell,
): IBufferRange | null {
  if (match.end <= match.start) return null;
  const lastIndex = match.end - 1;
  const startSeg = wrappedLine.segments.find(
    (s) => match.start >= s.startIndex && match.start < s.endIndex,
  );
  const endSeg = wrappedLine.segments.find(
    (s) => lastIndex >= s.startIndex && lastIndex < s.endIndex,
  );
  if (!startSeg || !endSeg) return null;

  const startLine = buffer.getLine(startSeg.bufferLineNumber - 1);
  const endLine = buffer.getLine(endSeg.bufferLineNumber - 1);
  if (!startLine || !endLine) return null;

  return {
    start: {
      x: mapCharOffsetToCellCol(startLine, match.start - startSeg.startIndex, cell, false),
      y: startSeg.bufferLineNumber,
    },
    end: {
      x: mapCharOffsetToCellCol(endLine, lastIndex - endSeg.startIndex, cell, true),
      y: endSeg.bufferLineNumber,
    },
  };
}

/** Domain anti-corruption layer encapsulating `@xterm/xterm` and its addons. */
export class TerminalSurface {
  private readonly terminal: Terminal;
  private readonly fitAddon: FitAddon;
  private readonly host: HTMLElement | null;
  private readonly disposables: Array<{ dispose(): void }> = [];
  private options: TerminalSurfaceOptions;
  private visible: boolean;
  private readOnly: boolean;
  private replayDepth = 0;
  private pendingWrites = 0;
  private hasUserInputTracker = false;
  private pendingUserInput = false;
  private webglAddon: WebglAddon | null = null;
  private webglLoading: Promise<void> | null = null;
  private webglFailed = false;
  private disposed = false;

  private constructor(host: HTMLElement | null, options: TerminalSurfaceOptions) {
    this.host = host;
    this.options = options;
    this.visible = Boolean(options.visible);
    this.readOnly = Boolean(options.readOnly);

    this.terminal = new Terminal({
      allowProposedApi: true,
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
      scrollback: options.scrollback ?? DEFAULT_SCROLLBACK,
      disableStdin: this.readOnly,
      fontFamily: resolveFontFamily(options.font?.family),
      fontSize: options.font?.size ?? DEFAULT_FONT_SIZE,
      theme: toXtermTheme(options.theme),
      linkHandler: {
        allowNonHttpProtocols: true,
        activate: (_event, text) => {
          this.options.onLinkActivate?.(text, isTerminalUrl(text) ? "url" : "path");
        },
      },
    });

    this.fitAddon = new FitAddon();
    this.terminal.loadAddon(this.fitAddon);
    this.terminal.loadAddon(new Unicode11Addon());
    this.terminal.unicode.activeVersion = "11";

    this.wireTerminalEvents();
    this.wireLinkProviders();
    this.wireKeyHandler();
    if (host) this.openHost(host);
  }

  /** Creates a DOM-mounted terminal surface wrapped behind the domain ACL. */
  static async create(
    mount: HTMLElement,
    options: TerminalSurfaceOptions,
  ): Promise<TerminalSurface> {
    await loadNerdFontOnce();
    return new TerminalSurface(mount, options);
  }

  /** Creates a DOM-free terminal instance for protocol/parser verification in Node. */
  static createHeadless(options: TerminalSurfaceOptions = {}): TerminalSurface {
    return new TerminalSurface(null, options);
  }

  private openHost(mount: HTMLElement): void {
    this.terminal.open(mount);
    const textarea = this.terminal.textarea;
    if (textarea) {
      textarea.readOnly = this.readOnly;
      textarea.setAttribute("aria-label", m(msg("Terminal input")));
    }
    const stopResize = observeResize(mount, () => {
      if (this.disposed || !this.visible) return;
      const wasAtBottom = this.isAtBottom();
      this.fit();
      if (wasAtBottom) this.scrollToBottom();
    });
    this.disposables.push({ dispose: stopResize });
    if (this.visible) {
      this.fit();
      void this.ensureWebglRenderer();
    }
  }

  private wireTerminalEvents(): void {
    const onUserInput = (this.terminal as unknown as { _core?: XtermCoreWithUserInput })._core
      ?.coreService?.onUserInput;
    if (onUserInput) {
      this.hasUserInputTracker = true;
      this.disposables.push(
        onUserInput(() => {
          this.pendingUserInput = true;
        }),
      );
    }
    this.disposables.push(
      this.terminal.onData((data) => {
        const isUserInput = this.pendingUserInput;
        this.pendingUserInput = false;
        if (this.replayDepth > 0 || this.disposed) return;
        const fromUser = this.hasUserInputTracker
          ? isUserInput
          : !VT_DEVICE_REPLY_PATTERN.test(data);
        if (fromUser || data === "\x1b[I" || data === "\x1b[O") {
          this.options.onData?.(data);
          return;
        }
        this.options.onReply?.(data);
      }),
      this.terminal.onBinary((data) => {
        this.pendingUserInput = false;
        if (this.replayDepth > 0 || this.disposed) return;
        this.options.onBinary?.(data);
      }),
      this.terminal.onResize(({ cols, rows }) => {
        if (!this.disposed) this.options.onResize?.(cols, rows);
      }),
      this.terminal.onSelectionChange(() => {
        if (!this.disposed) this.options.onSelectionChange?.(this.getSelection());
      }),
    );
  }

  private wireLinkProviders(): void {
    this.disposables.push(
      this.terminal.registerLinkProvider({
        provideLinks: (bufferLineNumber, callback) => {
          callback(this.provideWrappedLinks(bufferLineNumber));
        },
      }),
    );
    this.terminal.loadAddon(
      new WebLinksAddon((_event, uri) => {
        this.options.onLinkActivate?.(uri, "url");
      }),
    );
  }

  private provideWrappedLinks(bufferLineNumber: number): ILink[] | undefined {
    const buffer = this.terminal.buffer.active;
    const wrapped = collectWrappedTerminalLinkLine(bufferLineNumber, (idx) => buffer.getLine(idx));
    if (!wrapped) return undefined;
    const matches = extractTerminalLinks(wrapped.text);
    if (matches.length === 0) return undefined;
    const reusableCell = buffer.getNullCell();
    const links: ILink[] = [];
    for (const match of matches) {
      const range = resolveWrappedLinkRange(buffer, wrapped, match, reusableCell);
      if (!range || bufferLineNumber < range.start.y || bufferLineNumber > range.end.y) continue;
      links.push({
        range,
        text: match.text,
        activate: () => this.options.onLinkActivate?.(match.text, match.kind),
      });
    }
    return links.length > 0 ? links : undefined;
  }

  private wireKeyHandler(): void {
    this.terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown" || event.isComposing || event.keyCode === 229) return true;
      if (this.options.beforeKey) {
        const allow = this.options.beforeKey(event, {
          key: event.key,
          code: event.code,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          isComposing: event.isComposing,
        });
        if (!allow) return false;
      }
      const key = event.key.toLowerCase();
      if (
        !event.altKey &&
        (event.metaKey || (event.ctrlKey && event.shiftKey)) &&
        key === "c" &&
        this.terminal.hasSelection()
      ) {
        event.preventDefault();
        void globalThis.navigator?.clipboard?.writeText(this.terminal.getSelection());
        return false;
      }
      if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === "a") {
        event.preventDefault();
        this.terminal.selectAll();
        return false;
      }
      const navData = !this.readOnly ? terminalNavigationShortcutData(event) : null;
      if (navData !== null) {
        event.preventDefault();
        if (this.replayDepth === 0 && !this.disposed) this.options.onData?.(navData);
        return false;
      }
      return true;
    });
  }

  private async ensureWebglRenderer(): Promise<void> {
    if (this.disposed || !this.visible || !this.host || this.webglAddon || this.webglFailed) {
      return;
    }
    if (this.webglLoading) return this.webglLoading;
    this.webglLoading = import("@xterm/addon-webgl")
      .then(({ WebglAddon }) => {
        if (this.disposed || !this.visible || !this.host || this.webglAddon || this.webglFailed) {
          return;
        }
        let addon: WebglAddon | null = null;
        try {
          addon = new WebglAddon();
          addon.onContextLoss(() => this.fallbackFromWebgl(addon));
          this.terminal.loadAddon(addon);
          this.webglAddon = addon;
        } catch {
          this.fallbackFromWebgl(addon);
        }
      })
      .catch(() => {
        this.webglFailed = true;
      })
      .finally(() => {
        this.webglLoading = null;
      });
    return this.webglLoading;
  }

  private fallbackFromWebgl(addon: WebglAddon | null): void {
    this.webglFailed = true;
    if (this.webglAddon === addon) this.webglAddon = null;
    if (!addon) return;
    try {
      addon.dispose();
    } catch {
      // Context loss can leave the underlying GL handle torn down before addon disposal.
    }
  }

  get input(): HTMLTextAreaElement {
    if (!this.terminal.textarea) throw new Error("Terminal input textarea is unavailable");
    return this.terminal.textarea;
  }

  get canvas(): HTMLCanvasElement | null {
    return this.host?.querySelector("canvas") ?? null;
  }

  get element(): HTMLElement | null {
    return this.terminal.element ?? null;
  }

  get cols(): number {
    return this.terminal.cols;
  }

  get rows(): number {
    return this.terminal.rows;
  }

  write(data: string | Uint8Array, onWritten?: () => void): void {
    if (this.disposed) return;
    this.pendingWrites += 1;
    this.terminal.write(data, () => {
      this.pendingWrites = Math.max(0, this.pendingWrites - 1);
      onWritten?.();
    });
  }

  /**
   * Resets buffer state and replays retained scrollback while suppressing PTY
   * forwarding until xterm finishes parsing the replayed payload.
   */
  resetAndWrite(data: string | Uint8Array, onComplete?: () => void): void {
    if (this.disposed) return;
    this.replayDepth += 1;
    this.pendingUserInput = false;
    this.terminal.clearSelection();
    this.terminal.reset();
    // Flush any queued pre-reset writes under replay suppression before rewriting the buffer.
    if (this.pendingWrites > 0) {
      this.pendingWrites += 1;
      this.terminal.write("", () => {
        this.pendingWrites = Math.max(0, this.pendingWrites - 1);
        if (this.disposed) return;
        this.terminal.clearSelection();
        this.terminal.reset();
      });
    }
    this.pendingWrites += 1;
    this.terminal.write(data, () => {
      this.pendingWrites = Math.max(0, this.pendingWrites - 1);
      this.replayDepth = Math.max(0, this.replayDepth - 1);
      this.pendingUserInput = false;
      onComplete?.();
    });
  }

  private releaseWebgl(): void {
    const addon = this.webglAddon;
    this.webglAddon = null;
    if (!addon) return;
    try {
      addon.dispose();
    } catch {
      // Context teardown can already have released the WebGL addon handle.
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (this.disposed) return;
    if (!visible) {
      this.releaseWebgl();
      return;
    }
    this.fit();
    void this.ensureWebglRenderer();
  }

  setReadOnly(readOnly: boolean): void {
    this.readOnly = readOnly;
    if (this.disposed) return;
    this.terminal.options.disableStdin = readOnly;
    if (this.terminal.textarea) this.terminal.textarea.readOnly = readOnly;
  }

  setTheme(theme: TerminalTheme): void {
    if (this.disposed) return;
    const xtermTheme = toXtermTheme(theme);
    try {
      this.terminal.options.theme = xtermTheme;
    } catch {
      const { selectionBackground: _sb, selectionForeground: _sf, ...safeTheme } = xtermTheme;
      this.terminal.options.theme = safeTheme;
    }
  }

  async setFont(font: TerminalFontOptions): Promise<void> {
    if (this.disposed) return;
    await loadNerdFontOnce();
    if (this.disposed) return;
    const wasAtBottom = this.isAtBottom();
    this.terminal.options.fontFamily = resolveFontFamily(font.family);
    if (font.size !== undefined && Number.isFinite(font.size) && font.size > 0) {
      this.terminal.options.fontSize = font.size;
    }
    this.webglAddon?.clearTextureAtlas();
    this.fit();
    if (wasAtBottom) this.scrollToBottom();
  }

  fit(): void {
    if (this.disposed || !this.host) return;
    if (this.host.clientWidth === 0 || this.host.clientHeight === 0) return;
    const dims = this.fitAddon.proposeDimensions();
    if (!dims || dims.cols < 2 || dims.rows < 1) return;
    if (dims.cols === this.terminal.cols && dims.rows === this.terminal.rows) return;
    this.terminal.resize(dims.cols, dims.rows);
  }

  isAtBottom(): boolean {
    const active = this.terminal.buffer.active;
    return active.viewportY >= active.baseY;
  }

  scrollToBottom(): void {
    if (!this.disposed) this.terminal.scrollToBottom();
  }

  selectAll(): void {
    if (!this.disposed) this.terminal.selectAll();
  }

  select(column: number, row: number, length: number): void {
    if (!this.disposed) this.terminal.select(column, row, length);
  }

  hasSelection(): boolean {
    return !this.disposed && this.terminal.hasSelection();
  }

  getSelection(): string {
    return this.disposed ? "" : this.terminal.getSelection();
  }

  getSelectionCellCount(): number {
    if (this.disposed || !this.terminal.hasSelection()) return 0;
    const pos = this.terminal.getSelectionPosition();
    if (!pos) return this.terminal.getSelection().length;
    return Math.max(1, (pos.end.y - pos.start.y) * this.terminal.cols + (pos.end.x - pos.start.x));
  }

  clearSelection(_options?: { readonly source?: "user" | "output" }): void {
    if (!this.disposed) this.terminal.clearSelection();
  }

  focus(): void {
    if (!this.disposed) this.terminal.focus();
  }

  /** Triggers WebGL context-loss fallback to the built-in renderer (for tests/diagnostics). */
  simulateWebglContextLossForTest(): void {
    if (this.webglAddon) this.fallbackFromWebgl(this.webglAddon);
  }

  /** Reads rendered text from a 0-based active buffer row without leaking xterm types. */
  readLineText(rowIndex: number): string {
    return this.terminal.buffer.active.getLine(rowIndex)?.translateToString(true) ?? "";
  }

  /** Reads active row cell widths without leaking xterm buffer types outside the ACL. */
  readLineCellWidths(rowIndex: number, cols = this.terminal.cols): number[] {
    const line = this.terminal.buffer.active.getLine(rowIndex);
    if (!line) return [];
    const reusableCell = this.terminal.buffer.active.getNullCell();
    const limit = Math.min(cols, line.length);
    const widths: number[] = [];
    for (let col = 0; col < limit; col += 1) {
      widths.push(line.getCell(col, reusableCell)?.getWidth() ?? 0);
    }
    return widths;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.options = {};
    this.fallbackFromWebgl(this.webglAddon);
    for (const disposable of this.disposables.splice(0).reverse()) {
      disposable.dispose();
    }
    this.fitAddon.dispose();
    this.terminal.dispose();
  }
}
