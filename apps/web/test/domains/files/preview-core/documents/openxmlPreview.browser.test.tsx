import "../../../../workspacePreviewStyles.css";
import JSZip from "jszip";
import { expect, it } from "vite-plus/test";
import { render } from "../../../../render";
import { OfficeFilePreview } from "~/domains/files/preview-core/documents/OfficeFilePreview";
import DocxHtmlPreview from "~/domains/files/preview-core/documents/openxml/DocxHtmlPreview";
import PptxDeckPreview from "~/domains/files/preview-core/documents/openxml/PptxDeckPreview";
import XlsxTablePreview from "~/domains/files/preview-core/documents/openxml/XlsxTablePreview";

async function withObjectUrl(bytes: ArrayBuffer, run: (url: string) => Promise<void>) {
  const url = URL.createObjectURL(new Blob([bytes]));
  try {
    await run(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function buildSampleDocx() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>端到端离线文档预览</w:t></w:r></w:p></w:body></w:document>',
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

async function buildSampleXlsx() {
  const zip = new JSZip();
  const rows = Array.from(
    { length: 36 },
    (_, index) =>
      `<row r="${index + 1}"><c r="A${index + 1}" t="inlineStr"><is><t>第${index + 1}行</t></is></c><c r="B${index + 1}"><v>${index + 100}</v></c></row>`,
  ).join("");
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
  );
  zip.file(
    "xl/workbook.xml",
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="明细" sheetId="1" r:id="rId1"/><sheet name="汇总" sheetId="2" r:id="rId2"/></sheets></workbook>',
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
  );
  zip.file(
    "xl/worksheets/sheet2.xml",
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>总计</t></is></c></row></sheetData></worksheet>',
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

async function buildSamplePptx() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
  );
  zip.file(
    "ppt/presentation.xml",
    '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>',
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>',
  );
  zip.file(
    "ppt/slides/slide1.xml",
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Worker 幻灯片</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

it("sanitizes malicious DOCX HTML in browser DOMPurify and renders inside a sandboxed iframe", async () => {
  const html = [
    "<h1>中文文档标题</h1>",
    "<script>window.__xss = true</script>",
    '<img src="https://evil.example/beacon.png" onerror="window.__xss=true" alt="bad">',
    '<a href="javascript:alert(1)">Link Text</a>',
    '<a href="https://evil.example/phish">External Text</a>',
    '<a href="#footnote-1" id="ref-1">[1]</a>',
    '<p onclick="window.__xss=true">Safe CJK 内容</p>',
  ].join("");

  await using screen = await render(
    <div style={{ display: "flex", width: 640, height: 420 }}>
      <DocxHtmlPreview html={html} name="report.docx" truncated={false} sizeBytes={2048} />
    </div>,
    { router: false },
  );

  const iframe = screen.container.querySelector("iframe");
  expect(iframe).not.toBeNull();
  expect(iframe?.getAttribute("sandbox")).toBe("");
  const srcdoc = iframe?.getAttribute("srcdoc") ?? "";
  expect(srcdoc).toContain("中文文档标题");
  expect(srcdoc).toContain("Safe CJK 内容");
  expect(srcdoc).toContain('href="#footnote-1"');
  expect(srcdoc).not.toContain("<script");
  expect(srcdoc).not.toContain("evil.example");
  expect(srcdoc).not.toContain("javascript:");
  expect(srcdoc).not.toContain("onerror");
  expect(srcdoc).not.toContain("onclick");
});

it("renders multi-sheet XLSX in VirtualTablePreview and switches tabs cleanly", async () => {
  const sheets = [
    {
      name: "预算表",
      rows: [
        ["项目", "金额"],
        ["研发", "1200"],
      ],
      truncated: false,
      rowCount: 2,
      columns: 2,
    },
    {
      name: "Summary",
      rows: [["Total", "1200"]],
      truncated: false,
      rowCount: 1,
      columns: 2,
    },
  ];

  await using screen = await render(
    <div style={{ display: "flex", width: 640, height: 420 }}>
      <XlsxTablePreview
        name="budget.xlsx"
        sheets={sheets}
        sizeBytes={4096}
        getRows={(sheetIndex, page) => (page === 0 ? sheets[sheetIndex]?.rows : undefined)}
        loadPage={() => {}}
      />
    </div>,
    { router: false },
  );

  await expect.element(screen.getByText("研发")).toBeVisible();
  const secondTab = screen.getByRole("tab", { name: "Summary" });
  await secondTab.click();
  await expect.element(screen.getByText("Total")).toBeVisible();
});

it("renders PPTX slide cards with CJK text, tables, and speaker notes offline", async () => {
  await using screen = await render(
    <div style={{ display: "flex", width: 640, height: 520 }}>
      <PptxDeckPreview
        width={1280}
        height={720}
        truncated={false}
        sizeBytes={8192}
        slides={[
          {
            index: 0,
            hidden: false,
            blocks: [
              { kind: "title", text: "季度汇报" },
              { kind: "list", items: ["第一项", "Second item"] },
              {
                kind: "table",
                rows: [
                  ["列A", "列B"],
                  ["值1", "值2"],
                ],
                truncated: false,
              },
            ],
            notes: "演讲者备注文本",
          },
          {
            index: 1,
            hidden: true,
            blocks: [{ kind: "paragraph", text: "备用页" }],
            notes: undefined,
          },
        ]}
      />
    </div>,
    { router: false },
  );

  await expect.element(screen.getByText("季度汇报")).toBeVisible();
  await expect.element(screen.getByText("演讲者备注文本")).toBeVisible();
  await expect.element(screen.getByText("Hidden slide")).toBeVisible();
});

it("opens real DOCX, multi-sheet XLSX, and PPTX binaries end-to-end through the office worker", async () => {
  const docxBytes = await buildSampleDocx();
  await withObjectUrl(docxBytes, async (src) => {
    await using screen = await render(
      <div style={{ display: "flex", width: 640, height: 420 }}>
        <OfficeFilePreview
          src={src}
          name="sample.docx"
          kind="docx"
          sizeBytes={docxBytes.byteLength}
        />
      </div>,
      { router: false },
    );
    await expect
      .poll(() => screen.container.querySelector("iframe")?.getAttribute("srcdoc") ?? "", {
        timeout: 10_000,
      })
      .toContain("端到端离线文档预览");
  });

  const xlsxBytes = await buildSampleXlsx();
  await withObjectUrl(xlsxBytes, async (src) => {
    await using screen = await render(
      <div style={{ display: "flex", width: 640, height: 420 }}>
        <OfficeFilePreview
          src={src}
          name="sample.xlsx"
          kind="xlsx"
          sizeBytes={xlsxBytes.byteLength}
        />
      </div>,
      { router: false },
    );
    await expect.element(screen.getByText("第1行")).toBeVisible();
    await screen.getByRole("tab", { name: "汇总" }).click();
    await expect.element(screen.getByText("总计")).toBeVisible();
  });

  const pptxBytes = await buildSamplePptx();
  await withObjectUrl(pptxBytes, async (src) => {
    await using screen = await render(
      <div style={{ display: "flex", width: 640, height: 420 }}>
        <OfficeFilePreview
          src={src}
          name="sample.pptx"
          kind="pptx"
          sizeBytes={pptxBytes.byteLength}
        />
      </div>,
      { router: false },
    );
    await expect.element(screen.getByText("Worker 幻灯片")).toBeVisible();
  });
});
