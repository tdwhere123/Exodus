// @effect-diagnostics nodeBuiltinImport:off -- Isolated author directories, real local Git blobs and offline npm pack archives.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type { DocumentExtensionRequest } from "@exodus/contracts/observation";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { verifyHumanOperatePrincipal } from "../../src/access/session/HumanPrincipal.ts";
import {
  advancePublication,
  publication,
  verifyPublication,
} from "../../src/observation/catalog/publication.ts";
import {
  makeDocumentExecutor,
  manageDocumentExtensions,
} from "../../src/observation/documentExtensions.ts";
import { listDocumentExtensions } from "../../src/observation/documentRegistry.ts";
import * as Sqlite from "../../src/platform/sqlite/Sqlite.ts";
import { startExtensionPublisher } from "./extensionPublisher.testkit.ts";

const id = "author.warnings";
const pkg = {
  manifest: {
    apiVersion: 1,
    id,
    version: "1.0.0",
    provides: { name: "studio.warnings", major: 2 },
    input: "document",
  },
  title: "Warnings",
  view: "lines",
  permissions: ["selection", "manualInput"],
  program: { apiVersion: 1, steps: [{ op: "keepLines", contains: "WARN" }] },
  tests: [{ input: "OK\nWARN disk", expected: "WARN disk" }],
} as const;

const catalogHost = Effect.fn("CatalogTest.host")(function* (
  config: ConfigProvider.ConfigProvider,
) {
  const owner = verifyHumanOperatePrincipal({
    sessionId: "extension-source-owner",
    subject: "owner",
    scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
  });
  const executor = yield* makeDocumentExecutor();
  const manage = (input: DocumentExtensionRequest) =>
    manageDocumentExtensions(owner, input, executor).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, config),
    );
  const catalog = yield* manage({ action: "discover" });
  if (catalog.kind !== "catalog") throw new Error("Discovery failed");
  const current = catalog.extensions.find((item) => item.id === id);
  const release = current?.releases[0];
  if (!current || !release) throw new Error("Expected a release");
  expect(current.installedDigest).toBeNull();
  const install = manage({
    action: "install",
    id,
    digest: release.digest,
    expectedRevision: current.revision,
    acceptPreview: true,
  });
  return { manage, install, release };
});

it.live("continues local discovery after an unavailable publisher and a broken local package", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "catalog-local-"))),
      (directory) => Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
    );
    NodeFS.writeFileSync(NodePath.join(root, "exodus-extension.json"), buildDocumentPackage(pkg));
    const config = ConfigProvider.fromUnknown({
      EXODUS_EXTENSION_CATALOG_PORT: "1",
      EXODUS_EXTENSION_LOCAL_SOURCES: JSON.stringify([
        { kind: "directory", path: NodePath.join(root, "missing") },
        { kind: "directory", path: root },
      ]),
    });
    const { manage } = yield* catalogHost(config);
    expect(yield* manage({ action: "discover" })).toMatchObject({
      kind: "catalog",
      extensions: expect.arrayContaining([expect.objectContaining({ id })]),
      sources: [{ status: "unavailable" }, { status: "unavailable" }, { status: "refreshed" }],
    });
  }).pipe(Effect.provide(Sqlite.layerMemory), Effect.scoped),
);

it.live("discovers an Ed25519 SDK catalog and applies live withdrawal before approval", () =>
  Effect.gen(function* () {
    const { config, withdraw } = yield* startExtensionPublisher([pkg], true);
    const { install, release } = yield* catalogHost(config);
    expect(release.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+#ed25519=[0-9a-f]{64}$/);
    withdraw(id, pkg.manifest.version);
    expect(yield* Effect.flip(install)).toMatchObject({ reason: "withdrawn" });
    expect((yield* listDocumentExtensions(id))[0]).toMatchObject({
      installedDigest: null,
      releases: [{ withdrawn: true }],
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "pins origin and key, refusing modified, expired, conflicting and older signed snapshots",
  () =>
    Effect.gen(function* () {
      const key = NodeCrypto.generateKeyPairSync("ed25519");
      const encoded = key.publicKey.export({ type: "spki", format: "der" }).toString("base64");
      const origin = "https://catalog.example";
      const source = publication(origin, encoded, undefined)!;
      expect(() => publication("http://catalog.example", encoded, undefined)).toThrow();
      expect(() => publication(origin, undefined, undefined)).toThrow();
      expect(() => publication(origin, encoded, "17859")).toThrow();
      const body = JSON.stringify({
        apiVersion: 1,
        origin,
        sequence: 2,
        expiresAt: 300_000,
        releases: [],
      });
      const sign = (input: string) =>
        NodeCrypto.sign(null, Buffer.from(input), key.privateKey).toString("base64");
      const signature = sign(body);
      expect(() => verifyPublication(source, body + " ", signature, 1)).toThrow();
      expect(() => verifyPublication(source, body, signature, 300_000)).toThrow();
      expect(() =>
        verifyPublication(
          publication("https://other.example", encoded, undefined)!,
          body,
          signature,
          1,
        ),
      ).toThrow();
      const head = verifyPublication(source, body, signature, 1).head!;
      yield* advancePublication(head);
      yield* advancePublication(head);
      for (const value of [
        { ...head, sequence: 1 },
        { ...head, digest: "another" },
      ])
        expect(yield* Effect.flip(advancePublication(value))).toMatchObject({
          reason: "catalog_unavailable",
        });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.live.each(["directory", "git", "npm"] as const)(
  "loads only the configured %s release, revalidating bytes and running no scripts",
  (kind) =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() =>
          NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "extension-artifact-")),
        ),
        (directory) =>
          Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
      );
      const options = {
        cwd: root,
        env: {
          HOME: root,
          TMPDIR: root,
          PATH: yield* Config.String("PATH"),
          GIT_CONFIG_NOSYSTEM: "1",
          npm_config_cache: NodePath.join(root, ".npm"),
        },
        timeout: 10_000,
      };
      const file = NodePath.join(root, "exodus-extension.json");
      NodeFS.writeFileSync(file, buildDocumentPackage(pkg));
      const source: { kind: string; path: string; commit?: string } = { kind, path: root };
      if (kind === "git") {
        const git = (...args: string[]) =>
          NodeChildProcess.execFileSync("git", args, options).toString().trim();
        git("init", "-q");
        git("add", "exodus-extension.json");
        git(
          "-c",
          "user.name=Author",
          "-c",
          "user.email=author@example.invalid",
          "commit",
          "-qm",
          "Release",
        );
        source.commit = git("rev-parse", "HEAD");
        NodeFS.writeFileSync(file, "uncommitted");
      }
      if (kind === "npm") {
        const script = "node -e \"require('fs').writeFileSync('invoked','yes')\"";
        NodeFS.writeFileSync(
          NodePath.join(root, "package.json"),
          JSON.stringify({
            name: "warnings",
            version: "1.0.0",
            files: ["exodus-extension.json"],
            scripts: { prepack: script, install: script },
          }),
        );
        NodeChildProcess.execFileSync(
          "npm",
          ["pack", "--ignore-scripts", "--offline", "--no-audit", "--silent"],
          options,
        );
        source.path = NodePath.join(root, "warnings-1.0.0.tgz");
      }
      const { install, release } = yield* catalogHost(
        ConfigProvider.fromUnknown({ EXODUS_EXTENSION_LOCAL_SOURCES: JSON.stringify([source]) }),
      );
      expect(release.origin).toMatch(new RegExp("^local:" + kind + ":[a-f0-9]{64}$"));
      if (kind === "directory") {
        NodeFS.writeFileSync(file, buildDocumentPackage({ ...pkg, title: "Changed" }));
        expect(yield* Effect.flip(install)).toMatchObject({ reason: "catalog_unavailable" });
        NodeFS.writeFileSync(file, buildDocumentPackage(pkg));
      }
      expect(yield* install).toMatchObject({ kind: "catalog" });
      expect((yield* listDocumentExtensions(id))[0]).toMatchObject({
        installedDigest: release.digest,
        enabled: false,
        botIds: [],
      });
      expect(NodeFS.existsSync(NodePath.join(root, "invoked"))).toBe(false);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
