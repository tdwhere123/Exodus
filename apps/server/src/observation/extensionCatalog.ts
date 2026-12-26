import {
  DOCUMENT_PACKAGE_BYTES,
  parseDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type { DocumentExtensionResponse } from "@exodus/contracts/observation";
import { localSources, readLocalRelease } from "./catalog/localRelease.ts";
import {
  advancePublication,
  publication,
  verifyPublication,
  type Publication,
} from "./catalog/publication.ts";
import {
  documentPackageDigest,
  listDocumentExtensions,
  syncPublishedVersion,
} from "./documentRegistry.ts";

const unavailable = () => ({ reason: "catalog_unavailable" as const });
type SourceStatus = NonNullable<
  Extract<DocumentExtensionResponse, { kind: "catalog" }>["sources"]
>[number];
const failureReason = (error: object) =>
  "reason" in error && typeof error.reason === "string" ? error.reason : "catalog_unavailable";
const setting = (key: string) =>
  Config.option(Config.String(key)).pipe(
    Effect.map(Option.getOrUndefined),
    Effect.mapError(unavailable),
  );

// Only Host configuration selects publishers. Neither RPC payloads nor packages supply URLs or paths.
const configuredSources = Effect.fn("ExtensionCatalog.sources")(function* (optional = false) {
  const url = yield* setting("EXODUS_EXTENSION_CATALOG_URL");
  const key = yield* setting("EXODUS_EXTENSION_CATALOG_KEY");
  const port = yield* setting("EXODUS_EXTENSION_CATALOG_PORT");
  const json = yield* setting("EXODUS_EXTENSION_LOCAL_SOURCES");
  return yield* Effect.try({
    try: () => {
      const remote = publication(url, key, port);
      const local = localSources(json ?? "[]");
      if (!optional && !remote && local.length === 0) throw new Error("No extension sources");
      return { remote, local };
    },
    catch: unavailable,
  });
});

async function read(origin: string, path: string, signal: AbortSignal) {
  // @effect-diagnostics-next-line globalFetch:off -- Stream the capped response with the enclosing Effect abort signal and reject redirects.
  const response = await fetch(origin + "/v1/" + path, {
    redirect: "error",
    credentials: "omit",
    signal,
    cache: "no-store",
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Unavailable release");
  }
  const bytes = new Uint8Array(DOCUMENT_PACKAGE_BYTES);
  let size = 0;
  for await (const chunk of response.body) {
    if (size + chunk.byteLength > bytes.length) throw new RangeError("Response too large");
    bytes.set(chunk, size);
    size += chunk.byteLength;
  }
  return {
    body: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, size),
    ),
    signature: response.headers.get("x-exodus-signature"),
  };
}

const readIndex = Effect.fn("ExtensionCatalog.readIndex")(function* (source: Publication) {
  const { body, signature } = yield* Effect.tryPromise({
    try: (signal) => read(source.endpoint, "catalog", signal),
    catch: unavailable,
  }).pipe(Effect.timeout("5 seconds"), Effect.mapError(unavailable));
  const now = yield* Clock.currentTimeMillis;
  const snapshot = yield* Effect.try({
    try: () => {
      const verified = verifyPublication(source, body, signature, now);
      const { releases } = verified;
      if (
        new Set(releases.map((row) => JSON.stringify([row.id, row.version]))).size !==
        releases.length
      )
        throw new Error("Duplicate release");
      return verified;
    },
    catch: unavailable,
  });
  if (snapshot.head) yield* advancePublication(snapshot.head);
  return snapshot;
});

const discoverRemote = Effect.fn("ExtensionCatalog.discoverRemote")(function* (
  source: Publication,
) {
  const { head, releases } = yield* readIndex(source);
  const failures: SourceStatus["failures"][number][] = [];
  // A bad new release must not prevent the Host from withdrawing an older one.
  for (const release of releases.filter((item) => item.withdrawn))
    yield* syncPublishedVersion(source.origin, release);
  const sql = yield* SqlClient.SqlClient;
  for (const release of releases.filter((item) => !item.withdrawn).reverse()) {
    yield* Effect.gen(function* () {
      const json = yield* Effect.tryPromise({
        try: async (signal) => {
          const { body: json } = await read(source.endpoint, "packages/" + release.digest, signal);
          const { manifest } = parseDocumentPackage(json);
          if (
            documentPackageDigest(json) !== release.digest ||
            manifest.id.startsWith("exodus.") ||
            manifest.id !== release.id ||
            manifest.version !== release.version
          )
            throw new Error("Release identity mismatch");
          return json;
        },
        catch: () => ({ reason: "invalid_release" }),
      }).pipe(
        Effect.timeout("5 seconds"),
        Effect.catchTags({ TimeoutError: () => Effect.fail(unavailable()) }),
      );
      // A concurrent refresh may have accepted a newer withdrawal during the download.
      const publish = syncPublishedVersion(source.origin, release, json);
      if (head) yield* sql.withTransaction(advancePublication(head).pipe(Effect.andThen(publish)));
      else yield* publish;
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          const { id, version, digest } = release;
          failures.push({ id, version, digest, reason: failureReason(error) });
        }),
      ),
    );
  }
  return {
    origin: source.origin,
    status: failures.length ? "partial" : "refreshed",
    failures,
  } satisfies SourceStatus;
});

export const unrefreshedExtensionSources = Effect.fn("ExtensionCatalog.unrefreshed")(
  function* () {
    const { remote, local } = yield* configuredSources(true);
    return [...(remote ? [remote] : []), ...local].map(
      ({ origin }) =>
        ({
          origin,
          status: "not_refreshed",
          failures: [],
        }) satisfies SourceStatus,
    );
  },
  Effect.orElseSucceed(() => [
    { origin: "configuration", status: "unavailable", failures: [] } satisfies SourceStatus,
  ]),
);

export const discoverExtensions = Effect.fn("ExtensionCatalog.discover")(function* () {
  const { remote, local } = yield* configuredSources();
  const sources: SourceStatus[] = [];
  if (remote)
    sources.push(
      yield* discoverRemote(remote).pipe(
        Effect.orElseSucceed(
          () =>
            ({
              origin: remote.origin,
              status: "unavailable",
              failures: [],
            }) satisfies SourceStatus,
        ),
      ),
    );
  for (const source of local) {
    sources.push(
      yield* Effect.gen(function* () {
        const { json, release } = yield* readLocalRelease(source);
        yield* syncPublishedVersion(source.origin, release, json);
        return { origin: source.origin, status: "refreshed", failures: [] } satisfies SourceStatus;
      }).pipe(
        Effect.orElseSucceed(
          () =>
            ({
              origin: source.origin,
              status: "unavailable",
              failures: [],
            }) satisfies SourceStatus,
        ),
      ),
    );
  }
  return sources;
});

// Installation checks the live source again after running the candidate examples.
// Installed versions run locally without needing a permanent server connection.
export const checkPublishedVersion = Effect.fn("ExtensionCatalog.check")(function* (
  id: string,
  digest: string,
) {
  const [entry] = yield* listDocumentExtensions(id);
  const release = entry?.releases.find((item) => item.digest === digest);
  if (!release?.origin) return;
  const { remote, local } = yield* configuredSources();
  if (remote?.origin !== release.origin) {
    for (const source of local.filter((item) => item.origin === release.origin)) {
      const { release: current } = yield* readLocalRelease(source);
      if (current.digest === digest && current.id === id && current.version === release.version)
        return;
    }
    return yield* Effect.fail(unavailable());
  }
  const current = (yield* readIndex(remote)).releases.find(
    (row) => row.id === id && row.version === release.version,
  );
  if (!current || current.digest !== digest) return yield* Effect.fail(unavailable());
  if (current.withdrawn) {
    yield* syncPublishedVersion(remote.origin, current);
    return yield* Effect.fail({ reason: "withdrawn" });
  }
});
