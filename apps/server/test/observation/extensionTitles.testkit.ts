import { vi } from "vite-plus/test";
import { expect } from "@effect/vitest";
import type { BotId } from "@exodus/contracts/protocol/identity";
import type { DocumentExtensionRequest } from "@exodus/contracts/observation";
import {
  manageDocumentExtensions,
  type DocumentExecutor,
} from "../../src/observation/documentExtensions.ts";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { verifyHumanOperatePrincipal } from "../../src/access/session/HumanPrincipal.ts";
import {
  documentPackageDigest,
  getAuthorizedDocumentPackage,
} from "../../src/observation/documentRegistry.ts";
import { startExtensionPublisher } from "./extensionPublisher.testkit.ts";
const owner = verifyHumanOperatePrincipal({
  sessionId: "extension-owner",
  subject: "owner",
  scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
});
export const titleSources = ["bundled", "registry", "personal"] as const;
export const installTitleTransform = Effect.fn("TitleFixture.install")(function* (
  source: (typeof titleSources)[number],
  botId: BotId,
  documents: DocumentExecutor["Service"],
) {
  const id =
    source === "bundled" ? "exodus.markdown" : source === "registry" ? "studio.upper" : "bot.lower";
  let catalogConfig = yield* ConfigProvider.ConfigProvider;
  const manage = (request: DocumentExtensionRequest) =>
    manageDocumentExtensions(owner, request, documents).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, catalogConfig),
    );
  let revision = 0;
  const catalog = Effect.fn("ExtensionObservation.catalog")(function* (
    request: DocumentExtensionRequest,
  ) {
    const result = yield* manage(request);
    if (result.kind !== "catalog") throw new Error("Expected catalog, got " + result.kind);
    const state = result.extensions.find((entry) => entry.id === id);
    if (!state) throw new Error("Missing extension");
    revision = state.revision;
    return state;
  });
  let digest: string;
  const acceptance = {
    acceptSummary: true,
    ...(source === "bundled" ? { acceptPreview: true as const } : {}),
  } as const;
  if (source === "bundled") {
    const state = yield* catalog({ action: "list" });
    const release = state.releases.find((entry) => entry.version === "1.2.0");
    if (!release) throw new Error("Missing bundled release");
    digest = release.digest;
  } else {
    const pkg = {
      manifest: {
        apiVersion: 1,
        id,
        version: "1.0.0",
        provides: { name: id, major: 1 },
        input: "document",
      },
      title: "Change title case",
      permissions: ["selection", "observationSummary"],
      program: {
        apiVersion: 1,
        steps: [{ op: source === "registry" ? "uppercase" : "lowercase" }],
      },
      tests: [{ input: "Hello", expected: source === "registry" ? "HELLO" : "hello" }],
    } as const;
    if (source === "registry") {
      const publisher = yield* startExtensionPublisher([pkg]);
      catalogConfig = publisher.config;
      const state = yield* catalog({ action: "discover" });
      const release = state.releases.find((entry) => entry.version === pkg.manifest.version);
      if (!release) throw new Error("Missing registry release");
      expect(release.source).toBe("registry");
      digest = release.digest;
    } else {
      const json = buildDocumentPackage(pkg);
      const trial = yield* manage({ action: "inspect", json });
      if (trial.kind !== "trial" || !trial.passed) throw new Error("Expected a passing package");
      digest = trial.digest;
      expect(
        yield* Effect.flip(
          manage({ action: "installLocal", id, json, digest, expectedRevision: revision }),
        ),
      ).toMatchObject({ reason: "confirmation_required" });
      yield* catalog({
        action: "installLocal",
        id,
        json,
        digest,
        expectedRevision: revision,
        ...acceptance,
      });
    }
  }
  const install = () =>
    catalog({ action: "install", id, digest, expectedRevision: revision, ...acceptance });
  if (source !== "personal") yield* install();
  const enabled = yield* catalog({ action: "enable", id, expectedRevision: revision });
  expect(enabled.releases.find((release) => release.digest === digest)).toMatchObject({
    source,
    summary: true,
  });
  expect(
    yield* getAuthorizedDocumentPackage({ id, digest, revision, botId, summary: true }),
  ).toBeUndefined();
  yield* catalog({ action: "grant", id, botId, expectedRevision: revision });
  const summaryTransform = { id, digest, revision };
  return {
    summaryTransform,
    install,
    change: (action: "revoke" | "enable" | "grant" | "uninstall") =>
      catalog(
        action === "revoke" || action === "grant"
          ? { action, id, botId, expectedRevision: revision }
          : { action, id, expectedRevision: revision },
      ),
  };
});

// Windows filenames cannot contain **. An unchanged title alone cannot prove that
// the installed Markdown service ran. Observe only successful worker results.
export const observeTitles = Effect.fn("TitleFixture.observe")(function* (
  executor: DocumentExecutor["Service"],
) {
  const results: { digest: string; input: string; output: string }[] = [];
  // Observe the shared instance so the production scheduler and explicit drain are both covered.
  const execute = executor.execute;
  const spy = vi.spyOn(executor, "execute").mockImplementation((request) =>
    execute(request).pipe(
      Effect.tap((reply) =>
        Effect.sync(() => {
          if (request.operation === "run" && reply._tag === "run")
            results.push({
              digest: documentPackageDigest(request.json),
              input: request.text,
              output: reply.text,
            });
        }),
      ),
    ),
  );
  yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()));
  return results;
});
