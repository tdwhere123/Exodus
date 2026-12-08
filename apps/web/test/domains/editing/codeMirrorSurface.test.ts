import { describe, expect, it } from "vite-plus/test";

import { applyFileNewlines } from "~/domains/editing/codeMirrorSurface";

describe("editor newlines", () => {
  it("keeps other CRLF lines and does not put back a newline the edit removed", () => {
    expect(applyFileNewlines("alpha\r\nbeta\r\n", "alpha!\nbeta\n")).toBe("alpha!\r\nbeta\r\n");
    expect(applyFileNewlines("# Original\n", "indented")).toBe("indented");
  });
});
