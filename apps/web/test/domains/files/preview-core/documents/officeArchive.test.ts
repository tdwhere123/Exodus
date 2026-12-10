import { isZipError } from "@exodus/client-runtime/workspace/files/zip";
import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";
import { boundedArchive } from "~/domains/files/preview-core/documents/officeArchive";
import { openDocxPreview } from "~/domains/files/preview-core/documents/openxml/docxPreview";
import { sanitizeDocxHtmlText } from "~/domains/files/preview-core/documents/openxml/docxSanitizer";
import { openPptxPreview } from "~/domains/files/preview-core/documents/openxml/pptxPreview";
import { openXlsxPreview } from "~/domains/files/preview-core/documents/openxml/xlsxPreview";
import { isPreviewError } from "~/domains/files/preview-core/state/previewFailure";

const PNG_1X1_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const A_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const P_NS = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

async function expectPreviewErrorCode(promise: Promise<unknown>, expectedCode: string) {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(isPreviewError(caught) || isZipError(caught)).toBe(true);
  expect((caught as { code: string }).code).toBe(expectedCode);
}

async function createDocxFixture(options?: {
  readonly documentXml?: string;
  readonly relsXml?: string;
  readonly includeImage?: boolean;
}) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    options?.relsXml ??
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pixel.png"/><Relationship Id="rIdExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://evil.example/track" TargetMode="External"/></Relationships>`,
  );
  if (options?.includeImage !== false) {
    zip.file("word/media/pixel.png", PNG_1X1_BYTES);
  }
  zip.file(
    "word/document.xml",
    options?.documentXml ??
      `<?xml version="1.0" encoding="UTF-8"?><w:document ${W_NS} ${R_NS}><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>中文报告标题 · 日本語 · 한국어</w:t></w:r></w:p><w:p><w:r><w:t>Offline paragraph with </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold text</w:t></w:r><w:hyperlink r:id="rIdExt"><w:r><w:t>External label</w:t></w:r></w:hyperlink></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>状态</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>离线预览</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>就绪</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><a:graphic ${A_NS}><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="pixel.png" descr="Embedded dot"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

async function createXlsxFixture(options?: { readonly sheet1Xml?: string }) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ${R_NS}><workbookPr date1904="0"/><sheets><sheet name="财务报表" sheetId="1" r:id="rId1"/><sheet name="Summary 2026" sheetId="2" r:id="rId2"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
  );
  zip.file(
    "xl/sharedStrings.xml",
    `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>季度收入</t></si><si><r><t>東京</t></r><r><t>支店</t></r><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si></sst>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    options?.sheet1Xml ??
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>日期_x0020_记录</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" s="1"><v>46023</v></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>末行</t></is></c></row></sheetData></worksheet>`,
  );
  zip.file(
    "xl/worksheets/sheet2.xml",
    `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Total</t></is></c><c r="B1"><v>99.5</v></c></row></sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

async function createPptxFixture(options?: { readonly slide1Xml?: string }) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
  );
  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8"?><p:presentation ${P_NS} ${R_NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>`,
  );
  zip.file(
    "ppt/slides/_rels/slide1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/slide.png"/><Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
  );
  zip.file("ppt/media/slide.png", PNG_1X1_BYTES);
  zip.file(
    "ppt/slides/slide1.xml",
    options?.slide1Xml ??
      `<?xml version="1.0" encoding="UTF-8"?><p:sld ${P_NS} ${A_NS} ${R_NS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="Title"/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>离线演示文稿标题</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="2" name="Bullets"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:t>要点一：纯前端解析</a:t></a:r></a:p><a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:t>Point 2: Offline CJK</a:t></a:r></a:p></p:txBody></p:sp><p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>指标</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>数值</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr><a:tc><a:txBody><a:p><a:r><a:t>包体</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>-90 MB</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame><p:pic><p:nvPicPr><p:cNvPr id="3" name="Logo" descr="Slide graphic"/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`,
  );
  zip.file(
    "ppt/notesSlides/notesSlide1.xml",
    `<?xml version="1.0" encoding="UTF-8"?><p:notes ${P_NS} ${A_NS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="Number"/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>演讲者备注：支持中文与英文。</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
  );
  zip.file(
    "ppt/slides/slide2.xml",
    `<?xml version="1.0" encoding="UTF-8"?><p:sld ${P_NS} ${A_NS} show="0"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>隐藏幻灯片</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

describe("OpenXML offline preview parsers and security guards", () => {
  it("converts valid DOCX with CJK text, tables, and embedded images while stripping external links", async () => {
    const bytes = await createDocxFixture();
    const { archive, truncated } = await boundedArchive({ type: "open", kind: "docx", bytes });
    const result = await openDocxPreview(archive, truncated);

    expect(result.truncated).toBe(false);
    expect(result.html).toContain("中文报告标题 · 日本語 · 한국어");
    expect(result.html).toContain("<strong>bold text</strong>");
    expect(result.html).toContain("<table>");
    expect(result.html).toContain("离线预览");
    expect(result.html).toContain("data:image/png;base64,");
    expect(result.html).toContain("External label");
    expect(result.html).not.toContain("https://evil.example");
  });

  it("parses multi-sheet XLSX with CJK names, phonetic filtering, sparse cells, booleans, and Excel dates", async () => {
    const bytes = await createXlsxFixture();
    const { archive } = await boundedArchive({ type: "open", kind: "xlsx", bytes });
    const sheets = await openXlsxPreview(archive);

    expect(sheets).toHaveLength(2);
    expect(sheets[0]?.name).toBe("财务报表");
    expect(sheets[0]?.columns).toBe(3);
    expect(sheets[0]?.rowCount).toBe(4);
    expect(sheets[0]?.rows[0]).toEqual(["季度收入", "", "日期 记录"]);
    expect(sheets[0]?.rows[1]).toEqual(["東京支店", "TRUE", "2026-01-01"]);
    expect(sheets[0]?.rows[2]).toEqual([]);
    expect(sheets[0]?.rows[3]).toEqual(["末行"]);

    expect(sheets[1]?.name).toBe("Summary 2026");
    expect(sheets[1]?.rows[0]).toEqual(["Total", "99.5"]);
  });

  it("parses PPTX offline into slide cards with CJK text, tables, images, hidden flag, and speaker notes", async () => {
    const bytes = await createPptxFixture();
    const { archive } = await boundedArchive({ type: "open", kind: "pptx", bytes });
    const deck = await openPptxPreview(archive);

    expect(deck.width).toBe(1280);
    expect(deck.height).toBe(720);
    expect(deck.slides).toHaveLength(2);

    const first = deck.slides[0]!;
    expect(first.hidden).toBe(false);
    expect(first.blocks).toEqual(
      expect.arrayContaining([
        { kind: "title", text: "离线演示文稿标题" },
        { kind: "list", items: ["要点一：纯前端解析", "Point 2: Offline CJK"] },
        {
          kind: "table",
          rows: [
            ["指标", "数值"],
            ["包体", "-90 MB"],
          ],
          truncated: false,
        },
        expect.objectContaining({
          kind: "image",
          alt: "Slide graphic",
        }),
      ]),
    );
    expect(first.notes).toBe("演讲者备注：支持中文与英文。");

    const second = deck.slides[1]!;
    expect(second.hidden).toBe(true);
    expect(second.blocks).toEqual([{ kind: "title", text: "隐藏幻灯片" }]);
  });

  it("rejects zip-bomb expansion ratio and excessive archive entries", async () => {
    const bombZip = new JSZip();
    bombZip.file(
      "word/document.xml",
      `<w:document ${W_NS}><w:body><w:p><w:r><w:t>${"A".repeat(12 * 1024 * 1024)}</w:t></w:r></w:p></w:body></w:document>`,
    );
    const bombBytes = await bombZip.generateAsync({
      type: "arraybuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 9 },
    });
    await expectPreviewErrorCode(
      boundedArchive({ type: "open", kind: "docx", bytes: bombBytes }),
      "office-too-large-expanded",
    );

    const manyEntries = new JSZip();
    for (let i = 0; i < 2049; i++) manyEntries.file(`entry-${i}.txt`, "x");
    const manyBytes = await manyEntries.generateAsync({ type: "arraybuffer" });
    await expectPreviewErrorCode(
      boundedArchive({ type: "open", kind: "docx", bytes: manyBytes }),
      "archive-too-many-entries",
    );
  });

  it("rejects XXE / DOCTYPE declarations and excessive XML nesting across DOCX, XLSX, and PPTX", async () => {
    const xxeDoctype =
      '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>';

    const docxXxe = await createDocxFixture({
      documentXml: `${xxeDoctype}<w:document ${W_NS}><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>`,
    });
    await expectPreviewErrorCode(
      boundedArchive({ type: "open", kind: "docx", bytes: docxXxe }),
      "xml-invalid",
    );

    const xlsxXxe = await createXlsxFixture({
      sheet1Xml: `${xxeDoctype}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
    });
    await expectPreviewErrorCode(
      boundedArchive({ type: "open", kind: "xlsx", bytes: xlsxXxe }),
      "xml-invalid",
    );

    const pptxXxe = await createPptxFixture({
      slide1Xml: `${xxeDoctype}<p:sld ${P_NS}><p:cSld><p:spTree/></p:cSld></p:sld>`,
    });
    await expectPreviewErrorCode(
      boundedArchive({ type: "open", kind: "pptx", bytes: pptxXxe }),
      "xml-invalid",
    );

    const openTags = "<w:sdt><w:sdtContent>".repeat(60);
    const closeTags = "</w:sdtContent></w:sdt>".repeat(60);
    const deepDocx = await createDocxFixture({
      documentXml: `<?xml version="1.0" encoding="UTF-8"?><w:document ${W_NS}><w:body>${openTags}<w:p><w:r><w:t>deep</w:t></w:r></w:p>${closeTags}</w:body></w:document>`,
    });
    await expectPreviewErrorCode(
      boundedArchive({ type: "open", kind: "docx", bytes: deepDocx }),
      "xml-too-deep",
    );

    const deepXlsx = await createXlsxFixture({
      sheet1Xml: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${"<a>".repeat(105)}<sheetData/>${"</a>".repeat(105)}</worksheet>`,
    });
    await expectPreviewErrorCode(
      boundedArchive({ type: "open", kind: "xlsx", bytes: deepXlsx }),
      "xml-too-deep",
    );
  });

  it("sanitizes DOCX HTML by blocking scripts, event handlers, external URLs, and javascript: URLs", () => {
    const safeImgSrc =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const malicious = [
      "<script>alert(1)</script>",
      "<scr<script>ipt>alert(2)</script>",
      "<style>body{background:url(https://evil.example/css.png)}</style>",
      '<svg onload="alert(3)"><circle r="10"/></svg>',
      '<iframe src="https://evil.example/frame" srcdoc="<script>alert(4)</script>"></iframe>',
      `<img src="${safeImgSrc}" onerror="alert(5)" alt="ok">`,
      '<img src="https://evil.example/tracker.png" alt="tracker">',
      '<img src="javascript:alert(6)" alt="bad">',
      '<img src="data:image/svg+xml;base64,PHN2Zy8+" alt="svg">',
      '<a href="javascript:alert(7)">JsLink</a>',
      '<a href="&#x6a;avascript:alert(8)">EntityJsLink</a>',
      '<a href="https://evil.example/phish" onclick="alert(9)">ExternalLink</a>',
      '<a href="#footnote-1" id="ref-1">[1]</a>',
      '<p style="color:red" onmouseover="alert(10)">Clean paragraph</p>',
    ].join("");

    const sanitized = sanitizeDocxHtmlText(malicious);

    expect(sanitized).not.toContain("<script");
    expect(sanitized).not.toContain("alert(");
    expect(sanitized).not.toContain("<style");
    expect(sanitized).not.toContain("<svg");
    expect(sanitized).not.toContain("<iframe");
    expect(sanitized).not.toContain("onerror");
    expect(sanitized).not.toContain("onload");
    expect(sanitized).not.toContain("onclick");
    expect(sanitized).not.toContain("onmouseover");
    expect(sanitized).not.toContain("javascript:");
    expect(sanitized).not.toContain("evil.example");
    expect(sanitized).not.toContain("data:image/svg+xml");
    expect(sanitized).not.toContain("style=");

    expect(sanitized).toContain(`<img src="${safeImgSrc}" alt="ok">`);
    expect(sanitized).toContain('<a href="#footnote-1" id="ref-1">[1]</a>');
    expect(sanitized).toContain("<a>JsLink</a>");
    expect(sanitized).toContain("<a>ExternalLink</a>");
    expect(sanitized).toContain("<p>Clean paragraph</p>");
  });
});
