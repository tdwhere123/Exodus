import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  parseExodusProjectFile,
  ExodusProjectFileFromJson,
} from "../../src/projects/exodusProjectFile.ts";

const decodeJson = Schema.decodeUnknownSync(ExodusProjectFileFromJson);

describe("ExodusProjectFileFromJson", () => {
  it("decodes lenient JSONC with comments and trailing commas", () => {
    const decoded = decodeJson(`{
      // team scripts
      "iconPath": "assets/logo.svg",
      "scripts": [
        { "name": "Dev", "command": "pnpm dev", "stopOnSettle": true, },
      ],
    }`);

    expect(decoded.iconPath).toBe("assets/logo.svg");
    expect(decoded.scripts?.[0]).toEqual({ name: "Dev", command: "pnpm dev", stopOnSettle: true });
  });
});

describe("parseExodusProjectFile", () => {
  it("reads project defaults from JSONC with a URL in a block comment", () => {
    expect(
      parseExodusProjectFile(`{
        /* See https://example.com/schema/exodus.json */
        "defaultThreadEnvMode": "worktree"
      }`),
    ).toEqual({ defaultThreadEnvMode: "worktree" });
  });
});
