import { describe, expect, it } from "vite-plus/test";

import {
  editDelimitedStructure,
  formatJsonText,
  hasDuplicateJsonKeys,
  jsonError,
  parseDelimited,
  readJsonView,
  replaceDelimitedCellText,
  replaceJsonValue,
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
    expect(replaceDelimitedCellText(source, ",", 1, 0, "Grace")).toBe(
      'name,note\nGrace,"hello, ""world"""\n',
    );
  });

  it("replaces only one quoted CSV field and preserves BOM and unrelated cells", () => {
    const source =
      '\uFEFFname,note,status\r\nAda,"first, ""quote""\r\n第二行",old\r\nBo,"plain",\r\n';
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

  it("creates a visible blank row in a new table and appends to an unterminated single column", () => {
    for (const source of ["", "\uFEFF"]) {
      for (const edit of ["add-row", "add-column"] as const) {
        const firstCell = editDelimitedStructure(source, ",", edit);
        expect(firstCell).toBe(`${source}""`);
        expect(parseDelimited(firstCell, ",").rows).toEqual([[""]]);
        expect(editDelimitedStructure(firstCell, ",", "remove-last-row")).toBe(source);
      }
    }
    const added = editDelimitedStructure('"name"', ",", "add-row");
    expect(added).toBe('"name"\n""');
    expect(parseDelimited(added, ",").rows).toEqual([["name"], [""]]);
    expect(editDelimitedStructure(added, ",", "remove-last-row")).toBe('"name"');
    expect(replaceDelimitedCellText('"name"\nGrace', ",", 1, 0, "")).toBe(added);
  });

  it("preserves BOM, mixed line endings, and quoted multi-line fields while resizing CSV", () => {
    const source = '\uFEFF"Name","Notes"\r\n"Ada","x\r\n""quoted"" y"\n"Bo",z';
    const withRow = editDelimitedStructure(source, ",", "add-row");
    const withColumn = editDelimitedStructure(source, ",", "add-column");
    expect(withRow).toBe(source + "\n,");
    expect(parseDelimited(withRow, ",").rows.at(-1)).toEqual(["", ""]);
    expect(editDelimitedStructure(withRow, ",", "remove-last-row")).toBe(source);
    expect(withColumn).toBe('\uFEFF"Name","Notes",\r\n"Ada","x\r\n""quoted"" y",\n"Bo",z,');
    expect(editDelimitedStructure(withColumn, ",", "remove-last-column")).toBe(source);
  });

  it("uses the original delimiter and terminator for TSV without changing other cells", () => {
    const source = '\uFEFF"Ada"\t"hello\tworld"\r\n';
    const withRow = editDelimitedStructure(source, "\t", "add-row");
    expect(withRow).toBe(source + "\t\r\n");
    expect(editDelimitedStructure(withRow, "\t", "remove-last-row")).toBe(source);
    expect(editDelimitedStructure(source, "\t", "add-column")).toBe(
      '\uFEFF"Ada"\t"hello\tworld"\t\r\n',
    );
    expect(editDelimitedStructure(source, "\t", "remove-last-column")).toBe('\uFEFF"Ada"\r\n');
  });

  it("keeps remaining empty cells and uneven rows after removal and refuses malformed input", () => {
    const lastRowRemoved = editDelimitedStructure("a\n\nend", ",", "remove-last-row");
    expect(parseDelimited(lastRowRemoved, ",").rows).toEqual([["a"], [""]]);
    expect(editDelimitedStructure(",removed", ",", "remove-last-column")).toBe('""');
    expect(editDelimitedStructure('"A",B,C\r\nshort\r\nD,E', ",", "remove-last-column")).toBe(
      '"A",B\r\nshort\r\nD,E',
    );
    expect(editDelimitedStructure('\uFEFF"broken', ",", "add-column")).toBe('\uFEFF"broken');
    expect(editDelimitedStructure("\uFEFFone", ",", "remove-last-column")).toBe("\uFEFF");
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
