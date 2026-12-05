import { describe, expect, it } from "vite-plus/test";

import {
  CONVERSION_NOT_VERIFIED,
  conversionEngine,
  conversionTargets,
  readFormatConversionFailure,
} from "~/domains/editing/conversionCatalog";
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

  it("reads a nested conversion failure without treating an unknown as success", () => {
    expect(
      readFormatConversionFailure({
        cause: { code: "UNSUPPORTED_IN_ENV", detail: "missing", tool: "libreoffice" },
      }),
    ).toEqual({ code: "UNSUPPORTED_IN_ENV", detail: "missing", tool: "libreoffice" });
    expect(readFormatConversionFailure(new Error("network"))).toBeNull();
  });
});

describe("edit size ceiling", () => {
  it("keeps a ten megabyte file editable and refuses one byte more", () => {
    expect(exceedsEditByteLimit(10 * 1024 * 1024)).toBe(false);
    expect(exceedsEditByteLimit(10 * 1024 * 1024 + 1)).toBe(true);
    expect(exceedsEditByteLimit(undefined)).toBe(false);
  });
});
