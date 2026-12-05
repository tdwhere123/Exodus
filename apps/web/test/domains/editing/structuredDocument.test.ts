import { describe, expect, it } from "vite-plus/test";

import {
  formatDelimited,
  formatJsonText,
  jsonError,
  parseDelimited,
  replaceJsonValue,
  replaceTableCell,
  structuredSaveBlock,
  tableColumnWarning,
} from "~/domains/editing/structuredDocument";

describe("delimited tables", () => {
  it("keeps quoted commas, escaped quotes, and a trailing newline", () => {
    const source = 'name,note\nAda,"hello, ""world"""\n';
    const parsed = parseDelimited(source, ",");
    expect(parsed.error).toBeNull();
    expect(parsed.rows).toEqual([
      ["name", "note"],
      ["Ada", 'hello, "world"'],
    ]);
    const edited = replaceTableCell(parsed.rows, 1, 0, "Grace");
    expect(formatDelimited(edited, ",", true)).toBe('name,note\nGrace,"hello, ""world"""\n');
  });

  it("blocks save on an unclosed quote and only warns on uneven columns", () => {
    expect(parseDelimited('a,"b\n', ",").error).toBe("This table has an unclosed quote.");
    expect(structuredSaveBlock("table", 'a,"b\n', ",")).toBe("This table has an unclosed quote.");
    expect(tableColumnWarning(parseDelimited("a,b\nc\n", ",").rows)).toBe(
      "Rows do not share a column count.",
    );
    expect(structuredSaveBlock("table", "a,b\nc\n", ",")).toBeNull();
    expect(structuredSaveBlock("code", "{", null)).toBeNull();
  });
});

describe("json documents", () => {
  it("formats with the detected indent and blocks invalid syntax", () => {
    expect(formatJsonText('{\n    "ok": true}\n')).toEqual({
      ok: true,
      text: '{\n    "ok": true\n}\n',
    });
    expect(jsonError("{")).toEqual(expect.any(String));
    expect(structuredSaveBlock("json", "{", null)).toEqual(expect.any(String));
    expect(structuredSaveBlock("json", "null", null)).toBeNull();
  });

  it("keeps an unsafe integer when formatting and when an adjacent field changes", () => {
    const id = "9007199254740993";
    const source = `{"id": ${id}, "name": "Ada"}`;
    const formatted = formatJsonText(source);
    expect(formatted.ok).toBe(true);
    if (!formatted.ok) return;
    expect(formatted.text).toContain(id);
    expect(formatted.text).not.toContain("9007199254740992");
    const edited = replaceJsonValue(formatted.text, ["name"], "Grace");
    expect(edited).toContain(id);
    expect(edited).toContain('"name": "Grace"');
    expect(edited).not.toContain("9007199254740992");
    expect(replaceJsonValue(source, ["name"], "Grace")).toBe(`{"id": ${id}, "name": "Grace"}`);
  });
});
