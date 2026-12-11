import { describe, expect, it } from "@effect/vitest";

import {
  createTranscriptJsonReader,
  TranscriptJsonLimitError,
} from "../../../src/execution/usage/transcriptJsonReader.ts";

function read(
  json: string,
  size: number,
  select: (path: ReadonlyArray<string | number | null>) => boolean = () => true,
) {
  const reader = createTranscriptJsonReader(() => {}, select);
  for (let offset = 0; offset < json.length; offset += size)
    reader.write(json.slice(offset, offset + size));
  return reader.finish();
}

describe("transcript JSON projection", () => {
  it.each([1, 2, 7, 64, 1024])("matches JSON.parse across %i-character boundaries", (size) => {
    for (const text of [
      '{"a":1,"a":2,"b":"before","b":"after"}',
      '{"a":{"x":1},"a":{"y":2},"b":[],"c":{}}',
      '{"a":[null,true,false,1,-2.3e4,"😀\\u0061\\\\\\\"",{},[],[1,2]]}',
      '{"a":"s","a":null,"b":null,"b":"s","c":0,"c":false}',
      '{"__proto__":{"polluted":true},"constructor":1,"__proto__":2}',
    ])
      expect(read(text, size)).toEqual(JSON.parse(text));
  });

  it("projects siblings and array elements without merging repeated parent objects", () => {
    const text =
      '{"message":{"usage":{"input":100},"content":"large"},"message":{"usage":{"output":5},"content":[1,2]},"rows":[{"keep":1,"drop":2},{"keep":3}],"drop":{"keep":4}}';
    const projected = read(text, 1, (path) => {
      if (path[0] === "drop") return false;
      return !path.includes("content") && !path.includes("drop");
    });
    expect(projected).toEqual({
      message: { usage: { output: 5 } },
      rows: [{ keep: 1 }, { keep: 3 }],
    });
  });

  it.each([
    '{"a":',
    '{"a":1} trailing',
    '{"a":1}{"a":2}',
    '{"a":"bad\\x"}',
    '{"a":[1,]}',
    '{"a":01}',
    '{"a":1.}',
    '{"a":-}',
    '{"a":1e+}',
    '{"a":[}]',
    '{"a":"line\nbreak"}',
    '{"a":"\\u123"}',
  ])("rejects malformed input %s", (text) => {
    expect(read(text, 1)).toBeUndefined();
  });

  it("ignores allocation budget inside unselected huge subtrees while enforcing depth limit", () => {
    let reserved = 0;
    const reader = createTranscriptJsonReader(
      (bytes) => {
        reserved += bytes;
        if (reserved > 512) throw new TranscriptJsonLimitError({ message: "budget" });
      },
      (path) => path[0] !== "drop",
    );
    const payload = `{"keep":42,"drop":{"bigKey":"${"x".repeat(10_000)}","nested":[1,2,3]}}`;
    for (let i = 0; i < payload.length; i += 7) reader.write(payload.slice(i, i + 7));
    expect(reader.finish()).toEqual({ keep: 42 });
  });

  it("retains the import allocation and depth limits", () => {
    const limited = createTranscriptJsonReader(
      () => {
        throw new TranscriptJsonLimitError({ message: "budget" });
      },
      () => true,
    );
    expect(() => limited.write('{"a":1}')).toThrow(TranscriptJsonLimitError);
    expect(() => read("[".repeat(129) + "0" + "]".repeat(129), 10)).toThrow(
      TranscriptJsonLimitError,
    );
  });
});
