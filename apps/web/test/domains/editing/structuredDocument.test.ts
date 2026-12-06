import { describe, expect, it } from "vite-plus/test";

import {
  formatDelimited,
  formatJsonText,
  hasDuplicateJsonKeys,
  jsonError,
  parseDelimited,
  readJsonView,
  replaceDelimitedCellText,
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

  it("replaces only one quoted CSV field and preserves BOM and unrelated cells", () => {
    const source = '\uFEFFname,note,status\r\nAda,"first, ""quote""\r\n第二行",old\r\nBo,"plain",\r\n';
    expect(replaceDelimitedCellText(source, ",", 1, 2, "new,status")).toBe(
      source.replace(",old\r\n", ',"new,status"\r\n'),
    );
    expect(replaceDelimitedCellText(source, ",", 2, 2, "new")).toBe(
      source.replace(',"plain",\r\n', ',"plain",new\r\n'),
    );
    expect(replaceDelimitedCellText(source, ",", 2, 1, "plain")).toBe(source);
    expect(replaceDelimitedCellText(source, ",", 20, 0, "missing")).toBeNull();
    expect(replaceDelimitedCellText('a,"b\n', ",", 0, 0, "bad")).toBeNull();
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

  it("does not select an arbitrary field when decoded JSON keys conflict", () => {
    const source = '{"nested":[{"key":"a","\\u006bey":"b"}],"ok":true}';
    const view = readJsonView(source);
    expect(view && hasDuplicateJsonKeys(view)).toBe(true);
    expect(replaceJsonValue(source, ["nested", 0, "key"], "updated")).toBeNull();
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
