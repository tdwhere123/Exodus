import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import type {
  DocumentExtensionRequest,
  DocumentExtensionResponse,
} from "@exodus/contracts/observation";
import { parseDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { isVerifiedHumanOperatePrincipal } from "../access/session/HumanPrincipal.ts";
import type { VerifiedHumanPrincipal } from "../protocol/command/CommandDispatcher.ts";
import { referenceId } from "./documentReference.ts";
import {
  acceptsDocumentIdentity,
  bundledDocuments,
  changeDocumentExtension,
  documentPackageDigest,
  getDocumentPackage,
  listDocumentExtensions,
} from "./documentRegistry.ts";

type Worker = typeof import("../platform/process/documentWorker.ts").runDocumentWorker;

export class DocumentExecutor extends Context.Service<
  DocumentExecutor,
  {
    readonly execute: (
      input: Parameters<Worker>[0],
    ) => Effect.Effect<Effect.Success<ReturnType<Worker>>, { readonly reason: string }>;
  }
>()("@exodus/server/observation/documentExtensions/DocumentExecutor") {}

// Workers share the host process. Bound concurrent heaps without creating a waiting queue.
export const makeDocumentExecutor = Effect.fn("DocumentExecutor.open")(function* () {
  const slot = yield* Semaphore.make(1);
  return DocumentExecutor.of({
    execute: Effect.fn("DocumentExecutor.execute")(function* (input) {
      const result = yield* Effect.tryPromise({
        try: () => import("../platform/process/documentWorker.ts"),
        catch: () => ({ reason: "unavailable" }),
      }).pipe(
        Effect.flatMap((worker) => worker.runDocumentWorker(input)),
        slot.withPermitsIfAvailable(1),
      );
      if (Option.isNone(result)) return yield* Effect.fail({ reason: "busy" });
      return result.value;
    }),
  });
});

export const manageDocumentExtensions = Effect.fn("DocumentExtensions.manage")(function* (
  principal: VerifiedHumanPrincipal | undefined,
  request: DocumentExtensionRequest,
  executor: DocumentExecutor["Service"],
) {
  if (
    !isVerifiedHumanOperatePrincipal(principal) ||
    !principal.scopes.includes(AuthSettingsWriteScope)
  ) {
    return { kind: "rejected", reason: "permission_denied" } as const;
  }
  if (request.action === "preview") {
    // The input belongs to this one human call. No file handles or Bot grants.
    const active = Effect.map(
      listDocumentExtensions(request.id),
      ([entry]) =>
        entry?.enabled &&
        entry.revision === request.expectedRevision &&
        entry.installedDigest === request.digest &&
        entry.releases.some(
          (release) =>
            release.digest === request.digest && !release.withdrawn && release.preview === true,
        ),
    );
    if (!(yield* active)) return { kind: "rejected", reason: "conflict" } as const;
    const json = yield* getDocumentPackage(request.digest, request.id);
    const reply = yield* executor.execute({ operation: "run", json, text: request.text });
    if (reply._tag !== "run" || !(yield* active))
      return { kind: "rejected", reason: "conflict" } as const;
    return { kind: "preview", text: reply.text, workUnits: reply.usage.workUnits } as const;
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
        ...(pkg.permissions[1] ? { preview: true as const } : {}),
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
  }
  if (input.action !== "list") yield* changeDocumentExtension(input);
  // Browsing the bundled catalog never installs a package or reserves a revision.
  const stored = yield* listDocumentExtensions();
  const installed = stored.find((entry) => entry.id === referenceId);
  const reference = {
    id: referenceId,
    revision: installed?.revision ?? 0,
    installedDigest: installed?.installedDigest ?? null,
    enabled: installed?.enabled ?? false,
    botIds: installed?.botIds ?? [],
    releases: bundledDocuments.map((pkg) => pkg.release),
  };
  return {
    kind: "catalog",
    extensions: [reference, ...stored.filter((entry) => entry.id !== referenceId)],
  } as const satisfies DocumentExtensionResponse;
});
