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
  readonly onLinkActivate?: (href: string, kind: "url" | "path") => void;
  readonly beforeKey?: (event: KeyboardEvent, context?: TerminalBeforeKeyContext) => boolean;
}

function createFallbackTextarea(): HTMLTextAreaElement {
  if (typeof document !== "undefined") {
    const textarea = document.createElement("textarea");
    textarea.readOnly = true;
    textarea.tabIndex = -1;
    textarea.style.position = "absolute";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    textarea.style.width = "1px";
    textarea.style.height = "1px";
    return textarea;
  }
  return {
    readOnly: true,
    setAttribute() {},
    focus() {},
  } as unknown as HTMLTextAreaElement;
}

/**
 * Lightweight mobile fallback for TerminalSurface when VITE_APP_TARGET=mobile
 * strips @xterm/* from the bundle. Renders buffered output as plain read-only text.
 */
export class TerminalSurface {
  private readonly host: HTMLElement | null;
  private readonly rootEl: HTMLPreElement | null;
  private readonly fallbackInput: HTMLTextAreaElement;
  private readonly colsCount: number;
  private readonly rowsCount: number;
  private buffer = "";
  private disposed = false;

  private constructor(host: HTMLElement | null, options: TerminalSurfaceOptions) {
    this.host = host;
    this.colsCount = options.cols ?? 80;
    this.rowsCount = options.rows ?? 24;
    this.fallbackInput = createFallbackTextarea();

    if (host && typeof document !== "undefined") {
      const pre = document.createElement("pre");
      pre.dataset.mobileTerminalStub = "true";
      pre.style.margin = "0";
      pre.style.padding = "12px";
      pre.style.overflow = "auto";
      pre.style.whiteSpace = "pre-wrap";
      pre.style.wordBreak = "break-word";
      pre.style.fontFamily = "var(--font-mono, monospace)";
      pre.style.fontSize = "12px";
      pre.style.lineHeight = "1.45";
      pre.style.height = "100%";
      pre.style.width = "100%";
      host.appendChild(pre);
      host.appendChild(this.fallbackInput);
      this.rootEl = pre;
    } else {
      this.rootEl = null;
    }
  }

  static async create(
    mount: HTMLElement,
    options: TerminalSurfaceOptions,
  ): Promise<TerminalSurface> {
    return new TerminalSurface(mount, options);
  }

  static createHeadless(options: TerminalSurfaceOptions = {}): TerminalSurface {
    return new TerminalSurface(null, options);
  }

  get input(): HTMLTextAreaElement {
    return this.fallbackInput;
  }

  get canvas(): HTMLCanvasElement | null {
    return null;
  }

  get element(): HTMLElement | null {
    return this.rootEl;
  }

  get cols(): number {
    return this.colsCount;
  }

  get rows(): number {
    return this.rowsCount;
  }

  write(data: string | Uint8Array, onWritten?: () => void): void {
    if (this.disposed) return;
    const chunk = typeof data === "string" ? data : new TextDecoder().decode(data);
    this.buffer += chunk;
    if (this.rootEl) {
      this.rootEl.textContent = this.buffer;
    }
    onWritten?.();
  }

  resetAndWrite(data: string | Uint8Array, onComplete?: () => void): void {
    if (this.disposed) return;
    this.buffer = "";
    this.write(data, onComplete);
  }

  setVisible(_visible: boolean): void {}

  setReadOnly(_readOnly: boolean): void {}

  setTheme(_theme: TerminalTheme): void {}

  async setFont(_font: TerminalFontOptions): Promise<void> {}

  fit(): void {}

  isAtBottom(): boolean {
    return true;
  }

  scrollToBottom(): void {
    if (this.rootEl) {
      this.rootEl.scrollTop = this.rootEl.scrollHeight;
    }
  }

  selectAll(): void {}

  select(_column: number, _row: number, _length: number): void {}

  hasSelection(): boolean {
    return false;
  }

  getSelection(): string {
    return "";
  }

  getSelectionCellCount(): number {
    return 0;
  }

  clearSelection(_options?: { readonly source?: "user" | "output" }): void {}

  focus(): void {
    this.rootEl?.focus();
  }

  simulateWebglContextLossForTest(): void {}

  readLineText(rowIndex: number): string {
    const lines = this.buffer.split("\n");
    return lines[rowIndex] ?? "";
  }

  readLineCellWidths(rowIndex: number, cols = this.colsCount): number[] {
    const text = this.readLineText(rowIndex);
    return Array.from({ length: cols }, (_, idx) => (idx < text.length ? 1 : 0));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rootEl?.remove();
    if (this.host && this.fallbackInput.parentNode === this.host) {
      this.fallbackInput.remove();
    }
  }
}
