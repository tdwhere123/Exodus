import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildOfficePreviewPdfUrl,
  fetchOfficePreviewPdf,
} from "~/domains/files/preview-core/documents/officePreviewPdf";

describe("buildOfficePreviewPdfUrl", () => {
  it("appends render=pdf for root-relative and http(s) URLs while preserving existing query and hash", () => {
    expect(buildOfficePreviewPdfUrl("/api/assets/token/deck.pptx")).toBe(
      "/api/assets/token/deck.pptx?render=pdf",
    );
    expect(buildOfficePreviewPdfUrl("/api/assets/token/deck.pptx?file-revision=abc#slide=2")).toBe(
      "/api/assets/token/deck.pptx?file-revision=abc&render=pdf#slide=2",
    );
    expect(buildOfficePreviewPdfUrl("https://env.local:4877/api/assets/token/doc.docx?v=1")).toBe(
      "https://env.local:4877/api/assets/token/doc.docx?v=1&render=pdf",
    );
    expect(buildOfficePreviewPdfUrl("http://localhost:5733/api/assets/token/doc.docx")).toBe(
      "http://localhost:5733/api/assets/token/doc.docx?render=pdf",
    );
    expect(buildOfficePreviewPdfUrl("/api/assets/token/deck.pptx?render=pdf")).toBe(
      "/api/assets/token/deck.pptx?render=pdf",
    );
  });

  it("returns null for blob:, data:, protocol-relative, and invalid URLs", () => {
    expect(buildOfficePreviewPdfUrl("blob:https://app.test/1234-5678")).toBeNull();
    expect(buildOfficePreviewPdfUrl("BLOB:https://app.test/1234-5678")).toBeNull();
    expect(
      buildOfficePreviewPdfUrl(
        "data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,UEs=",
      ),
    ).toBeNull();
    expect(buildOfficePreviewPdfUrl("//evil.example/api/assets/deck.pptx")).toBeNull();
    expect(buildOfficePreviewPdfUrl("relative/deck.pptx")).toBeNull();
    expect(buildOfficePreviewPdfUrl("   ")).toBeNull();
  });
});

function restoreMocksOnDispose(): Disposable {
  return { [Symbol.dispose]: () => void vi.restoreAllMocks() };
}

describe("fetchOfficePreviewPdf", () => {
  it("creates a blob URL when server returns 200 application/pdf", async () => {
    using _spies = restoreMocksOnDispose();
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%%EOF");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(pdfBytes, {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    const createSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-pdf-1");

    const controller = new AbortController();
    const outcome = await fetchOfficePreviewPdf(
      "/api/assets/tok/deck.pptx?render=pdf",
      controller.signal,
    );

    expect(outcome).toEqual({ ok: true, blobUrl: "blob:test-pdf-1" });
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it("distinguishes 501 UNSUPPORTED_TOOL from transient failures and non-PDF responses", async () => {
    using _spies = restoreMocksOnDispose();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "UNSUPPORTED_TOOL", tool: "libreoffice" }), {
        status: 501,
        headers: { "content-type": "application/json" },
      }),
    );
    expect(
      await fetchOfficePreviewPdf(
        "/api/assets/tok/deck.pptx?render=pdf",
        new AbortController().signal,
      ),
    ).toEqual({ ok: false, reason: "unsupported_tool" });

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "ADMISSION_DENIED" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );
    expect(
      await fetchOfficePreviewPdf(
        "/api/assets/tok/deck.pptx?render=pdf",
        new AbortController().signal,
      ),
    ).toEqual({ ok: false, reason: "unavailable" });

    fetchSpy.mockResolvedValueOnce(
      new Response("<html>spa fallback</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    expect(
      await fetchOfficePreviewPdf(
        "/api/assets/tok/deck.pptx?render=pdf",
        new AbortController().signal,
      ),
    ).toEqual({ ok: false, reason: "unavailable" });

    fetchSpy.mockRejectedValueOnce(new Error("network down"));
    expect(
      await fetchOfficePreviewPdf(
        "/api/assets/tok/deck.pptx?render=pdf",
        new AbortController().signal,
      ),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});
