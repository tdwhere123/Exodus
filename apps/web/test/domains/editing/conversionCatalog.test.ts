import { describe, expect, it } from "vite-plus/test";

import {
  CONVERSION_NOT_VERIFIED,
  conversionEngine,
  conversionTargets,
  projectOutputWrite,
  readFormatConversionFailure,
} from "~/domains/editing/conversion/conversionCatalog";
import { exceedsEditByteLimit } from "~/domains/editing/editingTypes";

describe("conversion catalog", () => {
  it("marks libreoffice and ffmpeg targets as not verified", () => {
    expect(CONVERSION_NOT_VERIFIED).toEqual(["libreoffice", "ffmpeg"]);
    const office = conversionTargets("ppt").find((target) => target.format === "text");
    expect(office).toMatchObject({ engine: "libreoffice", notVerified: true });
    const media = conversionTargets("mp4").find((target) => target.format === "webm");
    expect(media).toMatchObject({ engine: "ffmpeg", notVerified: true });
    expect(conversionEngine("pdf", "text")).toBe("pdf-text");
    expect(conversionTargets("pdf").find((target) => target.format === "text")).toMatchObject({
      engine: "pdf-text",
      notVerified: false,
    });
  });

  it("creates a missing output and leaves an existing target until its version is confirmed", () => {
    const current = { exists: true, digest: "a".repeat(64), mtimeNs: "10" };
    expect(projectOutputWrite({ exists: false, digest: null, mtimeNs: null }, null)).toBe("create");
    expect(projectOutputWrite(current, null)).toBe("needs-confirm");
    expect(projectOutputWrite(current, { digest: current.digest, mtimeNs: "11" })).toBe(
      "unchanged",
    );
    expect(projectOutputWrite(current, { digest: current.digest, mtimeNs: current.mtimeNs })).toBe(
      "overwrite",
    );
    expect(projectOutputWrite({ exists: true, digest: null, mtimeNs: "10" }, null)).toBe(
      "unchanged",
    );
  });

  it("reads a nested conversion failure without treating an unknown as success", () => {
    expect(
      readFormatConversionFailure({
        cause: { code: "UNSUPPORTED_IN_ENV", detail: "missing", tool: "libreoffice" },
      }),
    ).toEqual({ code: "UNSUPPORTED_IN_ENV", detail: "missing", tool: "libreoffice" });
    expect(readFormatConversionFailure(new Error("network"))).toBeNull();
    expect(
      readFormatConversionFailure({
        cause: {
          code: "LOSS_CONFIRMATION_REQUIRED",
          detail: "Review losses.",
          losses: ["Nested values become text."],
          sheets: ["First", "Second"],
        },
      }),
    ).toEqual({
      code: "LOSS_CONFIRMATION_REQUIRED",
      detail: "Review losses.",
      losses: ["Nested values become text."],
      sheets: ["First", "Second"],
    });
  });
});

describe("edit size ceiling", () => {
  it("keeps a ten megabyte file editable and refuses one byte more", () => {
    expect(exceedsEditByteLimit(10 * 1024 * 1024)).toBe(false);
    expect(exceedsEditByteLimit(10 * 1024 * 1024 + 1)).toBe(true);
    expect(exceedsEditByteLimit(undefined)).toBe(false);
  });
});
