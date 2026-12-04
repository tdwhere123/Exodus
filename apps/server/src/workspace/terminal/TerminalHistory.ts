// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto digest is effectful; a sync hash keeps historyPath a plain function.
import * as NodeCrypto from "node:crypto";

import {
  TERMINAL_SEQUENCE_GROUND,
  terminalSequenceEnd,
  terminalSequenceStateAfter,
} from "@exodus/contracts/workspace";
import * as Base64Url from "effect/encoding/Base64Url";

export const DEFAULT_HISTORY_LINE_LIMIT = 5_000;
export const DEFAULT_HISTORY_BYTE_LIMIT = 2 * 1024 * 1024;
export const DEFAULT_INACTIVE_HISTORY_POOL_BYTES = 48 * 1024 * 1024;
// eCryptfs permits 143-byte names.
export const MAX_HISTORY_FILENAME_BYTES = 143;
const MAX_HISTORY_CHUNK_LENGTH = 16 * 1024;

interface TerminalHistoryChunk {
  data: string;
  byteLength: number;
  lineBreaks: number;
}

export interface TerminalHistoryPersistenceCursor {
  readonly generation: number;
  readonly offset: number;
  readonly fileBytes: number;
}

function countLineBreaks(data: string): number {
  let lineBreaks = 0;
  for (let index = data.indexOf("\n"); index !== -1; index = data.indexOf("\n", index + 1)) {
    lineBreaks += 1;
  }
  return lineBreaks;
}

export class BoundedTerminalHistory {
  private readonly maxLines: number;
  private readonly maxBytes: number;
  private chunks: Array<TerminalHistoryChunk | undefined> = [];
  private start = 0;
  private byteLength = 0;
  private lineBreaks = 0;
  // Reading the old string's tail on each append can force chunk concatenation.
  private lastCodeUnit: number | undefined;
  // The terminal parser's state at the first retained code unit, which is where a replay starts.
  private sequenceState = TERMINAL_SEQUENCE_GROUND;
  private cachedValue: string | null = "";
  private generation = 0;
  private appendedLength = 0;

  constructor(maxLines: number, initial: string, maxBytes = DEFAULT_HISTORY_BYTE_LIMIT) {
    this.maxLines = maxLines;
    this.maxBytes = maxBytes;
    this.append(initial);
  }

  append(text: string): void {
    if (text.length === 0) return;
    this.appendedLength += text.length;
    this.cachedValue = null;
    if (this.maxBytes <= 0 || this.maxLines <= 0) {
      this.clear();
      if (this.maxBytes > 0 && text.endsWith("\n")) this.appendChunk("\n");
      return;
    }

    let offset = 0;
    const previous = this.chunks.at(-1);
    const lastCode = this.lastCodeUnit;
    const firstCode = text.charCodeAt(0);
    if (
      previous &&
      lastCode !== undefined &&
      lastCode >= 0xd800 &&
      lastCode <= 0xdbff &&
      firstCode >= 0xdc00 &&
      firstCode <= 0xdfff
    ) {
      // Joining a split surrogate changes its UTF-8 size from 3 to 4 bytes.
      // The previous flush may have encoded the lone surrogate as a replacement character.
      this.generation += 1;
      previous.data += text[0];
      previous.byteLength += 1;
      this.byteLength += 1;
      this.lastCodeUnit = firstCode;
      offset = 1;
      this.trim();
    }

    while (offset < text.length) {
      let end = Math.min(offset + MAX_HISTORY_CHUNK_LENGTH, text.length);
      const before = text.charCodeAt(end - 1);
      const after = text.charCodeAt(end);
      if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
        end -= 1;
      }
      const data = text.slice(offset, end);
      // Detach small chunks from large input strings so evicted prefixes can be collected.
      this.appendChunk(
        text.length > MAX_HISTORY_CHUNK_LENGTH
          ? Buffer.from(data, "utf16le").toString("utf16le")
          : data,
      );
      this.trim();
      offset = end;
    }
  }

  private appendChunk(data: string): void {
    const byteLength = Buffer.byteLength(data);
    const lineBreaks = countLineBreaks(data);
    const previous = this.chunks.at(-1);
    if (previous && previous.data.length + data.length <= MAX_HISTORY_CHUNK_LENGTH) {
      previous.data += data;
      previous.byteLength += byteLength;
      previous.lineBreaks += lineBreaks;
    } else {
      this.chunks.push({ data, byteLength, lineBreaks });
    }
    this.byteLength += byteLength;
    this.lineBreaks += lineBreaks;
    this.lastCodeUnit = data.charCodeAt(data.length - 1);
    this.cachedValue = null;
  }

  private discardChunk(): void {
    const first = this.chunks[this.start]!;
    this.sequenceState = terminalSequenceStateAfter(this.sequenceState, first.data);
    this.byteLength -= first.byteLength;
    this.lineBreaks -= first.lineBreaks;
    this.chunks[this.start++] = undefined;
  }

  private trimChunk(offset: number, byteLength: number, lineBreaks: number): void {
    const first = this.chunks[this.start]!;
    if (offset === first.data.length) {
      this.discardChunk();
      return;
    }
    this.sequenceState = terminalSequenceStateAfter(this.sequenceState, first.data, 0, offset);
    first.data = first.data.slice(offset);
    first.byteLength -= byteLength;
    first.lineBreaks -= lineBreaks;
    this.byteLength -= byteLength;
    this.lineBreaks -= lineBreaks;
  }

  private trim(): void {
    const trailingNewline = this.lastCodeUnit === 10;
    let linesToDrop = this.lineBreaks + (trailingNewline ? 0 : 1) - this.maxLines;
    while (linesToDrop > 0) {
      const first = this.chunks[this.start]!;
      if (first.lineBreaks < linesToDrop) {
        linesToDrop -= first.lineBreaks;
        this.discardChunk();
        continue;
      }
      let offset = 0;
      for (let line = 0; line < linesToDrop; line += 1) {
        offset = first.data.indexOf("\n", offset) + 1;
      }
      this.trimChunk(offset, Buffer.byteLength(first.data.slice(0, offset)), linesToDrop);
      linesToDrop = 0;
    }

    while (this.byteLength > this.maxBytes) {
      const first = this.chunks[this.start]!;
      const bytesToDrop = this.byteLength - this.maxBytes;
      if (first.byteLength <= bytesToDrop) {
        this.discardChunk();
        continue;
      }
      if (first.byteLength === first.data.length && first.lineBreaks === 0) {
        this.trimChunk(bytesToDrop, bytesToDrop, 0);
        continue;
      }
      let offset = 0;
      let bytes = 0;
      let lineBreaks = 0;
      while (bytes < bytesToDrop) {
        const codePoint = first.data.codePointAt(offset)!;
        bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
        offset += codePoint <= 0xffff ? 1 : 2;
        if (codePoint === 10) lineBreaks += 1;
      }
      this.trimChunk(offset, bytes, lineBreaks);
    }
    // A cut inside a control sequence would replay the rest of it as text.
    while (this.sequenceState !== TERMINAL_SEQUENCE_GROUND && this.start < this.chunks.length) {
      const first = this.chunks[this.start]!;
      const dropped = first.data.slice(0, terminalSequenceEnd(this.sequenceState, first.data));
      this.trimChunk(dropped.length, Buffer.byteLength(dropped), countLineBreaks(dropped));
    }
    if (
      this.start === this.chunks.length ||
      (this.start > 2_048 && this.start * 2 >= this.chunks.length)
    ) {
      this.chunks = this.chunks.slice(this.start);
      this.start = 0;
      if (this.chunks.length === 0) this.lastCodeUnit = undefined;
    }
  }

  clear(): void {
    this.generation += 1;
    this.appendedLength = 0;
    this.chunks = [];
    this.start = 0;
    this.byteLength = 0;
    this.lineBreaks = 0;
    this.lastCodeUnit = undefined;
    this.sequenceState = TERMINAL_SEQUENCE_GROUND;
    this.cachedValue = "";
  }

  persistenceUpdate(previous?: TerminalHistoryPersistenceCursor) {
    const offset = this.appendedLength;
    let data: string | undefined;
    if (previous?.generation === this.generation) {
      let remaining = offset - previous.offset;
      const tail: string[] = [];
      for (let index = this.chunks.length - 1; remaining > 0 && index >= this.start; index -= 1) {
        const chunk = this.chunks[index]!.data;
        const suffix = chunk.slice(Math.max(0, chunk.length - remaining));
        tail.push(suffix);
        remaining -= suffix.length;
      }
      if (remaining === 0) data = tail.toReversed().join("");
    }
    // Keep the on-disk log bounded while amortizing compaction across new output.
    // Readers already cap the plain-text tail by bytes and lines.
    const append =
      data !== undefined &&
      previous !== undefined &&
      previous.fileBytes + Buffer.byteLength(data) <= this.maxBytes * 2;
    const output = append && data !== undefined ? data : this.value();
    return {
      data: output,
      append,
      cursor: {
        generation: this.generation,
        offset,
        fileBytes: (append ? previous.fileBytes : 0) + Buffer.byteLength(output),
      },
    };
  }

  retainedBytes(): number {
    return this.byteLength;
  }

  value(): string {
    if (this.cachedValue !== null) return this.cachedValue;
    this.cachedValue = this.chunks
      .slice(this.start)
      .map((chunk) => chunk!.data)
      .join("");
    return this.cachedValue;
  }
}

// Pop beyond Ghostty's eight-entry Kitty stacks on both screens before clearing
// flags. A 1049 round trip preserves the main cursor, text, and scrollback.
const INHERITED_INPUT_RESET =
  "\u001b[?1049h\u001b[<100u\u001b[=0;1u\u001b[?1049l" +
  "\u001b[?1;9;66;67;1000;1002;1003;1004;1005;1006;1015;2004l" +
  "\u001b[?25;1035;1036h\u001b[<100u\u001b[=0;1u\u001b[>4m";

export function neutralizeInheritedHistory(
  history: string,
  maxLines: number,
  maxBytes: number,
): string {
  // Scan exactly the cold replay window, reserving the entire longest reset so
  // neither the server nor the client can trim away the entry after we choose its exit.
  const resetBytes = history.includes("\u001b")
    ? Buffer.byteLength(INHERITED_INPUT_RESET + "\u001b7\u001b[?1049l")
    : 0;
  history = new BoundedTerminalHistory(
    // The suffix occupies the empty line after a trailing newline, too.
    resetBytes > 0 && history.endsWith("\n") ? maxLines - 1 : maxLines,
    history,
    Math.max(0, maxBytes - resetBytes),
  ).value();
  if (!history.includes("\u001b")) return history;
  // An unconditional 1049 reset restores a stale saved cursor on the main
  // screen. The exit must match the inherited screen's cursor-save behavior.
  let alternateScreen: number | undefined;
  for (const match of history.matchAll(/\u001b(?:\[\?([0-9;]+)([hl])|(c))/gu)) {
    if (match[3]) alternateScreen = undefined;
    for (const parameter of (match[1] ?? "").split(";")) {
      const mode = Number(parameter);
      if (mode === 47 || mode === 1047 || mode === 1049) {
        alternateScreen = match[2] === "h" ? (alternateScreen ?? mode) : undefined;
      }
    }
  }
  // A client may trim away the entry, leaving us on main: save its current
  // cursor before exiting. On alternate this saves only the alternate cursor.
  const leaveAlternateScreen =
    alternateScreen === undefined ? "" : `\u001b7\u001b[?${alternateScreen}l`;
  return history + leaveAlternateScreen + INHERITED_INPUT_RESET;
}

function isCsiFinalByte(codePoint: number): boolean {
  return codePoint >= 0x40 && codePoint <= 0x7e;
}

function isControlSequenceCancel(codePoint: number): boolean {
  return codePoint === 0x18 || codePoint === 0x1a;
}

function shouldStripCsiSequence(body: string, finalByte: string): boolean {
  if (finalByte === "n") {
    return true;
  }
  if (finalByte === "R" && /^[0-9;?]*$/.test(body)) {
    return true;
  }
  if (finalByte === "c" && /^[>=0-9;?]*$/.test(body)) {
    return true;
  }
  // Strip DECRQM/DECRPM query traffic to prevent echoed replies during replay; $ guards preserve setters.
  if ((finalByte === "p" || finalByte === "y") && /^[0-9;?]*\$$/.test(body)) {
    return true;
  }
  // XTVERSION query (>q). DECSCUSR (space-intermediate q) stays.
  if (finalByte === "q" && /^>[0-9;]*$/.test(body)) {
    return true;
  }
  // Kitty keyboard protocol query/reply (?u). Restore-cursor (bare u) stays.
  if (finalByte === "u" && body.startsWith("?")) {
    return true;
  }
  return false;
}

// Strip DECRQSS/XTGETTCAP query traffic; replaying queries triggers fresh replies without visual value.
function shouldStripDcsSequence(content: string): boolean {
  return /^[01]?[$+][qr]/.test(content);
}

function shouldStripOscSequence(content: string): boolean {
  return /^(10|11|12);(?:\?|rgb:)/.test(content);
}

// An OSC 4 whose every colour is "?" reports palette entries and sets none. Ghostty skips C0
// controls inside an OSC, runs one that CAN or SUB ends, and reads the pairs past empty fields.
function isOscPaletteQuery(content: string): boolean {
  if (!/^[\0-\x1f]*4/.test(content) || !content.includes("?")) return false;
  const [code, ...pairs] = content
    .replace(/[\0-\x1f]+/g, "")
    .split(";")
    .filter((field) => field !== "");
  return (
    code === "4" && pairs.length > 1 && pairs.every((field, at) => at % 2 === 0 || field === "?")
  );
}

function stripStringTerminator(value: string): string {
  if (value.endsWith("\u001b\\")) {
    return value.slice(0, -2);
  }
  const lastCharacter = value.at(-1);
  if (lastCharacter === "\u0007" || lastCharacter === "\u009c") {
    return value.slice(0, -1);
  }
  return value;
}

interface C1Effect {
  /** ESC form of the sequence the code point starts, or "" when it returns to ground. */
  readonly next: string;
  /** Its 0x9A byte ran DECID, which replies with device attributes. */
  readonly query: boolean;
  /** What replays its visible effect from ground. */
  readonly safe: string;
}

// Outside ground and OSC, libghostty parses a code point's UTF-8 bytes one at a time: 0x80-0x9F
// act as C1 controls, the rest are dropped. Bytes left over after a return to ground print U+FFFD.
function c1Effect(codePoint: number): C1Effect | undefined {
  // A lone surrogate is encoded as U+FFFD, whose bytes are all dropped.
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return undefined;
  let next: string | undefined;
  let query = false;
  let safe = "";
  for (let shift = codePoint > 0xffff ? 12 : codePoint > 0x7ff ? 6 : 0; shift >= 0; shift -= 6) {
    const byte = 0x80 | ((codePoint >> shift) & 0x3f);
    if (next === "") {
      safe += "\ufffd";
    } else if (next?.startsWith("\u001b]")) {
      next += "\ufffd";
    } else if (byte === 0x9b) {
      next = "\u001b[";
    } else if (byte === 0x9d) {
      next = "\u001b]";
    } else if (byte === 0x90) {
      next = "\u001bP";
    } else if (byte === 0x98 || byte === 0x9e || byte === 0x9f) {
      next = "\u001b_";
    } else if (byte < 0xa0) {
      next = "";
      query = byte === 0x9a;
      // Any other C1 control but ST runs as ESC plus the byte less 0x40.
      safe = query || byte === 0x9c ? "" : `\u001b${String.fromCharCode(byte - 0x40)}`;
    }
  }
  return next === undefined ? undefined : { next, query, safe };
}

// BEL ends only OSC; inside DCS, PM and APC it is payload. Non-ASCII is the reverse: libghostty
// keeps it inside OSC, while a C1 byte in it ends the other strings.
function findStringEnd(
  input: string,
  start: number,
  isOsc: boolean,
): { end: number; c1?: { effect: C1Effect; index: number } } | null {
  for (let index = start; index < input.length; index += 1) {
    const codePoint = input.charCodeAt(index);
    if ((isOsc && codePoint === 0x07) || isControlSequenceCancel(codePoint)) {
      return { end: index + 1 };
    }
    // Like xterm.js, an ESC that does not start ST ends the string and begins the next sequence.
    if (codePoint === 0x1b) {
      if (index + 1 >= input.length) return null;
      return { end: input.charCodeAt(index + 1) === 0x5c ? index + 2 : index };
    }
    if (codePoint >= 0x80 && !isOsc) {
      const fullCodePoint = input.codePointAt(index) ?? codePoint;
      const end = index + (fullCodePoint > 0xffff ? 2 : 1);
      const effect = c1Effect(fullCodePoint);
      if (effect) return { end, c1: { effect, index } };
      index = end - 1;
    }
  }
  return null;
}

function isEscapeIntermediateByte(codePoint: number): boolean {
  return codePoint >= 0x20 && codePoint <= 0x2f;
}

function isEscapeFinalByte(codePoint: number): boolean {
  return codePoint >= 0x30 && codePoint <= 0x7e;
}

function findEscapeSequenceEndIndex(input: string, start: number): number | null {
  let cursor = start;
  while (cursor < input.length && isEscapeIntermediateByte(input.charCodeAt(cursor))) {
    cursor += 1;
  }
  if (cursor >= input.length) {
    return null;
  }
  // A second ESC restarts the sequence, so leave it for the next pass.
  if (input.charCodeAt(cursor) === 0x1b) {
    return cursor;
  }
  return isEscapeFinalByte(input.charCodeAt(cursor)) ? cursor + 1 : start + 1;
}

// libghostty prints UTF-8 C1 code points (U+0080-U+009F) as text, so only ESC starts a sequence.
const HISTORY_SEQUENCE_START = /\u001b/;
const NEXT_HISTORY_SEQUENCE_START = new RegExp(HISTORY_SEQUENCE_START.source, "g");

export function sanitizeTerminalHistoryChunk(
  pendingControlSequence: string,
  data: string,
): { visibleText: string; pendingControlSequence: string } {
  if (pendingControlSequence.length === 0 && !HISTORY_SEQUENCE_START.test(data)) {
    return { visibleText: data, pendingControlSequence: "" };
  }

  const input = `${pendingControlSequence}${data}`;
  // Only the pending prefix's final ESC can begin a terminator split across chunks.
  const pendingScanStart = Math.max(0, pendingControlSequence.length - 1);
  let visibleText = "";
  let index = 0;
  // Set when a C1 code point began the sequence at `index`: the ESC form that stands in for it.
  let c1Introducer = "";

  const append = (value: string) => {
    visibleText += value;
  };

  while (index < input.length) {
    const codePoint = input.charCodeAt(index);

    if (c1Introducer.length > 0 || codePoint === 0x1b) {
      // Empty for a sequence the input introduces itself, which starts with ESC at `index`.
      const prefix = c1Introducer;
      c1Introducer = "";
      const contentStart = prefix.length > 0 ? index : index + 2;
      const nextCodePoint = (prefix || input).charCodeAt(prefix.length > 0 ? 1 : index + 1);
      if (Number.isNaN(nextCodePoint)) {
        return { visibleText, pendingControlSequence: input.slice(index) };
      }

      if (nextCodePoint === 0x5b) {
        let cursor = contentStart;
        // Inside a CSI Ghostty executes 0x00-0x0F and ignores DEL and 0x10-0x1F, which it would
        // print in ground state. None join the parameters; only executed ones survive a strip.
        let body = "";
        let executedControls = "";
        while (cursor < input.length) {
          const cursorCodePoint = input.charCodeAt(cursor);
          const cancelled = isControlSequenceCancel(cursorCodePoint);
          if (cancelled || isCsiFinalByte(cursorCodePoint)) {
            if (cancelled || !shouldStripCsiSequence(body, input[cursor] ?? "")) {
              append(prefix + input.slice(index, cursor + 1));
            } else {
              append(executedControls);
            }
            index = cursor + 1;
            break;
          }
          if (cursorCodePoint >= 0x80) {
            const fullCodePoint = input.codePointAt(cursor) ?? cursorCodePoint;
            const end = cursor + (fullCodePoint > 0xffff ? 2 : 1);
            const c1 = c1Effect(fullCodePoint);
            if (c1) {
              // The CSI ends here undispatched, so it is kept only when the terminal is back in
              // ground with nothing to answer.
              if (c1.next.length === 0 && !c1.query) {
                append(prefix + input.slice(index, end));
              } else {
                append(executedControls + c1.safe);
              }
              c1Introducer = c1.next;
              index = end;
              break;
            }
            cursor = end;
            continue;
          }
          // An ESC abandons the CSI and starts the next sequence, which may be stripped.
          if (cursorCodePoint === 0x1b) {
            append(executedControls);
            index = cursor;
            break;
          }
          if (cursorCodePoint < 0x10) {
            executedControls += input[cursor];
          } else if (cursorCodePoint >= 0x20 && cursorCodePoint !== 0x7f) {
            body += input[cursor];
          }
          cursor += 1;
        }
        if (cursor >= input.length) {
          return { visibleText, pendingControlSequence: prefix + input.slice(index) };
        }
        continue;
      }

      if (
        nextCodePoint === 0x5d ||
        nextCodePoint === 0x50 ||
        nextCodePoint === 0x5e ||
        nextCodePoint === 0x5f
      ) {
        const stringEnd = findStringEnd(
          input,
          Math.max(contentStart, pendingScanStart),
          nextCodePoint === 0x5d,
        );
        if (stringEnd === null) {
          return { visibleText, pendingControlSequence: prefix + input.slice(index) };
        }
        const { end, c1 } = stringEnd;
        const content = stripStringTerminator(
          prefix.slice(2) + input.slice(contentStart, c1?.index ?? end),
        );
        // ST ends what the query's ESC cut short and leaves ground state, as the query does when it
        // has its own terminator. Without one, the query ends at the next ESC, which history may
        // strip, so ST would not replay the same and the query stays.
        if (
          nextCodePoint === 0x5d &&
          isOscPaletteQuery(content) &&
          /[\x07\x18\x1a]$|\x1b\\$/.test(input.slice(index, end))
        ) {
          append("\u001b\\");
          index = end;
          continue;
        }
        const strip =
          (nextCodePoint === 0x5d && shouldStripOscSequence(content)) ||
          (nextCodePoint === 0x50 && shouldStripDcsSequence(content));
        if (c1 === undefined || (!strip && c1.effect.next.length === 0 && !c1.effect.query)) {
          if (!strip) {
            append(prefix + input.slice(index, end));
          }
        } else {
          // ST stands in for a code point that cannot be replayed as it came.
          const closed = strip ? "" : `${prefix}${input.slice(index, c1.index)}\u009c`;
          append(closed + c1.effect.safe);
          c1Introducer = c1.effect.next;
        }
        index = end;
        continue;
      }

      const escapeSequenceEndIndex = findEscapeSequenceEndIndex(input, index + 1);
      if (escapeSequenceEndIndex === null) {
        return { visibleText, pendingControlSequence: input.slice(index) };
      }
      // ESC Z (DECID) is the legacy primary device attributes query.
      if (nextCodePoint !== 0x5a) {
        append(input.slice(index, escapeSequenceEndIndex));
      }
      index = escapeSequenceEndIndex;
      continue;
    }

    // One slice per printable run: every chunk of coloured output reaches this loop.
    NEXT_HISTORY_SEQUENCE_START.lastIndex = index + 1;
    const nextSequenceStart = NEXT_HISTORY_SEQUENCE_START.exec(input)?.index ?? input.length;
    append(input.slice(index, nextSequenceStart));
    index = nextSequenceStart;
  }

  return { visibleText, pendingControlSequence: c1Introducer };
}

export function legacySafeThreadId(threadId: string): string {
  return threadId.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function encodedHistoryThreadPart(threadId: string): string {
  return `terminal_${Base64Url.encode(threadId)}`;
}

export function hashId(id: string): string {
  return NodeCrypto.createHash("sha256").update(id).digest("base64url");
}

// "." is outside the base64url alphabet, so a hashed name can never collide with an encoded one.
export function hashedHistoryThreadPart(threadId: string): string {
  return `terminal_sha256.${hashId(threadId)}`;
}

export function joinHistoryFileName(threadPart: string, terminalPart: string | null): string {
  return terminalPart === null ? `${threadPart}.log` : `${threadPart}_${terminalPart}.log`;
}

export interface InactiveHistorySession {
  readonly key: string;
  readonly updatedAt: string;
  readonly retainedBytes: number;
}

/** Oldest inactive sessions past the count cap or the shared byte pool. */
export function inactiveHistoryEvictions(input: {
  readonly sessions: ReadonlyArray<InactiveHistorySession>;
  readonly maxCount: number;
  readonly poolBytes: number;
}): ReadonlyArray<string> {
  const ordered = [...input.sessions].sort(
    (left, right) =>
      left.updatedAt.localeCompare(right.updatedAt) || left.key.localeCompare(right.key),
  );
  const victims: Array<string> = [];
  let count = ordered.length;
  let bytes = ordered.reduce((sum, session) => sum + session.retainedBytes, 0);
  for (const session of ordered) {
    if (count <= input.maxCount && bytes <= input.poolBytes) break;
    victims.push(session.key);
    count -= 1;
    bytes -= session.retainedBytes;
  }
  return victims;
}
