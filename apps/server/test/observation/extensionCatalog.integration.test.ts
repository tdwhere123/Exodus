// @effect-diagnostics nodeBuiltinImport:off - The test publisher listens only on loopback.
import * as NodeHttp from "node:http";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type { DocumentExtensionRequest } from "@exodus/contracts/observation";
import { BotId } from "@exodus/contracts/protocol/identity";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { verifyHumanOperatePrincipal } from "../../src/access/session/HumanPrincipal.ts";
import {
  makeDocumentExecutor,
  manageDocumentExtensions,
} from "../../src/observation/documentExtensions.ts";
import {
  documentPackageDigest,
  listDocumentExtensions,
} from "../../src/observation/documentRegistry.ts";
import * as Sqlite from "../../src/platform/sqlite/Sqlite.ts";
import { insertBot } from "../access/session/Authorization.testkit.ts";

const id = "studio.alerts";
function release(version: string, summary: boolean, expected = "WARN disk") {
  const json = buildDocumentPackage({
    manifest: {
      apiVersion: 1,
      id,
      version,
      provides: { name: "studio.warnings", major: 2 },
      input: "document",
    },
    title: "Warnings",
    view: "lines",
    permissions: summary
      ? ["selection", "manualInput", "observationSummary"]
      : ["selection", "manualInput"],
    program: { apiVersion: 1, steps: [{ op: "keepLines", contains: "WARN" }] },
    tests: [{ input: "OK\nWARN disk", expected }],
  });
  return { json, record: { id, version, digest: documentPackageDigest(json), withdrawn: false } };
}

it.live(
  "discovers remote releases and preserves the working installation until an approved upgrade",
  () =>
    Effect.gen(function* () {
      const first = release("1.0.0", false);
      const second = release("2.0.0", true);
      const broken = release("3.0.0", true, "wrong result");
      const releases = [first];
      const { server } = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const http = NodeHttp.createServer((request, response) => {
            response.setHeader("Content-Type", "application/json");
            if (request.url === "/v1/catalog") {
              response.end(
                JSON.stringify({ apiVersion: 1, releases: releases.map((r) => r.record) }),
              );
              return;
            }
            const pkg = releases.find((r) => request.url === "/v1/packages/" + r.record.digest);
            if (!pkg || pkg.record.withdrawn) response.writeHead(404).end();
            else response.end(pkg.json);
          });
          await new Promise<void>((resolve, reject) => {
            http.once("error", reject);
            http.listen(0, "127.0.0.1", resolve);
          });
          return { server: http };
        }),
        ({ server }) =>
          server.listening ? Effect.promise(() => server[Symbol.asyncDispose]()) : Effect.void,
      );
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a loopback port");
      const config = ConfigProvider.fromUnknown({
        EXODUS_EXTENSION_CATALOG_PORT: String(address.port),
      });
      const owner = verifyHumanOperatePrincipal({
        sessionId: "catalog-owner",
        subject: "owner",
        scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      const executor = yield* makeDocumentExecutor();
      const manage = (input: DocumentExtensionRequest) =>
        manageDocumentExtensions(owner, input, executor).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, config),
        );
      const state = Effect.fn("CatalogTest.state")(function* (input: DocumentExtensionRequest) {
        const result = yield* manage(input);
        const item =
          result.kind === "catalog" && result.extensions.find((entry) => entry.id === id);
        if (!item) throw new Error("Expected a discovered package");
        return item;
      });
      const discover = { action: "discover" } as const;
      expect(yield* manageDocumentExtensions(undefined, discover, executor)).toMatchObject({
        reason: "permission_denied",
      });
      expect(yield* listDocumentExtensions()).toEqual([]);
      let current = yield* state(discover);
      expect(current).toMatchObject({
        installedDigest: null,
        releases: [
          {
            digest: first.record.digest,
            source: "registry",
            origin: "http://127.0.0.1:" + address.port,
          },
        ],
      });
      expect(yield* state(discover)).toEqual(current);
      const install = (pkg: typeof first) =>
        ({
          action: "install",
          id,
          expectedRevision: current.revision,
          digest: pkg.record.digest,
          acceptPreview: true,
        }) as const;
      current = yield* state(install(first));
      current = yield* state({ action: "enable", id, expectedRevision: current.revision });
      const botId = BotId.make("bot:catalog-reader");
      yield* insertBot(botId);
      current = yield* state({ action: "grant", id, expectedRevision: current.revision, botId });

      // Valid manifest, different bytes. A failed refresh must not create a version reservation.
      releases.unshift({ ...second, json: second.json + "\n" });
      expect(yield* Effect.flip(manage(discover))).toMatchObject({ reason: "invalid_release" });
      expect(yield* state({ action: "list" })).toEqual(current);
      releases.splice(0, 1, broken, second);
      current = yield* state(discover);
      expect(yield* Effect.flip(manage(install(second)))).toMatchObject({
        reason: "confirmation_required",
      });
      expect(yield* manage({ ...install(broken), acceptSummary: true })).toMatchObject({
        reason: "tests_failed",
      });
      expect(yield* state({ action: "list" })).toEqual(current);
      expect(current.botIds).toEqual([botId]);
      const preview = () =>
        manage({
          action: "preview",
          id,
          expectedRevision: current.revision,
          digest: first.record.digest,
          text: "ok\nWARN power",
        });
      expect(yield* preview()).toMatchObject({ kind: "preview", text: "WARN power" });

      current = yield* state({ ...install(second), acceptSummary: true });
      expect(current).toMatchObject({
        installedDigest: second.record.digest,
        enabled: false,
        botIds: [],
      });
      current = yield* state(install(first));
      expect(current.installedDigest).toBe(first.record.digest);
      current = yield* state({ action: "uninstall", id, expectedRevision: current.revision });
      expect(current.installedDigest).toBeNull();
      current = yield* state({ ...install(second), acceptSummary: true });
      second.record.withdrawn = true;
      current = yield* state(discover);
      expect(current).toMatchObject({ installedDigest: null, enabled: false, botIds: [] });
      expect(yield* Effect.flip(manage(install(second)))).toMatchObject({ reason: "withdrawn" });
      current = yield* state(install(first));
      current = yield* state({ action: "enable", id, expectedRevision: current.revision });
      yield* Effect.promise(() => server[Symbol.asyncDispose]());
      expect(yield* Effect.flip(manage(discover))).toMatchObject({ reason: "catalog_unavailable" });
      expect(yield* preview()).toMatchObject({ kind: "preview", text: "WARN power" });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
