import { describe, expect, it, vi } from "vite-plus/test";
import {
  collectWrappedTerminalLinkLine,
  extractTerminalLinks,
} from "~/domains/environment/terminal/terminal-links";
import { TerminalSurface } from "~/domains/environment/terminal/terminalSurface";
import { resolveTerminalThemeFromTokens } from "~/domains/environment/terminal/terminalTheme";

function writeAndFlush(surface: TerminalSurface, payload: string | Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    surface.write(payload, resolve);
  });
}

function resetAndFlush(surface: TerminalSurface, payload: string | Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    surface.resetAndWrite(payload, resolve);
  });
}

describe("TerminalSurface ACL", () => {
  it("suppresses VT query replies during resetAndWrite replay and re-enables live replies after completion", async () => {
    const onData = vi.fn();
    const onBinary = vi.fn();
    const onReply = vi.fn();
    const surface = TerminalSurface.createHeadless({
      cols: 80,
      rows: 24,
      onData,
      onBinary,
      onReply,
    });

    try {
      // Queued stale chunk + DA1/DA2/DSR/CPR replay must never leak replies into the PTY.
      surface.write("stale-\x1b[c");
      await resetAndFlush(surface, "\x1b[c\x1b[>c\x1b[5n\x1b[6nhistorical prompt\r\n");

      expect(onData).not.toHaveBeenCalled();
      expect(onBinary).not.toHaveBeenCalled();
      expect(onReply).not.toHaveBeenCalled();
      expect(surface.readLineText(0)).toBe("historical prompt");

      // Empty reset barrier also restores forwarding cleanly.
      await resetAndFlush(surface, "");
      expect(onReply).not.toHaveBeenCalled();

      // Live device queries arriving after replay must emit replies via onReply (not onData).
      await writeAndFlush(surface, "ready\x1b[c\x1b[6n");
      expect(onData).not.toHaveBeenCalled();
      expect(onReply).toHaveBeenCalledWith("\x1b[?1;2c");
      expect(onReply).toHaveBeenCalledWith("\x1b[1;6R");
    } finally {
      surface.dispose();
    }
  });

  it("enables Unicode 11 wide cell accounting for CJK and emoji output", async () => {
    const surface = TerminalSurface.createHeadless({ cols: 40, rows: 10 });

    try {
      await writeAndFlush(surface, "hi 中文");
      expect(surface.readLineText(0)).toBe("hi 中文");
      expect(surface.readLineCellWidths(0, 7)).toEqual([1, 1, 1, 2, 0, 2, 0]);
    } finally {
      surface.dispose();
    }
  });

  it("bounds scrollback to 5000 lines and tracks viewport bottom state", async () => {
    const surface = TerminalSurface.createHeadless({ cols: 40, rows: 5 });

    try {
      const lines = Array.from({ length: 5050 }, (_, index) => `line-${index}`).join("\r\n");
      await writeAndFlush(surface, lines);

      expect(surface.isAtBottom()).toBe(true);
      surface.scrollToBottom();
      expect(surface.isAtBottom()).toBe(true);
      // Oldest line-0 must be evicted once scrollback + viewport exceeds 5,005 rows.
      expect(surface.readLineText(0)).not.toBe("line-0");
    } finally {
      surface.dispose();
    }
  });

  it("extracts URLs and file:line:col targets from active wrapped buffer lines", async () => {
    const surface = TerminalSurface.createHeadless({ cols: 30, rows: 6 });

    try {
      await writeAndFlush(
        surface,
        "See apps/web/src/TerminalResourceView.tsx:42:5 and https://example.com/docs/path\r\n",
      );
      // Expose buffer lines indirectly via link extraction helpers? Wait: verify rendered wrapped text.
      const firstLine = surface.readLineText(0);
      const secondLine = surface.readLineText(1);
      const thirdLine = surface.readLineText(2);
      const joined = `${firstLine}${secondLine}${thirdLine}`;
      expect(extractTerminalLinks(joined)).toEqual([
        expect.objectContaining({
          kind: "path",
          text: "apps/web/src/TerminalResourceView.tsx:42:5",
        }),
        expect.objectContaining({
          kind: "url",
          text: "https://example.com/docs/path",
        }),
      ]);

      // Verify collectWrappedTerminalLinkLine compatibility with buffer lines.
      const collected = collectWrappedTerminalLinkLine(1, (idx) => {
        if (idx === 0) return { isWrapped: false, translateToString: () => firstLine };
        if (idx === 1) return { isWrapped: true, translateToString: () => secondLine };
        if (idx === 2) return { isWrapped: true, translateToString: () => thirdLine };
        return undefined;
      });
      expect(collected?.text).toContain("https://example.com/docs/path");
    } finally {
      surface.dispose();
    }
  });

  it("applies token themes without throwing on unsupported selection CSS colors and cleans up on dispose", async () => {
    const onResize = vi.fn();
    const surface = TerminalSurface.createHeadless({ cols: 80, rows: 24, onResize });

    const palette = Array.from({ length: 16 }, (_, i) => ({ r: i * 10, g: i * 5, b: i * 8 }));
    surface.setTheme({
      background: { r: 16, g: 18, b: 22 },
      foreground: { r: 230, g: 232, b: 236 },
      cursor: { r: 100, g: 160, b: 255 },
      palette,
      selectionBackground: "color-mix(in srgb, red 20%, transparent)",
    });

    // Non-DOM theme resolution falls back cleanly for light and dark themes without throwing.
    const lightElement = {
      ownerDocument: null,
      closest: () => null,
    } as unknown as HTMLElement;
    expect(resolveTerminalThemeFromTokens(lightElement)).toMatchObject({
      background: { r: 236, g: 236, b: 236 },
      foreground: { r: 24, g: 24, b: 24 },
    });
    const darkElement = {
      ownerDocument: null,
      closest: () => ({ getAttribute: () => "dark" }),
    } as unknown as HTMLElement;
    expect(resolveTerminalThemeFromTokens(darkElement)).toMatchObject({
      background: { r: 24, g: 24, b: 24 },
      foreground: { r: 236, g: 236, b: 236 },
    });

    surface.dispose();
    // Repeated dispose and post-dispose calls remain no-ops and never leak callbacks.
    surface.dispose();
    surface.setReadOnly(true);
    surface.setVisible(true);
    surface.resetAndWrite("\x1b[c");
    expect(surface.hasSelection()).toBe(false);
    expect(surface.getSelection()).toBe("");
    expect(surface.getSelectionCellCount()).toBe(0);
    expect(onResize).not.toHaveBeenCalled();
  });
});
