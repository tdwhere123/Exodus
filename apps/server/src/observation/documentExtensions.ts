import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import { RichComponentId } from "@exodus/contracts/content";
import type {
  DocumentExtensionRequest,
  DocumentExtensionResponse,
} from "@exodus/contracts/observation";
import {
  documentCapabilities,
  acceptsServiceInput,
  parseDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import {
  isVerifiedHumanPrincipal,
  isVerifiedHumanOperatePrincipal,
} from "../access/session/HumanPrincipal.ts";
import type { VerifiedHumanPrincipal } from "../protocol/command/CommandDispatcher.ts";
import { manageInstallRequests } from "./extensionRequests.ts";
import { referenceId } from "./documentReference.ts";
import {
  discoverExtensions,
  checkPublishedVersion,
  unrefreshedExtensionSources,
} from "./extensionCatalog.ts";
import {
  acceptsDocumentIdentity,
  availableDocumentExtensions,
  bundledDocuments,
  changeDocumentExtension,
  documentPackageDigest,
  getDocumentPackage,
  listDocumentExtensions,
} from "./documentRegistry.ts";

import type { DocumentOperations } from "../platform/process/documentWorker.ts";
export class DocumentExecutor extends Context.Service<DocumentExecutor, DocumentOperations>()(
  "@exodus/server/observation/documentExtensions/DocumentExecutor",
) {}

// Workers share the host process. Bound concurrent heaps without creating a waiting queue.
const DEFAULT_DOCUMENT_EXECUTOR_CONCURRENCY = 4;

export const makeDocumentExecutor = Effect.fn("DocumentExecutor.open")(function* (options?: {
  readonly maxConcurrency?: number;
  readonly runWorker?: DocumentOperations["execute"];
}) {
  const limit = Math.max(
    1,
    Math.floor(options?.maxConcurrency ?? DEFAULT_DOCUMENT_EXECUTOR_CONCURRENCY),
  );
  const slot = yield* Semaphore.make(limit);
  const runWorker: DocumentOperations["execute"] =
    options?.runWorker ??
    ((input) =>
      Effect.tryPromise({
        try: () => import("../platform/process/documentWorker.ts"),
        catch: () => ({ reason: "unavailable" }),
      }).pipe(Effect.flatMap((worker) => worker.runDocumentWorker(input))));
  return DocumentExecutor.of({
    execute: Effect.fn("DocumentExecutor.execute")(function* (input) {
      const result = yield* runWorker(input).pipe(slot.withPermitsIfAvailable(1));
      if (Option.isNone(result)) return yield* Effect.fail({ reason: "busy" });
      return result.value;
    }),
  });
});

export const layerDocumentExecutor = Layer.effect(DocumentExecutor, makeDocumentExecutor());

function previewResult(
  component: ReturnType<typeof parseDocumentPackage>["component"],
  text: string,
  workUnits: number,
) {
  const id = RichComponentId.make("extension-result");
  if (component === "text")
    return {
      kind: "preview",
      text,
      workUnits,
      component: ["text", { id, text, copyable: true }],
    } as const;
  if (component === "badge") {
    if (!text.trim() || text.length > 128 || /[\p{Cc}\p{Cf}]/u.test(text))
      return { kind: "rejected", reason: "invalid_output" } as const;
    return {
      kind: "preview",
      text,
      workUnits,
      component: ["badge", { id, label: text.trim() }],
    } as const;
  }
  return { kind: "preview", text, workUnits } as const;
}

const extensionCatalog = Effect.fn("DocumentExtensions.catalog")(function* (
  principal: VerifiedHumanPrincipal,
) {
  const extensions = yield* availableDocumentExtensions();
  const manage =
    isVerifiedHumanOperatePrincipal(principal) && principal.scopes.includes(AuthSettingsWriteScope);
  // Read-only sessions see installed metadata, never private drafts, grants or package bytes.
  return {
    kind: "catalog",
    extensions: manage
      ? extensions
      : extensions.flatMap((entry) => {
          const releases = entry.releases.filter(
            (release) => release.digest === entry.installedDigest,
          );
          return releases.length
            ? [
                {
                  id: entry.id,
                  revision: entry.revision,
                  installedDigest: entry.installedDigest,
                  enabled: entry.enabled,
                  botIds: [],
                  releases,
                },
              ]
            : [];
        }),
    ...(manage ? { sources: yield* unrefreshedExtensionSources() } : {}),
  } as const;
});

export const manageDocumentExtensions = Effect.fn("DocumentExtensions.manage")(function* (
  principal: VerifiedHumanPrincipal | undefined,
  request: DocumentExtensionRequest,
  executor: DocumentExecutor["Service"] | undefined,
) {
  if (request.action === "list" && isVerifiedHumanPrincipal(principal)) {
    return yield* extensionCatalog(principal);
  }
  if (
    !isVerifiedHumanOperatePrincipal(principal) ||
    !principal.scopes.includes(AuthSettingsWriteScope)
  ) {
    return { kind: "rejected", reason: "permission_denied" } as const;
  }
  if (!executor) return { kind: "rejected", reason: "unavailable" } as const;
  if (request.action === "requests" || request.action === "decide")
    return yield* manageInstallRequests(principal, request, executor);
  if (request.action === "preview") {
    // The input belongs to this one human call. No file handles or Bot grants.
    const pins = [
      ...(request.provider ? [request.provider] : []),
      { ...request, revision: request.expectedRevision },
    ];
    const active = Effect.forEach(pins, (pin) =>
      Effect.map(
        listDocumentExtensions(pin.id),
        ([entry]) =>
          entry?.enabled &&
          entry.revision === pin.revision &&
          entry.installedDigest === pin.digest &&
          entry.releases.some(
            (release) =>
              release.digest === pin.digest && !release.withdrawn && release.preview === true,
          ),
      ),
    ).pipe(Effect.map((checks) => checks.every(Boolean)));
    if (!(yield* active)) return { kind: "rejected", reason: "conflict" } as const;
    const programs = yield* Effect.forEach(pins, (pin) => getDocumentPackage(pin.digest, pin.id));
    const consumer = parseDocumentPackage(programs.at(-1)!);
    if (
      !acceptsServiceInput(
        consumer.manifest,
        request.provider ? parseDocumentPackage(programs[0]!).manifest : undefined,
      )
    )
      return { kind: "rejected", reason: request.provider ? "incompatible" : "missing" } as const;
    let text = request.text;
    let workUnits = 0;
    for (const json of programs) {
      if (!(yield* active)) return { kind: "rejected", reason: "conflict" } as const;
      const reply = yield* executor.execute({ operation: "run", json, text });
      if (reply._tag !== "run" || !(yield* active))
        return { kind: "rejected", reason: "conflict" } as const;
      text = reply.text;
      workUnits += reply.usage.workUnits;
    }
    return previewResult(consumer.component, text, workUnits);
  }
  const bundled =
    "digest" in request
      ? bundledDocuments.find((pkg) => pkg.release.digest === request.digest)
      : undefined;
  if (request.action === "export") {
    return {
      kind: "package",
      json: bundled?.json ?? (yield* getDocumentPackage(request.digest)),
    } as const;
  }
  const input =
    request.action === "install" && request.id === referenceId && bundled
      ? { ...request, action: "installLocal" as const, json: bundled.json }
      : request;
  if (
    input.action === "inspect" ||
    input.action === "publish" ||
    input.action === "installLocal" ||
    input.action === "install"
  ) {
    const json = "json" in input ? input.json : yield* getDocumentPackage(input.digest, input.id);
    const trial = yield* executor.execute({ operation: "trial", json });
    if (trial._tag !== "trial") return { kind: "rejected", reason: "unavailable" } as const;
    if (input.action === "inspect") {
      const pkg = yield* Effect.try({
        try: () => parseDocumentPackage(json),
        catch: () => ({ reason: "invalid_package" }),
      });
      if (!acceptsDocumentIdentity(pkg.manifest.id, json)) {
        return { kind: "rejected", reason: "invalid_package" } as const;
      }
      return {
        kind: "trial",
        ...documentCapabilities(pkg),
        id: pkg.manifest.id,
        digest: documentPackageDigest(json),
        title: pkg.title,
        version: pkg.manifest.version,
        passed: trial.passed,
        tests: trial.tests.length,
        workUnits: trial.usage.workUnits,
      } as const;
    }
    if (!trial.passed) return { kind: "rejected", reason: "tests_failed" } as const;
    if (input.action === "install") yield* checkPublishedVersion(input.id, input.digest);
  }
  const sources = input.action === "discover" ? yield* discoverExtensions() : undefined;
  if (input.action !== "discover" && input.action !== "list") yield* changeDocumentExtension(input);
  return {
    kind: "catalog",
    extensions: yield* availableDocumentExtensions(),
    ...(sources ? { sources } : {}),
  } as const satisfies DocumentExtensionResponse;
});
