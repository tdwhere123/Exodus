import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const utf8LossyDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

export interface CollectedUint8StreamText {
  readonly text: string;
  readonly truncated: boolean;
  readonly bytes: number;
  readonly invalidUtf8: boolean;
}

export const decodeUtf8 = (
  bytes: Uint8Array,
): Pick<CollectedUint8StreamText, "text" | "invalidUtf8"> => {
  try {
    return {
      text: utf8FatalDecoder.decode(bytes),
      invalidUtf8: false,
    };
  } catch {
    return {
      text: utf8LossyDecoder.decode(bytes),
      invalidUtf8: true,
    };
  }
};

const concatUint8Chunks = (chunks: ReadonlyArray<Uint8Array>, bytes: number): Uint8Array => {
  if (bytes === 0) return new Uint8Array(0);
  const first = chunks[0];
  if (chunks.length === 1 && first !== undefined && first.byteLength === bytes) {
    return first;
  }
  const combined = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
};

interface CollectState {
  chunks: Uint8Array[];
  readonly bytes: number;
  readonly truncated: boolean;
}

interface CollectUint8StreamInput<E> {
  readonly stream: Stream.Stream<Uint8Array, E>;
  readonly maxBytes?: number | undefined;
}

export const collectUint8StreamChunks = <E>(input: CollectUint8StreamInput<E>) => {
  const maxBytes = input.maxBytes ?? Number.POSITIVE_INFINITY;

  return input.stream.pipe(
    Stream.runFold(
      (): CollectState => ({
        chunks: [],
        bytes: 0,
        truncated: false,
      }),
      (state, chunk): CollectState => {
        // Keep draining after truncation; killing a child on Windows can invoke expensive taskkill.
        if (state.truncated) {
          return state;
        }

        const remainingBytes = maxBytes - state.bytes;
        if (remainingBytes <= 0) {
          return {
            ...state,
            truncated: true,
          };
        }

        const nextChunk =
          chunk.byteLength > remainingBytes ? chunk.slice(0, remainingBytes) : chunk;
        state.chunks.push(nextChunk);
        const bytes = state.bytes + nextChunk.byteLength;
        const truncated = chunk.byteLength > remainingBytes;

        return {
          chunks: state.chunks,
          bytes,
          truncated,
        };
      },
    ),
  );
};

export const collectUint8StreamText = <E>(
  input: CollectUint8StreamInput<E> & { readonly truncatedMarker?: string | null | undefined },
): Effect.Effect<CollectedUint8StreamText, E> =>
  collectUint8StreamChunks(input).pipe(
    Effect.map(({ chunks, bytes, truncated }) => {
      const decoded = decodeUtf8(concatUint8Chunks(chunks, bytes));
      const marker = input.truncatedMarker ?? "";
      return {
        text: truncated ? decoded.text + marker : decoded.text,
        bytes,
        truncated,
        invalidUtf8: decoded.invalidUtf8,
      };
    }),
  );
