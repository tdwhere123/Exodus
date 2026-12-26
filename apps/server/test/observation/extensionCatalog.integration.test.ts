// @effect-diagnostics nodeBuiltinImport:off - The test publisher listens only on loopback.
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type { DocumentExtensionRequest } from "@exodus/contracts/observation";
import { BotId, ConversationId, RunId } from "@exodus/contracts/protocol/identity";
import { extensionAssistant } from "../../src/observation/extensionRequests.ts";
import {
  buildDocumentPackage,
  parseDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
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
import { startExtensionPublisher } from "./extensionPublisher.testkit.ts";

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
  "reopens a marketplace installation offline and durably uninstalls it without restoring grants",
  () =>
    Effect.gen(function* () {
      const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "marketplace-restart-",
      });
      const filename = (yield* Path.Path).join(directory, "host.sqlite");
      const owner = verifyHumanOperatePrincipal({
        sessionId: "marketplace-owner",
        subject: "owner",
        scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      const pkg = release("1.0.0", false);
      const digest = pkg.record.digest;
      const botId = BotId.make("bot:durable-marketplace");
      const { config, revision } = yield* Effect.gen(function* () {
        const { config } = yield* startExtensionPublisher([parseDocumentPackage(pkg.json)]);
        const revision = yield* Effect.gen(function* () {
          const executor = yield* makeDocumentExecutor();
          const manage = (input: DocumentExtensionRequest) =>
            manageDocumentExtensions(owner, input, executor).pipe(
              Effect.provideService(ConfigProvider.ConfigProvider, config),
            );
          const state = Effect.fn("MarketplaceRestart.state")(function* (
            input: DocumentExtensionRequest,
          ) {
            const response = yield* manage(input);
            if (response.kind !== "catalog") throw new Error("Expected marketplace catalog");
            const entry = response.extensions.find((item) => item.id === id);
            if (!entry) throw new Error("Expected published extension");
            return entry;
          });
          yield* insertBot(botId);
          let installed = yield* state({ action: "discover" });
          installed = yield* state({
            action: "install",
            id,
            digest,
            expectedRevision: installed.revision,
            acceptPreview: true,
          });
          installed = yield* state({ action: "enable", id, expectedRevision: installed.revision });
          installed = yield* state({
            action: "grant",
            id,
            botId,
            expectedRevision: installed.revision,
          });
          expect(installed).toMatchObject({
            installedDigest: digest,
            enabled: true,
            botIds: [botId],
          });
          return installed.revision;
        }).pipe(Effect.provide(Sqlite.layerFromPath(filename)));
        return { config, revision };
      }).pipe(Effect.scoped);
      // The publishing process has exited; only this Host's SQLite checkpoint remains.
      for (const installed of [true, false]) {
        yield* Effect.gen(function* () {
          const executor = yield* makeDocumentExecutor();
          const manage = (input: DocumentExtensionRequest) =>
            manageDocumentExtensions(owner, input, executor).pipe(
              Effect.provideService(ConfigProvider.ConfigProvider, config),
            );
          const preview = {
            action: "preview",
            id,
            digest,
            expectedRevision: revision,
            text: "WARN disk",
          } as const;
          if (installed) {
            expect(yield* manage(preview)).toMatchObject({ kind: "preview", text: "WARN disk" });
            yield* manage({ action: "uninstall", id, expectedRevision: revision });
          } else {
            expect(yield* manage(preview)).toMatchObject({ kind: "rejected", reason: "conflict" });
            const [state] = yield* listDocumentExtensions(id);
            expect(state).toMatchObject({
              installedDigest: null,
              enabled: false,
              botIds: [],
              releases: [{ digest }],
            });
          }
        }).pipe(Effect.provide(Sqlite.layerFromPath(filename)));
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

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
      const later = release("4.0.0", false);
      releases.unshift(later, { ...second, json: second.json + "\n" });
      expect(yield* manage(discover)).toMatchObject({
        kind: "catalog",
        sources: [
          { status: "partial", failures: [{ id, version: "2.0.0", reason: "invalid_release" }] },
        ],
      });
      const partial = yield* state({ action: "list" });
      expect(partial).toMatchObject({
        installedDigest: first.record.digest,
        enabled: true,
        botIds: [botId],
      });
      expect(partial.releases.some((item) => item.digest === later.record.digest)).toBe(true);
      releases.splice(0, releases.length, broken, second, first);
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
      expect(yield* manage(discover)).toMatchObject({
        kind: "catalog",
        sources: [{ status: "unavailable" }],
      });
      expect(
        yield* extensionAssistant(
          { action: "search", query: "Warnings" },
          {
            botId,
            conversationId: ConversationId.make("search"),
            runId: RunId.make("offline-search"),
          },
          executor,
          Effect.succeed(true),
        ).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, config),
          Effect.timeout("1 second"),
        ),
      ).toMatchObject({
        kind: "matches",
        items: expect.arrayContaining([expect.objectContaining({ id })]),
        sources: [{ status: "not_refreshed" }],
      });
      expect(yield* preview()).toMatchObject({ kind: "preview", text: "WARN power" });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
