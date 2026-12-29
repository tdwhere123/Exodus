import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  type ExecutionCallerContext,
} from "@exodus/contracts/access";
import type {
  DocumentExtensionRequest,
  DocumentExtensionResponse,
} from "@exodus/contracts/observation";
import {
  BindingId,
  type BotId,
  Revision,
  SourceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  buildDocumentPackage,
  type DocumentPackage,
} from "@exodus/observation-core/documentPackage";
import type { DocumentServiceManifest } from "@exodus/observation-core/extension";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceReadPrincipal } from "../../src/access/disclosure/SourceAuthorization.ts";
import { verifyHumanOperatePrincipal } from "../../src/access/session/HumanPrincipal.ts";
import { extractDocument } from "../../src/composition/runtime/documentProviders/extract.ts";
import { translateDocument } from "../../src/composition/runtime/documentProviders/translate.ts";
import { makeDocumentServices } from "../../src/composition/runtime/documentServices.ts";
import { makeEditorTranslation } from "../../src/composition/runtime/editorTranslation.ts";
import { makeSourceExtensions } from "../../src/composition/runtime/sourceExtensions.ts";
import {
  makeDocumentExecutor,
  manageDocumentExtensions,
  type DocumentExecutor,
} from "../../src/observation/documentExtensions.ts";
import {
  documentPackageDigest,
  getAuthorizedDocumentPackage,
} from "../../src/observation/documentRegistry.ts";
import * as Sqlite from "../../src/platform/sqlite/Sqlite.ts";
import { mainMessageDigest } from "../../src/source/reader/mainMessageSources.ts";
import { openSourceReader } from "../../src/source/reader/SourceReader.ts";
import { readUnifiedBodyPage } from "../../src/source/reader/UnifiedSourceReader.ts";
import {
  botId,
  grantProject,
  insertBinding,
  layer as authorizationLayer,
  mainCaller,
  otherBotId,
  otherCaller,
  projectA as projectId,
  revokeProject,
  seedMainBot,
  seedOtherBot,
} from "../access/session/Authorization.testkit.ts";
import { startExtensionPublisher } from "./extensionPublisher.testkit.ts";

const officialId = "exodus.markdown";
const thirdPartyId = "vendor.extract";
const incompatibleId = "vendor.extract-v2";
const translatorId = "studio.translator";
const extractService = { name: "document.extract", major: 1 } as const;
const translateService = { name: "document.translate", major: 1 } as const;

const translatorPkg = {
  manifest: {
    apiVersion: 1,
    id: translatorId,
    version: "1.0.0",
    provides: translateService,
    input: extractService,
  },
  title: "Term translator",
  permissions: ["selection", "manualInput"],
  program: {
    apiVersion: 1,
    steps: [
      { op: "replace", find: "Hello", with: "你好" },
      { op: "replace", find: "error", with: "错误" },
    ],
  },
  tests: [{ input: "Hello error", expected: "你好 错误" }],
} as const satisfies DocumentPackage;

const thirdPartyExtractPkg = {
  manifest: {
    apiVersion: 1,
    id: thirdPartyId,
    version: "1.0.0",
    provides: extractService,
    input: "document",
  },
  title: "Third-party extractor",
  permissions: ["selection", "manualInput"],
  program: {
    apiVersion: 1,
    steps: [
      { op: "replace", find: "**", with: "" },
      { op: "replace", find: "warning", with: "error" },
    ],
  },
  tests: [{ input: "**warning**", expected: "error" }],
} as const satisfies DocumentPackage;

const incompatibleExtractPkg = {
  manifest: {
    apiVersion: 1,
    id: incompatibleId,
    version: "2.0.0",
    provides: { name: "document.extract", major: 2 },
    input: "document",
  },
  title: "Incompatible extractor v2",
  permissions: ["selection", "manualInput"],
  program: { apiVersion: 1, steps: [{ op: "uppercase" }] },
  tests: [{ input: "hello", expected: "HELLO" }],
} as const satisfies DocumentPackage;

type ExtensionPin = {
  readonly id: string;
  readonly digest: string;
  readonly revision: number;
};

const owner = verifyHumanOperatePrincipal({
  sessionId: "cross-plugin-owner",
  subject: "owner",
  scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
});

const authRuntime = authorizationLayer.pipe(Layer.provideMerge(NodeServices.layer));

const activateRelease = Effect.fn("CrossPluginAuthTest.activateRelease")(function* <E, R>(
  manage: (input: DocumentExtensionRequest) => Effect.Effect<DocumentExtensionResponse, E, R>,
  id: string,
  version?: string,
) {
  const catalog = yield* manage({ action: "list" });
  if (catalog.kind !== "catalog") throw new Error("Expected extension catalog");
  const entry = catalog.extensions.find((item) => item.id === id);
  const release = version
    ? entry?.releases.find((item) => item.version === version)
    : entry?.releases[0];
  if (!entry || !release) throw new Error(`Missing release for ${id}`);
  const installed = yield* manage({
    action: "install",
    id,
    digest: release.digest,
    expectedRevision: entry.revision,
    acceptPreview: true,
    ...(release.summary ? { acceptSummary: true as const } : {}),
  });
  if (installed.kind !== "catalog") throw new Error(`Install rejected for ${id}`);
  const installedEntry = installed.extensions.find((item) => item.id === id);
  if (!installedEntry) throw new Error(`Missing installed entry for ${id}`);
  const enabled = yield* manage({
    action: "enable",
    id,
    expectedRevision: installedEntry.revision,
  });
  if (enabled.kind !== "catalog") throw new Error(`Enable rejected for ${id}`);
  const enabledEntry = enabled.extensions.find((item) => item.id === id);
  if (!enabledEntry) throw new Error(`Missing enabled entry for ${id}`);
  return { id, digest: release.digest, revision: enabledEntry.revision } satisfies ExtensionPin;
});

const grantExtension = Effect.fn("CrossPluginAuthTest.grantExtension")(function* (
  executor: DocumentExecutor["Service"],
  pin: ExtensionPin,
  targetBotId: BotId,
) {
  const granted = yield* manageDocumentExtensions(
    owner,
    { action: "grant", id: pin.id, botId: targetBotId, expectedRevision: pin.revision },
    executor,
  );
  if (granted.kind !== "catalog") throw new Error(`Grant rejected for ${pin.id}`);
  const entry = granted.extensions.find((item) => item.id === pin.id);
  if (!entry) throw new Error(`Missing granted entry for ${pin.id}`);
  return { ...pin, revision: entry.revision } satisfies ExtensionPin;
});

const openProjectReader = Effect.fn("CrossPluginAuthTest.openProjectReader")(function* (
  caller: SourceReadPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* openSourceReader({
    caller,
    readBodyPage: (source, range) =>
      readUnifiedBodyPage(source, range).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.map((page) =>
          page.kind === "digest_mismatch" ? ({ kind: "revision_mismatch" } as const) : page,
        ),
      ),
  });
});

const seedProjectDocument = Effect.fn("CrossPluginAuthTest.seedProjectDocument")(function* (
  contents: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "cross-plugin-doc-" }),
  );
  const relativePath = "sample.md";
  yield* fs.writeFileString(path.join(root, relativePath), contents);
  const at = DateTime.formatIso(yield* DateTime.now);
  const docSourceId = SourceId.make("source:cross-plugin-doc");
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Cross-plugin Docs', ${root}, '[]', ${at}, ${at})
  `;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
    ) VALUES (
      ${docSourceId}, 'project', ${projectId}, 'project_file',
      ${projectId}, ${relativePath}, 'user', null,
      1, ${mainMessageDigest(contents)}, 'committed', ${at}, null
    )
  `;
  return {
    sourceRef: docSourceId,
    revision: Revision.make(1),
    cursor: null,
    limit: 512,
  } as const;
});

it.live(
  "swaps official document.extract to a compatible third-party provider without editing the translate consumer and rejects missing or incompatible versions",
  () =>
    Effect.gen(function* () {
      const { config, withdraw } = yield* startExtensionPublisher(
        [translatorPkg, thirdPartyExtractPkg, incompatibleExtractPkg],
        true,
      );
      const executor = yield* makeDocumentExecutor();
      const manage = (input: DocumentExtensionRequest) =>
        manageDocumentExtensions(owner, input, executor).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, config),
        );
      const discovered = yield* manage({ action: "discover" });
      if (discovered.kind !== "catalog") throw new Error("Discovery failed");

      const consumer = yield* activateRelease(manage, translatorId);
      const sampleInput = "# **Hello** warning";
      const preview = (provider?: ExtensionPin) =>
        manage({
          action: "preview",
          id: consumer.id,
          digest: consumer.digest,
          expectedRevision: consumer.revision,
          text: sampleInput,
          ...(provider ? { provider } : {}),
        });

      // Missing upstream provider produces an explicit typed rejection.
      expect(yield* preview()).toEqual({ kind: "rejected", reason: "missing" });

      // Incompatible major version produces an explicit typed rejection (no silent fallback).
      const incompatible = yield* activateRelease(manage, incompatibleId);
      expect(yield* preview(incompatible)).toEqual({ kind: "rejected", reason: "incompatible" });

      // Official bundled document.extract v1 feeds the translate consumer.
      const official = yield* activateRelease(manage, officialId, "1.3.0");
      expect(yield* preview(official)).toMatchObject({
        kind: "preview",
        text: "你好 warning",
      });

      // Swapping explicitly to a compatible 3rd-party v1 provider keeps the consumer pin untouched.
      const thirdParty = yield* activateRelease(manage, thirdPartyId);
      expect(yield* preview(thirdParty)).toMatchObject({
        kind: "preview",
        text: "# 你好 错误",
      });

      // Uninstalling the official provider immediately rejects its stale pin without affecting the new provider.
      yield* manage({ action: "uninstall", id: official.id, expectedRevision: official.revision });
      expect(yield* preview(official)).toEqual({ kind: "rejected", reason: "conflict" });
      expect(yield* preview(thirdParty)).toMatchObject({
        kind: "preview",
        text: "# 你好 错误",
      });

      // Withdrawing the 3rd-party release disables it on discovery and invalidates subsequent previews.
      withdraw(thirdPartyId, thirdPartyExtractPkg.manifest.version);
      const refreshed = yield* manage({ action: "discover" });
      if (refreshed.kind !== "catalog") throw new Error("Refresh failed");
      expect(refreshed.extensions.find((entry) => entry.id === thirdPartyId)).toMatchObject({
        installedDigest: null,
        enabled: false,
        releases: [{ withdrawn: true }],
      });
      expect(yield* preview(thirdParty)).toEqual({ kind: "rejected", reason: "conflict" });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.live(
  "surfaces typed DocumentServiceError for missing and incompatible extractors in DocumentServices",
  () =>
    Effect.gen(function* () {
      const docs = makeDocumentServices(yield* makeSourceExtensions());
      docs.install(translateDocument, { glossary: { Hello: "你好" } });
      docs.install(
        {
          ...extractDocument,
          id: incompatibleId,
          provides: { name: "document.extract", major: 2 },
        },
        { format: "markdown" },
      );
      const access = { authorize: () => Effect.void, read: Effect.succeed("# Hello") };
      expect(yield* Effect.flip(docs.call(extractService, access))).toMatchObject({
        _tag: "DocumentServiceError",
        service: "document.extract",
        reason: "missing",
      });
      expect(yield* Effect.flip(docs.call(translateService, access))).toMatchObject({
        _tag: "DocumentServiceError",
        service: "document.translate",
        reason: "missing",
      });
      yield* Effect.promise(() =>
        expect(docs.select(translateService, translateDocument.id)).rejects.toThrow("not active"),
      );
      const extractor = docs.install(extractDocument, { format: "markdown" });
      yield* Effect.promise(() => docs.select(extractService, extractDocument.id));
      yield* Effect.promise(() => docs.select(translateService, translateDocument.id));
      yield* Effect.promise(() => extractor.stop());
      expect(yield* Effect.flip(docs.call(translateService, access))).toMatchObject({
        _tag: "DocumentServiceError",
        service: "document.translate",
        reason: "unavailable",
      });
      yield* Effect.promise(() =>
        expect(docs.select(extractService, incompatibleId)).rejects.toMatchObject({
          _tag: "DocumentServiceError",
          service: "document.extract",
          reason: "incompatible",
        }),
      );
    }),
);

it.live(
  "enforces matching dual-Bot permissions across direct UnifiedSourceReader reads and the extract-to-translate chain through swap, revocation, and re-grant",
  () =>
    Effect.gen(function* () {
      const docText = "# **Hello** warning secret-42";
      const docRequest = yield* seedProjectDocument(docText);
      yield* seedMainBot();
      yield* seedOtherBot();
      expect((yield* grantProject("grant-bot-a", { botId })).outcome.kind).toBe("success");
      expect(
        (yield* revokeProject("deny-other-project-reader", {
          botId: otherBotId,
          expectedVersion: null,
        })).outcome.kind,
      ).toBe("success");

      const sql = yield* SqlClient.SqlClient;
      const executor = yield* makeDocumentExecutor();
      const translation = yield* makeEditorTranslation(yield* makeSourceExtensions(), executor);
      const manage = (input: DocumentExtensionRequest) =>
        manageDocumentExtensions(owner, input, executor);

      const installLocal = Effect.fn("CrossPluginAuthTest.installLocal")(function* (
        pkg: DocumentPackage,
      ) {
        const json = buildDocumentPackage(pkg);
        const digest = documentPackageDigest(json);
        const installed = yield* manage({
          action: "installLocal",
          id: pkg.manifest.id,
          json,
          digest,
          expectedRevision: 0,
          acceptPreview: true,
        });
        if (installed.kind !== "catalog") throw new Error("Local install rejected");
        const enabled = yield* manage({
          action: "enable",
          id: pkg.manifest.id,
          expectedRevision: 1,
        });
        if (enabled.kind !== "catalog") throw new Error("Local enable rejected");
        const enabledEntry = enabled.extensions.find((item) => item.id === pkg.manifest.id);
        if (!enabledEntry) throw new Error("Missing enabled local entry");
        return {
          id: pkg.manifest.id,
          digest,
          revision: enabledEntry.revision,
        } satisfies ExtensionPin;
      });

      const readViaChain = Effect.fn("CrossPluginAuthTest.readViaChain")(function* (
        caller: ExecutionCallerContext,
        consumerPin: ExtensionPin,
        providerPin: ExtensionPin,
      ) {
        const reader = yield* openProjectReader(caller);
        const initial = yield* reader.read(docRequest);
        if (initial.kind !== "page") return { kind: initial.kind } as const;
        const [consumerJson, providerJson] = yield* Effect.forEach(
          [consumerPin, providerPin],
          (pin) => getAuthorizedDocumentPackage({ ...pin, botId: caller.botId }),
        );
        if (!consumerJson || !providerJson) return { kind: "unauthorized" } as const;
        const run = translation.prepare(consumerJson, providerJson, false);
        if (!run) return { kind: "incompatible" } as const;
        const stillAuthorized = Effect.gen(function* () {
          const current = yield* reader.read(docRequest);
          if (current.kind !== "page") return false;
          const [liveConsumer, liveProvider] = yield* Effect.forEach(
            [consumerPin, providerPin],
            (pin) => getAuthorizedDocumentPackage({ ...pin, botId: caller.botId }),
          );
          return liveConsumer === consumerJson && liveProvider === providerJson;
        }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.orElseSucceed(() => false),
        );
        const text = yield* run(initial.text, stillAuthorized);
        return text === null
          ? ({ kind: "unauthorized" } as const)
          : ({ kind: "page", text } as const);
      });

      const readerA = yield* openProjectReader(mainCaller);
      const readerB = yield* openProjectReader(otherCaller);
      expect(yield* readerA.read(docRequest)).toMatchObject({ kind: "page", text: docText });
      expect(yield* readerB.read(docRequest)).toEqual({ kind: "unauthorized" });

      const officialInstalled = yield* activateRelease(manage, officialId, "1.3.0");
      const consumerInstalled = yield* installLocal(translatorPkg);
      const consumerA = yield* grantExtension(executor, consumerInstalled, botId);

      // Missing upstream grant for Bot A blocks the chain even when consumer and document are allowed.
      expect(yield* readViaChain(mainCaller, consumerA, officialInstalled)).toEqual({
        kind: "unauthorized",
      });

      const officialA = yield* grantExtension(executor, officialInstalled, botId);
      expect(yield* readViaChain(mainCaller, consumerA, officialA)).toEqual({
        kind: "page",
        text: "你好 warning secret-42",
      });
      expect(yield* readViaChain(otherCaller, consumerA, officialA)).toEqual({
        kind: "unauthorized",
      });

      // Swap to compatible 3rd-party provider without touching the consumer pin or grants.
      const thirdPartyInstalled = yield* installLocal(thirdPartyExtractPkg);
      expect(yield* readViaChain(mainCaller, consumerA, thirdPartyInstalled)).toEqual({
        kind: "unauthorized",
      });
      const thirdPartyA = yield* grantExtension(executor, thirdPartyInstalled, botId);
      expect(yield* readViaChain(mainCaller, consumerA, thirdPartyA)).toEqual({
        kind: "page",
        text: "# 你好 错误 secret-42",
      });
      expect(yield* readViaChain(otherCaller, consumerA, thirdPartyA)).toEqual({
        kind: "unauthorized",
      });

      // Uninstall official provider; only the new compatible provider remains valid.
      yield* manage({
        action: "uninstall",
        id: officialA.id,
        expectedRevision: officialA.revision,
      });
      expect(yield* readViaChain(mainCaller, consumerA, officialA)).toEqual({
        kind: "unauthorized",
      });
      expect(yield* readViaChain(mainCaller, consumerA, thirdPartyA)).toEqual({
        kind: "page",
        text: "# 你好 错误 secret-42",
      });

      // Revoking Bot A's upstream extension grant blocks chain retries while direct read stays allowed.
      const revoked = yield* manage({
        action: "revoke",
        id: thirdPartyA.id,
        botId,
        expectedRevision: thirdPartyA.revision,
      });
      if (revoked.kind !== "catalog") throw new Error("Extension revoke rejected");
      expect(yield* readerA.read(docRequest)).toMatchObject({ kind: "page", text: docText });
      expect(yield* readViaChain(mainCaller, consumerA, thirdPartyA)).toEqual({
        kind: "unauthorized",
      });

      // Re-granting issues a new revision: old pin stays denied, new pin restores access.
      const revokedEntry = revoked.extensions.find((entry) => entry.id === thirdPartyA.id);
      if (!revokedEntry) throw new Error("Missing revoked entry");
      const regrantedA = yield* grantExtension(
        executor,
        { ...thirdPartyA, revision: revokedEntry.revision },
        botId,
      );
      expect(yield* readViaChain(mainCaller, consumerA, thirdPartyA)).toEqual({
        kind: "unauthorized",
      });
      expect(yield* readViaChain(mainCaller, consumerA, regrantedA)).toEqual({
        kind: "page",
        text: "# 你好 错误 secret-42",
      });

      // Revoking Bot A's project grant immediately blocks both direct and extension-chain reads.
      expect(
        (yield* revokeProject("revoke-bot-a", { botId, expectedVersion: 1 })).outcome.kind,
      ).toBe("success");
      expect(yield* readerA.read(docRequest)).toEqual({ kind: "unauthorized" });
      expect(yield* readViaChain(mainCaller, consumerA, regrantedA)).toEqual({
        kind: "unauthorized",
      });

      // Re-granting keeps the invalidated generation-1 binding denied; a fresh generation-2 binding works.
      expect(
        (yield* grantProject("regrant-bot-a", { botId, expectedVersion: 2 })).outcome.kind,
      ).toBe("success");
      expect(yield* readerA.read(docRequest)).toEqual({ kind: "unauthorized" });
      const renewedCaller: ExecutionCallerContext = {
        ...mainCaller,
        bindingId: BindingId.make("binding:main-renewed"),
        threadId: ThreadId.make("thread:main-renewed"),
        generation: 2,
      };
      yield* insertBinding(renewedCaller);
      const renewedReaderA = yield* openProjectReader(renewedCaller);
      expect(yield* renewedReaderA.read(docRequest)).toMatchObject({ kind: "page", text: docText });
      expect(yield* readViaChain(renewedCaller, consumerA, regrantedA)).toEqual({
        kind: "page",
        text: "# 你好 错误 secret-42",
      });
      expect(yield* readerB.read(docRequest)).toEqual({ kind: "unauthorized" });
      expect(yield* readViaChain(otherCaller, consumerA, regrantedA)).toEqual({
        kind: "unauthorized",
      });
    }).pipe(Effect.provide(authRuntime)),
);

it.live(
  "re-verifies Bot authorization between extract and translate hops and blocks forwarding on in-flight revocation",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedOtherBot();
      const sql = yield* SqlClient.SqlClient;
      const executor = yield* makeDocumentExecutor();
      const manage = (input: DocumentExtensionRequest) =>
        manageDocumentExtensions(owner, input, executor);

      const official = yield* activateRelease(manage, officialId, "1.3.0");
      const officialA = yield* grantExtension(executor, official, botId);

      const consumerJson = buildDocumentPackage(translatorPkg);
      const consumerDigest = documentPackageDigest(consumerJson);
      yield* manage({
        action: "installLocal",
        id: translatorId,
        json: consumerJson,
        digest: consumerDigest,
        expectedRevision: 0,
        acceptPreview: true,
      });
      yield* manage({ action: "enable", id: translatorId, expectedRevision: 1 });
      const consumerA = yield* grantExtension(
        executor,
        { id: translatorId, digest: consumerDigest, revision: 2 },
        botId,
      );

      const docs = makeDocumentServices(yield* makeSourceExtensions());
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const forwarded: string[] = [];

      docs.install(
        {
          ...extractDocument,
          id: officialId,
          activate: () => (text) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
              return text.replace(/^#{1,6}[ \t]+/gm, "").replaceAll("**", "");
            }),
        },
        { format: "markdown" },
      );
      docs.install(
        {
          ...translateDocument,
          id: translatorId,
          activate: (config, context) => {
            const run = translateDocument.activate(config, context);
            return (text) => {
              forwarded.push(text);
              return run(text);
            };
          },
        },
        { glossary: { Hello: "你好" } },
      );
      yield* Effect.promise(() => docs.select(extractService, officialId));
      yield* Effect.promise(() => docs.select(translateService, translatorId));

      const callerAccess = (targetBotId: BotId, extractPin: ExtensionPin) => ({
        authorize: (manifest: DocumentServiceManifest) => {
          const pin = manifest.id === officialId ? extractPin : consumerA;
          return getAuthorizedDocumentPackage({ ...pin, botId: targetBotId }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.flatMap((json) =>
              json === undefined ? Effect.fail("denied" as const) : Effect.void,
            ),
          );
        },
        read: Effect.succeed("# **Hello**"),
      });

      // Bot B is denied immediately with zero forwarding.
      expect(
        yield* Effect.flip(docs.call(translateService, callerAccess(otherBotId, officialA))),
      ).toBe("denied");
      expect(forwarded).toEqual([]);

      // Revoke Bot A's upstream grant while extraction is in flight.
      const pending = yield* docs
        .call(translateService, callerAccess(botId, officialA))
        .pipe(Effect.result, Effect.forkScoped);
      yield* Deferred.await(entered);
      const revoked = yield* manage({
        action: "revoke",
        id: officialId,
        botId,
        expectedRevision: officialA.revision,
      });
      if (revoked.kind !== "catalog") throw new Error("Revoke rejected");
      yield* Deferred.succeed(release, undefined);

      expect(yield* Fiber.join(pending)).toMatchObject({ _tag: "Failure", failure: "denied" });
      expect(forwarded).toEqual([]);
      expect(yield* Effect.flip(docs.call(translateService, callerAccess(botId, officialA)))).toBe(
        "denied",
      );

      // Re-granting restores forwarding only under the new revision pin.
      const revokedEntry = revoked.extensions.find((entry) => entry.id === officialId);
      if (!revokedEntry) throw new Error("Missing revoked official entry");
      const regrantedA = yield* grantExtension(
        executor,
        { ...officialA, revision: revokedEntry.revision },
        botId,
      );
      expect(yield* Effect.flip(docs.call(translateService, callerAccess(botId, officialA)))).toBe(
        "denied",
      );
      expect(yield* docs.call(translateService, callerAccess(botId, regrantedA))).toBe("你好");
      expect(forwarded).toEqual(["Hello"]);
    }).pipe(Effect.provide(authRuntime)),
);
