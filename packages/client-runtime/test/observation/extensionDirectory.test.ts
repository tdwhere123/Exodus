import { it, expect } from "vite-plus/test";
import { extensionDirectory } from "../../src/observation/index.ts";

it("keeps disconnected services, unknown grants and alternate releases distinct from active installs", () => {
  const release = {
    version: "1.0.0",
    title: "Uppercase",
    digest: "a".repeat(64),
    source: "registry",
    provides: { name: "text.upper", major: 1 },
    withdrawn: false,
  } as const;
  const { entries, missing } = extensionDirectory({
    host: undefined,
    skills: [],
    skillGrants: undefined,
    packages: [
      {
        id: "text.upper",
        installedDigest: release.digest,
        revision: 3,
        enabled: false,
        botIds: [],
        releases: [
          { ...release, version: "2.0.0", digest: "b".repeat(64), summary: true },
          release,
          { ...release, digest: "c".repeat(64), withdrawn: true },
        ],
      },
    ],
    servers: [
      {
        serverId: "text.upper",
        endpoint: "https://example.invalid",
        name: "Text",
        state: "expired",
        version: 3,
        tools: [],
        grants: [],
        credentialProvider: null,
        checkedAt: null,
        validUntil: null,
      },
    ],
  });
  expect(missing).toEqual(["bundled", "skillGrants"]);
  expect(entries[0]).toMatchObject({
    kind: "package",
    key: "package:text.upper",
    version: "1.0.0",
    enabled: false,
    installed: true,
    releases: [
      {
        install: { action: "install", expectedRevision: 3, digest: "b".repeat(64) },
        permissions: ["selection", "observationSummary"],
      },
      { installed: true, install: undefined },
      { withdrawn: true, install: undefined },
    ],
  });
  expect(entries[1]).toMatchObject({ key: "mcp:text.upper", connected: false });
});
