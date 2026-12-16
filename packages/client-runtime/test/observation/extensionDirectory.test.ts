import { it, expect } from "vite-plus/test";
import { BotId } from "@exodus/contracts/protocol/identity";
import { extensionDirectory } from "../../src/observation/index.ts";

it("projects both grant directions from the same native records, retaining flags and tool names", () => {
  const reader = BotId.make("reader");
  const other = BotId.make("other");
  const directory = extensionDirectory({
    host: undefined,
    skills: [],
    skillGrants: undefined,
    packages: [
      {
        id: "studio.docs",
        revision: 4,
        enabled: false,
        installedDigest: "a".repeat(64),
        botIds: [reader],
        releases: [],
      },
    ],
    servers: [
      {
        serverId: "studio.docs",
        endpoint: "https://example.invalid",
        name: "Documents",
        version: 5,
        state: "expired",
        checkedAt: null,
        validUntil: null,
        credentialProvider: null,
        tools: ["find", "read"],
        toolDetails: [
          { name: "find", description: "Search documents", example: "Where is the handbook?" },
        ],
        grants: [
          {
            botId: reader,
            tools: ["find"],
            delegatedWorkers: false,
            automation: true,
            askEveryTime: true,
          },
          { botId: other, tools: ["read"] },
        ],
      },
    ],
  });
  expect(directory.missing).toContain("skillGrants");
  const byBot = directory.grantsForBot(reader);
  expect(byBot.map((grant) => grant.key)).toEqual(["package:studio.docs", "mcp:studio.docs"]);
  const service = directory.grantsForExtension("mcp:studio.docs");
  expect(service[0]).toBe(byBot[1]);
  expect(service).toMatchObject([
    {
      botId: reader,
      tools: ["find"],
      delegatedWorkers: false,
      automation: true,
      askEveryTime: true,
      version: 5,
    },
    { botId: other, tools: ["read"] },
  ]);
  expect(directory.entries[1]).toMatchObject({
    connected: false,
    capabilities: [
      {
        kind: "tool",
        name: "find",
        description: "Search documents",
        example: "Where is the handbook?",
      },
      { kind: "tool", name: "read" },
    ],
  });
});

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
