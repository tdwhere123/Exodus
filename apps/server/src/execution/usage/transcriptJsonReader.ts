import * as Schema from "effect/Schema";

type JsonPath = ReadonlyArray<string | number | null>;
type NumberPhase = "sign" | "zero" | "int" | "dot" | "frac" | "exp_sign" | "exp_first" | "exp";

interface ContainerFrame {
  readonly kind: "object" | "array";
  phase: "start" | "key" | "colon" | "value" | "comma_or_end";
  readonly path: JsonPath;
  key: string | number | null;
  readonly selected: boolean;
  readonly container: Record<string, unknown> | unknown[] | undefined;
}

interface ReaderState {
  readonly reserve: (bytes: number) => void;
  readonly selectPath: (path: JsonPath) => boolean;
  readonly maxDepth: number;
  readonly stack: ContainerFrame[];
  rootPhase: "before_value" | "done";
  rootValue: unknown;
  malformed: boolean;
  token: "idle" | "string" | "number" | "literal";
  stringForKey: boolean;
  stringSelected: boolean;
  stringBuffer: string;
  stringEscaped: boolean;
  unicodeRemaining: number;
  unicodeCodeUnit: number;
  numberPhase: NumberPhase;
  numberSelected: boolean;
  numberBuffer: string;
  literalTarget: "true" | "false" | "null";
  literalIndex: number;
  literalSelected: boolean;
  literalValue: boolean | null;
}

export class TranscriptJsonLimitError extends Schema.TaggedError<TranscriptJsonLimitError>()(
  "TranscriptJsonLimitError",
  { message: Schema.String },
) {}

const isJsonWhitespace = (code: number) =>
  code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;

const isDigit = (code: number) => code >= 0x30 && code <= 0x39;

const hexDigitValue = (code: number): number => {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x37;
  if (code >= 0x61 && code <= 0x66) return code - 0x57;
  return -1;
};

const isTerminalNumberPhase = (phase: NumberPhase) =>
  phase === "zero" || phase === "int" || phase === "frac" || phase === "exp";

function decodeSimpleEscape(ch: string): string | null {
  switch (ch) {
    case '"':
    case "\\":
    case "/":
      return ch;
    case "b":
      return "\b";
    case "f":
      return "\f";
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    default:
      return null;
  }
}

function advanceNumberPhase(phase: NumberPhase, code: number): NumberPhase | null {
  switch (phase) {
    case "sign":
      return code === 0x30 ? "zero" : code >= 0x31 && code <= 0x39 ? "int" : null;
    case "zero":
      return code === 0x2e ? "dot" : code === 0x65 || code === 0x45 ? "exp_sign" : null;
    case "int":
      return isDigit(code)
        ? "int"
        : code === 0x2e
          ? "dot"
          : code === 0x65 || code === 0x45
            ? "exp_sign"
            : null;
    case "dot":
      return isDigit(code) ? "frac" : null;
    case "frac":
      return isDigit(code) ? "frac" : code === 0x65 || code === 0x45 ? "exp_sign" : null;
    case "exp_sign":
      return code === 0x2b || code === 0x2d ? "exp_first" : isDigit(code) ? "exp" : null;
    case "exp_first":
    case "exp":
      return isDigit(code) ? "exp" : null;
  }
}

function assignJsonProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    return;
  }
  target[key] = value;
}

function canStartValue(state: ReaderState): boolean {
  const parent = state.stack.at(-1);
  if (parent === undefined) return state.rootPhase === "before_value";
  if (parent.kind === "object") return parent.phase === "value";
  return parent.phase === "start" || parent.phase === "value";
}

function beginSelectedValue(state: ReaderState): {
  readonly path: JsonPath;
  readonly selected: boolean;
} {
  const parent = state.stack.at(-1);
  const parentSelected = parent?.selected ?? true;
  const path = parentSelected ? (parent ? [...parent.path, parent.key] : []) : [];
  const selected = parentSelected && state.selectPath(path);
  if (selected) state.reserve(64);
  return { path, selected };
}

function commitCompletedValue(state: ReaderState, selected: boolean, value: unknown): void {
  const parent = state.stack.at(-1);
  if (parent === undefined) {
    state.rootPhase = "done";
    if (selected) state.rootValue = value;
    return;
  }
  if (selected && parent.container !== undefined) {
    if (Array.isArray(parent.container)) {
      parent.container.push(value);
    } else if (typeof parent.key === "string") {
      assignJsonProperty(parent.container, parent.key, value);
    }
  }
  if (typeof parent.key === "number") parent.key += 1;
  parent.phase = "comma_or_end";
}

function stepStringEscape(state: ReaderState, ch: string, code: number): void {
  if (state.unicodeRemaining > 0) {
    const nibble = hexDigitValue(code);
    if (nibble < 0) {
      state.malformed = true;
      return;
    }
    state.unicodeCodeUnit = (state.unicodeCodeUnit << 4) | nibble;
    state.unicodeRemaining -= 1;
    if (state.unicodeRemaining === 0 && state.stringSelected) {
      state.stringBuffer += String.fromCharCode(state.unicodeCodeUnit);
    }
    return;
  }
  state.stringEscaped = false;
  if (ch === "u") {
    state.unicodeRemaining = 4;
    state.unicodeCodeUnit = 0;
    return;
  }
  const decoded = decodeSimpleEscape(ch);
  if (decoded === null) {
    state.malformed = true;
    return;
  }
  if (state.stringSelected) state.stringBuffer += decoded;
}

function stepStringChunk(state: ReaderState, chunk: string, index: number): number {
  if (state.stringEscaped || state.unicodeRemaining > 0) {
    stepStringEscape(state, chunk[index]!, chunk.charCodeAt(index));
    return index + 1;
  }
  let end = index;
  while (end < chunk.length) {
    const code = chunk.charCodeAt(end);
    if (code < 0x20 || code === 0x22 || code === 0x5c) break;
    end += 1;
  }
  if (end > index && state.stringSelected) {
    const slice = chunk.slice(index, end);
    state.reserve(slice.length * 2);
    state.stringBuffer += slice;
  }
  if (end >= chunk.length) return end;
  const code = chunk.charCodeAt(end);
  if (code < 0x20) {
    state.malformed = true;
    return end + 1;
  }
  if (code === 0x5c) {
    state.stringEscaped = true;
    if (state.stringSelected) state.reserve(2);
    return end + 1;
  }
  const value = state.stringSelected ? state.stringBuffer : "";
  state.stringBuffer = "";
  state.token = "idle";
  if (state.stringForKey) {
    const parent = state.stack.at(-1)!;
    parent.key = value;
    parent.phase = "colon";
  } else {
    commitCompletedValue(state, state.stringSelected, value);
  }
  return end + 1;
}

function stepNumberChunk(
  state: ReaderState,
  chunk: string,
  index: number,
): { readonly index: number; readonly reprocess: boolean } {
  let end = index;
  while (end < chunk.length) {
    const next = advanceNumberPhase(state.numberPhase, chunk.charCodeAt(end));
    if (next === null) break;
    state.numberPhase = next;
    end += 1;
  }
  if (end > index && state.numberSelected) {
    const slice = chunk.slice(index, end);
    state.reserve(slice.length * 2);
    state.numberBuffer += slice;
  }
  if (end >= chunk.length) return { index: end, reprocess: false };
  if (!isTerminalNumberPhase(state.numberPhase)) {
    state.malformed = true;
    return { index: end + 1, reprocess: false };
  }
  const value = state.numberSelected ? Number(state.numberBuffer) : 0;
  state.numberBuffer = "";
  state.token = "idle";
  commitCompletedValue(state, state.numberSelected, value);
  return { index: end, reprocess: true };
}

function stepLiteralChunk(state: ReaderState, chunk: string, index: number): number {
  let cursor = index;
  while (cursor < chunk.length && state.literalIndex < state.literalTarget.length) {
    if (chunk[cursor] !== state.literalTarget[state.literalIndex]) {
      state.malformed = true;
      return cursor + 1;
    }
    state.literalIndex += 1;
    cursor += 1;
  }
  if (state.literalIndex === state.literalTarget.length) {
    state.token = "idle";
    commitCompletedValue(state, state.literalSelected, state.literalValue);
  }
  return cursor;
}

function startContainer(state: ReaderState, kind: "object" | "array"): void {
  if (!canStartValue(state)) {
    state.malformed = true;
    return;
  }
  const { path, selected } = beginSelectedValue(state);
  if (state.stack.length >= state.maxDepth) {
    throw new TranscriptJsonLimitError({
      message: "Transcript JSON nesting exceeds the depth limit",
    });
  }
  state.stack.push({
    kind,
    phase: "start",
    path,
    key: kind === "array" ? 0 : null,
    selected,
    container: selected ? (kind === "array" ? [] : {}) : undefined,
  });
}

function closeContainer(state: ReaderState, kind: "object" | "array"): void {
  const frame = state.stack.at(-1);
  if (frame?.kind !== kind || (frame.phase !== "start" && frame.phase !== "comma_or_end")) {
    state.malformed = true;
    return;
  }
  state.stack.pop();
  commitCompletedValue(state, frame.selected, frame.container);
}

function startStringToken(state: ReaderState): void {
  const parent = state.stack.at(-1);
  if (parent?.kind === "object" && (parent.phase === "start" || parent.phase === "key")) {
    if (parent.selected) state.reserve(64);
    state.token = "string";
    state.stringForKey = true;
    state.stringSelected = parent.selected;
    state.stringBuffer = "";
    state.stringEscaped = false;
    state.unicodeRemaining = 0;
    return;
  }
  if (!canStartValue(state)) {
    state.malformed = true;
    return;
  }
  const { selected } = beginSelectedValue(state);
  state.token = "string";
  state.stringForKey = false;
  state.stringSelected = selected;
  state.stringBuffer = "";
  state.stringEscaped = false;
  state.unicodeRemaining = 0;
}

function startLiteralToken(
  state: ReaderState,
  target: "true" | "false" | "null",
  value: boolean | null,
): void {
  if (!canStartValue(state)) {
    state.malformed = true;
    return;
  }
  const { selected } = beginSelectedValue(state);
  state.token = "literal";
  state.literalTarget = target;
  state.literalIndex = 1;
  state.literalSelected = selected;
  state.literalValue = value;
}

function stepIdleChar(state: ReaderState, ch: string, code: number): void {
  if (isJsonWhitespace(code)) return;
  if (ch === "{") return startContainer(state, "object");
  if (ch === "[") return startContainer(state, "array");
  if (ch === "}") return closeContainer(state, "object");
  if (ch === "]") return closeContainer(state, "array");
  if (ch === ":") {
    const frame = state.stack.at(-1);
    if (frame?.kind === "object" && frame.phase === "colon") frame.phase = "value";
    else state.malformed = true;
    return;
  }
  if (ch === ",") {
    const frame = state.stack.at(-1);
    if (frame?.phase === "comma_or_end") frame.phase = frame.kind === "object" ? "key" : "value";
    else state.malformed = true;
    return;
  }
  if (ch === '"') return startStringToken(state);
  if (ch === "-" || isDigit(code)) {
    if (!canStartValue(state)) {
      state.malformed = true;
      return;
    }
    const { selected } = beginSelectedValue(state);
    state.token = "number";
    state.numberSelected = selected;
    state.numberBuffer = selected ? ch : "";
    state.numberPhase = ch === "-" ? "sign" : ch === "0" ? "zero" : "int";
    return;
  }
  if (ch === "t") return startLiteralToken(state, "true", true);
  if (ch === "f") return startLiteralToken(state, "false", false);
  if (ch === "n") return startLiteralToken(state, "null", null);
  state.malformed = true;
}

function consumeChunk(state: ReaderState, chunk: string): void {
  let index = 0;
  while (index < chunk.length && !state.malformed) {
    if (state.token === "string") {
      index = stepStringChunk(state, chunk, index);
    } else if (state.token === "number") {
      const next = stepNumberChunk(state, chunk, index);
      index = next.index;
      if (next.reprocess && index < chunk.length && !state.malformed) {
        stepIdleChar(state, chunk[index]!, chunk.charCodeAt(index));
        index += 1;
      }
    } else if (state.token === "literal") {
      index = stepLiteralChunk(state, chunk, index);
    } else {
      stepIdleChar(state, chunk[index]!, chunk.charCodeAt(index));
      index += 1;
    }
  }
}

export function createTranscriptJsonReader(
  reserve: (bytes: number) => void,
  selectPath: (path: JsonPath) => boolean,
  options?: { readonly maxDepth?: number },
) {
  const state: ReaderState = {
    reserve,
    selectPath,
    maxDepth: options?.maxDepth ?? 128,
    stack: [],
    rootPhase: "before_value",
    rootValue: undefined,
    malformed: false,
    token: "idle",
    stringForKey: false,
    stringSelected: false,
    stringBuffer: "",
    stringEscaped: false,
    unicodeRemaining: 0,
    unicodeCodeUnit: 0,
    numberPhase: "zero",
    numberSelected: false,
    numberBuffer: "",
    literalTarget: "null",
    literalIndex: 0,
    literalSelected: false,
    literalValue: null,
  };
  return {
    write: (chunk: string) => consumeChunk(state, chunk),
    finish: (): unknown => {
      if (state.malformed) return undefined;
      if (state.token === "number" && isTerminalNumberPhase(state.numberPhase)) {
        const value = state.numberSelected ? Number(state.numberBuffer) : 0;
        state.numberBuffer = "";
        state.token = "idle";
        commitCompletedValue(state, state.numberSelected, value);
      } else if (state.token !== "idle") {
        return undefined;
      }
      if (state.stack.length !== 0 || state.rootPhase !== "done") return undefined;
      return state.rootValue;
    },
  };
}
