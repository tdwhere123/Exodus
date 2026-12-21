// @effect-diagnostics nodeBuiltinImport:off -- isolated CLI worker; no server runtime is loaded here.
import * as NodeUtil from "node:util";
import { characterEntities } from "character-entities";

// @effect-diagnostics-next-line extendsNativeError:off - this worker loads no Effect runtime; Truncation is a local throw sentinel.
export class Truncation extends Error {}

const NOTEBOOK_CELL_TYPES = ["code", "markdown", "raw"];

function* notebookLines(value: unknown): Generator<string, void> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value))
    for (const line of value) {
      if (typeof line === "string") yield line;
    }
}

function notebookOutputText(value: unknown): string {
  // Notebook fragments can split a terminal escape sequence.
  return NodeUtil.stripVTControlCharacters([...notebookLines(value)].join(""));
}

function* notebookOutput(output: unknown): Generator<string, void> {
  if (!output || typeof output !== "object") return;
  if ("text" in output) yield notebookOutputText(output.text);
  else if (
    "data" in output &&
    output.data &&
    typeof output.data === "object" &&
    "text/plain" in output.data
  )
    yield notebookOutputText(output.data["text/plain"]);
  else if ("output_type" in output && output.output_type === "error") {
    if ("ename" in output) yield* notebookLines(output.ename);
    if ("evalue" in output) {
      yield ": ";
      yield* notebookLines(output.evalue);
    }
    yield "\n";
    if ("traceback" in output)
      for (const line of notebookLines(output.traceback)) {
        yield NodeUtil.stripVTControlCharacters(line);
        yield "\n";
      }
  }
  yield "\n";
}

export function* notebook(source: string): Generator<string, void> {
  const book: unknown = JSON.parse(source);
  if (!book || typeof book !== "object" || !("cells" in book) || !Array.isArray(book.cells))
    throw new Error("Invalid notebook");
  for (const [index, cell] of book.cells.entries()) {
    if (index >= 10_000) throw new Truncation("Notebook cell limit");
    if (!cell || typeof cell !== "object") continue;
    const cellType = "cell_type" in cell ? cell.cell_type : undefined;
    const kind = NOTEBOOK_CELL_TYPES.find((type) => type === cellType) ?? "markdown";
    yield `## Cell ${index + 1} (${kind})\n`;
    if ("source" in cell) yield* notebookLines(cell.source);
    if ("outputs" in cell && Array.isArray(cell.outputs)) {
      yield "\nOutput:\n";
      for (const output of cell.outputs) yield* notebookOutput(output);
    }
    yield "\n\n";
  }
}

// Per-byte decoding only supports the single-byte \fcharset values.
const FONT_CODE_PAGES = new Map([
  [77, "macintosh"],
  [161, "windows-1253"],
  [162, "windows-1254"],
  [163, "windows-1258"],
  [177, "windows-1255"],
  [178, "windows-1256"],
  [186, "windows-1257"],
  [204, "windows-1251"],
  [222, "windows-874"],
  [238, "windows-1250"],
]);

const RTF_SKIP_CONTROLS = new Set([
  "fonttbl",
  "colortbl",
  "stylesheet",
  "info",
  "pict",
  "object",
  "fldinst",
  "header",
  "headerf",
  "headerl",
  "headerr",
  "footer",
  "footerf",
  "footerl",
  "footerr",
]);

const RTF_LINE_CONTROLS = new Set(["par", "line", "sect", "page", "column"]);

const RTF_SYMBOLS = new Map([
  ["endash", "–"],
  ["emdash", characterEntities.mdash],
  ["enspace", "\u2002"],
  ["emspace", "\u2003"],
  ["qmspace", "\u2005"],
  ["lquote", "‘"],
  ["rquote", "’"],
  ["ldblquote", "“"],
  ["rdblquote", "”"],
  ["bullet", "•"],
  ["zwj", "\u200d"],
  ["zwnj", "\u200c"],
  ["ltrmark", "\u200e"],
  ["rtlmark", "\u200f"],
  ["~", "\u00a0"],
  ["_", "\u2011"],
  ["-", ""],
]);

interface RtfState {
  skip: boolean;
  deleted: boolean;
  uc: number;
  font: number;
  fontTable: boolean;
  decoder: InstanceType<typeof TextDecoder>;
}

interface RtfContext {
  state: RtfState;
  readonly fonts: Map<number, InstanceType<typeof TextDecoder>>;
  defaultFont: number;
  fallback: number;
}

function rtfControlWordOutput(
  context: RtfContext,
  control: string,
  value: number,
): string | undefined {
  const { state, fonts } = context;
  const hidden = state.skip || state.deleted;
  if (RTF_SKIP_CONTROLS.has(control)) state.skip = true;
  if (control === "fonttbl") state.fontTable = true;
  else if (control === "deff") state.font = context.defaultFont = value;
  else if (control === "f") {
    state.font = value;
    if (state.fontTable) fonts.delete(value);
  } else if (control === "fcharset" && state.fontTable) {
    const codePage = FONT_CODE_PAGES.get(value);
    if (codePage) fonts.set(state.font, new TextDecoder(codePage));
  }
  if (control === "deleted") state.deleted = value !== 0;
  else if (control === "plain") {
    state.deleted = false;
    state.font = context.defaultFont;
  }
  if (control === "mac" || (control === "ansicpg" && value === 10000))
    state.decoder = new TextDecoder("macintosh");
  else if (control === "ansicpg") {
    // Per-byte decoding only supports single-byte Windows code pages.
    if (value !== 874 && (value < 1250 || value > 1258))
      throw new Error("Unsupported RTF code page");
    state.decoder = new TextDecoder(`windows-${value}`, { fatal: true });
  } else if (control === "uc") {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid RTF fallback count");
    state.uc = value;
  } else if (control === "u") {
    context.fallback = state.uc;
    return hidden ? undefined : String.fromCharCode(value < 0 ? value + 65536 : value);
  } else if (!hidden && RTF_LINE_CONTROLS.has(control)) return "\n";
  else if (!hidden && control === "tab") return "\t";
  // Table structure survives tracked deletions; only the deleted cell text is dropped.
  else if (!state.skip && control === "row") return "\n";
  else if (!state.skip && control === "cell") return "\t";
  else if (!hidden && RTF_SYMBOLS.has(control)) return RTF_SYMBOLS.get(control);
  return undefined;
}

function stepRtfEscape(
  source: string,
  index: number,
  context: RtfContext,
): { nextIndex: number; text?: string | undefined } {
  const { state, fonts } = context;
  const hidden = state.skip || state.deleted;
  const decoder = () => fonts.get(state.font) ?? state.decoder;
  const rest = source.slice(index + 1, index + 80);
  const hex = /^'([0-9a-f]{2})/i.exec(rest);
  const word = /^([a-z]+)(-?\d+)? ?/i.exec(rest);
  if (hex) {
    const nextIndex = index + 3;
    if (context.fallback) {
      context.fallback--;
      return { nextIndex };
    }
    return {
      nextIndex,
      text: hidden ? undefined : decoder().decode(Uint8Array.of(Number.parseInt(hex[1]!, 16))),
    };
  }
  if (word) {
    let nextIndex = index + word[0].length;
    const control = word[1]!;
    const value = Number(word[2]);
    if (control === "bin") {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid RTF binary length");
      nextIndex += value;
    }
    if (context.fallback) {
      context.fallback--;
      return { nextIndex };
    }
    return { nextIndex, text: rtfControlWordOutput(context, control, value) };
  }
  const nextIndex = index + 1;
  if (context.fallback) {
    context.fallback--;
    return { nextIndex };
  }
  const escaped = rest[0];
  if (escaped === "*") state.skip = true;
  // A backslash before a line break is \par; TextEdit ends paragraphs this way.
  else if (!hidden && (escaped === "\n" || escaped === "\r")) return { nextIndex, text: "\n" };
  else if (!hidden && (escaped === "\\" || escaped === "{" || escaped === "}"))
    return { nextIndex, text: escaped };
  else if (!hidden && escaped !== undefined && RTF_SYMBOLS.has(escaped))
    return { nextIndex, text: RTF_SYMBOLS.get(escaped) };
  return { nextIndex };
}

export function* rtf(source: string): Generator<string, void> {
  if (!source.startsWith("{\\rtf")) throw new Error("Invalid RTF document");
  const context: RtfContext = {
    state: {
      skip: false,
      deleted: false,
      uc: 1,
      font: 0,
      fontTable: false,
      decoder: new TextDecoder("windows-1252"),
    },
    // A font's \fcharset, not the document code page, encodes the bytes written in that font.
    fonts: new Map<number, InstanceType<typeof TextDecoder>>(),
    defaultFont: 0,
    fallback: 0,
  };
  const stack: Array<RtfState> = [];
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (char === "{" || char === "}") context.fallback = 0;
    if (char === "{") {
      stack.push({ ...context.state });
      if (stack.length > 128) throw new Truncation("RTF depth limit");
    } else if (char === "}") {
      context.state = stack.pop() ?? context.state;
    } else if (char === "\\") {
      const step = stepRtfEscape(source, i, context);
      i = step.nextIndex;
      if (step.text !== undefined) yield step.text;
    } else if (char !== "\n" && char !== "\r") {
      if (context.fallback) context.fallback--;
      else if (!context.state.skip && !context.state.deleted) {
        const decoder = context.fonts.get(context.state.font) ?? context.state.decoder;
        yield char.charCodeAt(0) < 128 ? char : decoder.decode(Uint8Array.of(char.charCodeAt(0)));
      }
    }
  }
}
