import "../../../../workspacePreviewStyles.css";
import JSZip from "jszip";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../../render";

vi.mock(import("pdfjs-dist/build/pdf.worker.min.mjs?url"), async () => {
  const { default: source } = await import("pdfjs-dist/build/pdf.worker.min.mjs?raw");
  return {
    default: URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
  };
});

import OpenXmlOfficeViewer from "~/domains/files/preview-core/documents/OpenXmlOfficeViewer";

function buildMinimalPdfBytes(text = "Rendered Office Page") {
  const stream = `BT /F1 18 Tf 30 70 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 360] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let source = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(source);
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
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Offline DOCX Body</w:t></w:r></w:p></w:body></w:document>',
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
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Offline PPTX Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  );
  zip.file(
    "ppt/slides/_rels/slide1.xml.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
  );
  zip.file(
    "ppt/notesSlides/notesSlide1.xml",
    '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Presenter speaker note</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>',
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

function arrayBufferToDataUrl(bytes: ArrayBuffer, mimeType: string) {
  let binary = "";
  const view = new Uint8Array(bytes);
  for (const byte of view) binary += String.fromCharCode(byte);
  return `data:${mimeType};base64,${btoa(binary)}`;
}

function restoreMocksOnDispose(): Disposable {
  return { [Symbol.dispose]: () => void vi.restoreAllMocks() };
}

it("auto-renders PdfViewer for PPTX on 200, toggles to Slides & Notes and back, and revokes blob URL on unmount", async () => {
  using _spies = restoreMocksOnDispose();
  const pptxBytes = await buildSamplePptx();
  const pdfBytes = buildMinimalPdfBytes("Slide PDF Layout");
  const originalFetch = globalThis.fetch.bind(globalThis);
  const pdfRequests: string[] = [];

  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/assets/token/deck.pptx?render=pdf")) {
      pdfRequests.push(url);
      return Promise.resolve(
        new Response(pdfBytes, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        }),
      );
    }
    if (url.endsWith("/api/assets/token/deck.pptx")) {
      return Promise.resolve(new Response(pptxBytes, { status: 200 }));
    }
    return originalFetch(input, init);
  });

  const createdBlobs: string[] = [];
  const originalCreate = URL.createObjectURL.bind(URL);
  vi.spyOn(URL, "createObjectURL").mockImplementation((object) => {
    const url = originalCreate(object);
    if (object instanceof Blob && object.type === "application/pdf") {
      createdBlobs.push(url);
    }
    return url;
  });
  const revokeSpy = vi.spyOn(URL, "revokeObjectURL");

  await using screen = await render(
    <div style={{ display: "flex", width: 640, height: 480 }}>
      <OpenXmlOfficeViewer
        src="/api/assets/token/deck.pptx"
        name="deck.pptx"
        kind="pptx"
        sizeBytes={pptxBytes.byteLength}
      />
    </div>,
    { router: false },
  );

  await expect.element(screen.getByText("1 / 1 page"), { timeout: 10_000 }).toBeVisible();
  expect(pdfRequests).toHaveLength(1);
  expect(createdBlobs).toHaveLength(1);

  await screen.getByRole("button", { name: "Slides & Notes" }).click();
  await expect.element(screen.getByText("Offline PPTX Slide")).toBeVisible();
  await expect.element(screen.getByText("Presenter speaker note")).toBeVisible();

  await screen.getByRole("button", { name: "Original layout" }).click();
  await expect.element(screen.getByText("1 / 1 page"), { timeout: 10_000 }).toBeVisible();
  expect(pdfRequests).toHaveLength(1);

  await screen.unmount();
  expect(revokeSpy).toHaveBeenCalledWith(createdBlobs[0]);
});

it("falls back seamlessly to PptxDeckPreview with LibreOffice notice on 501 UNSUPPORTED_TOOL", async () => {
  using _spies = restoreMocksOnDispose();
  const pptxBytes = await buildSamplePptx();
  const originalFetch = globalThis.fetch.bind(globalThis);

  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/assets/token/fallback.pptx?render=pdf")) {
      return Promise.resolve(
        new Response(JSON.stringify({ code: "UNSUPPORTED_TOOL", tool: "libreoffice" }), {
          status: 501,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    if (url.endsWith("/api/assets/token/fallback.pptx")) {
      return Promise.resolve(new Response(pptxBytes, { status: 200 }));
    }
    return originalFetch(input, init);
  });

  await using screen = await render(
    <div style={{ display: "flex", width: 640, height: 480 }}>
      <OpenXmlOfficeViewer
        src="/api/assets/token/fallback.pptx"
        name="fallback.pptx"
        kind="pptx"
        sizeBytes={pptxBytes.byteLength}
      />
    </div>,
    { router: false },
  );

  await expect.element(screen.getByText("Offline PPTX Slide"), { timeout: 10_000 }).toBeVisible();
  await expect
    .element(
      screen.getByText("Offline slide preview. Install LibreOffice for original slide layout."),
    )
    .toBeVisible();
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
});

it("renders DocxHtmlPreview immediately, upgrades to PdfViewer on 200, and shows non-blocking notice on 501", async () => {
  using _spies = restoreMocksOnDispose();
  const docxBytes = await buildSampleDocx();
  const pdfBytes = buildMinimalPdfBytes("DOCX PDF Layout");
  const originalFetch = globalThis.fetch.bind(globalThis);
  const pdfRequests: string[] = [];

  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/assets/token/doc-ok.docx?render=pdf")) {
      pdfRequests.push(url);
      return Promise.resolve(
        new Response(pdfBytes, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        }),
      );
    }
    if (url.includes("/api/assets/token/doc-501.docx?render=pdf")) {
      pdfRequests.push(url);
      return Promise.resolve(
        new Response(JSON.stringify({ code: "UNSUPPORTED_TOOL", tool: "libreoffice" }), {
          status: 501,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    if (
      url.endsWith("/api/assets/token/doc-ok.docx") ||
      url.endsWith("/api/assets/token/doc-501.docx")
    ) {
      return Promise.resolve(new Response(docxBytes, { status: 200 }));
    }
    return originalFetch(input, init);
  });

  await using okScreen = await render(
    <div style={{ display: "flex", width: 640, height: 480 }}>
      <OpenXmlOfficeViewer
        src="/api/assets/token/doc-ok.docx"
        name="doc-ok.docx"
        kind="docx"
        sizeBytes={docxBytes.byteLength}
      />
    </div>,
    { router: false },
  );

  await expect
    .poll(() => okScreen.container.querySelector("iframe")?.getAttribute("srcdoc") ?? "", {
      timeout: 10_000,
    })
    .toContain("Offline DOCX Body");
  expect(pdfRequests).toHaveLength(0);

  await okScreen.getByRole("button", { name: "Original layout" }).click();
  await expect.element(okScreen.getByText("1 / 1 page"), { timeout: 10_000 }).toBeVisible();
  expect(pdfRequests).toHaveLength(1);

  await okScreen.getByRole("button", { name: "Fast text" }).click();
  await expect
    .poll(() => okScreen.container.querySelector("iframe")?.getAttribute("srcdoc") ?? "", {
      timeout: 10_000,
    })
    .toContain("Offline DOCX Body");

  await using missingScreen = await render(
    <div style={{ display: "flex", width: 640, height: 480 }}>
      <OpenXmlOfficeViewer
        src="/api/assets/token/doc-501.docx"
        name="doc-501.docx"
        kind="docx"
        sizeBytes={docxBytes.byteLength}
      />
    </div>,
    { router: false },
  );

  await expect
    .poll(() => missingScreen.container.querySelector("iframe")?.getAttribute("srcdoc") ?? "", {
      timeout: 10_000,
    })
    .toContain("Offline DOCX Body");
  await missingScreen.getByRole("button", { name: "Original layout" }).click();
  await expect
    .element(missingScreen.getByText("Install LibreOffice for original page layout."))
    .toBeVisible();
  expect(missingScreen.container.querySelector('[role="alert"]')).toBeNull();
  expect(missingScreen.container.querySelector("iframe")?.getAttribute("srcdoc") ?? "").toContain(
    "Offline DOCX Body",
  );
});

it("skips ?render=pdf fetch for blob: and data: URLs and renders offline immediately", async () => {
  using _spies = restoreMocksOnDispose();
  const pptxBytes = await buildSamplePptx();
  const docxBytes = await buildSampleDocx();
  const originalFetch = globalThis.fetch.bind(globalThis);
  const renderPdfUrls: string[] = [];

  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("render=pdf")) {
      renderPdfUrls.push(url);
    }
    return originalFetch(input, init);
  });

  const blobUrl = URL.createObjectURL(new Blob([pptxBytes]));
  try {
    await using pptxScreen = await render(
      <div style={{ display: "flex", width: 640, height: 480 }}>
        <OpenXmlOfficeViewer
          src={blobUrl}
          name="local.pptx"
          kind="pptx"
          sizeBytes={pptxBytes.byteLength}
        />
      </div>,
      { router: false },
    );
    await expect
      .element(pptxScreen.getByText("Offline PPTX Slide"), { timeout: 10_000 })
      .toBeVisible();
  } finally {
    URL.revokeObjectURL(blobUrl);
  }

  const dataUrl = arrayBufferToDataUrl(
    docxBytes,
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
  await using docxScreen = await render(
    <div style={{ display: "flex", width: 640, height: 480 }}>
      <OpenXmlOfficeViewer
        src={dataUrl}
        name="inline.docx"
        kind="docx"
        sizeBytes={docxBytes.byteLength}
      />
    </div>,
    { router: false },
  );
  await expect
    .poll(() => docxScreen.container.querySelector("iframe")?.getAttribute("srcdoc") ?? "", {
      timeout: 10_000,
    })
    .toContain("Offline DOCX Body");
  expect(docxScreen.container.querySelector("button")).not.toBeNull();
  expect(
    Array.from(docxScreen.container.querySelectorAll("button")).some((button) =>
      button.textContent?.includes("Original layout"),
    ),
  ).toBe(false);
  expect(renderPdfUrls).toEqual([]);
});
