import {
  DOCUMENT_PACKAGE_BYTES,
  parseDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import { parseUniqueJson } from "@exodus/observation-core/documentProgram";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  documentPackageDigest,
  listDocumentExtensions,
  syncPublishedVersion,
} from "./documentRegistry.ts";

const index = Schema.Struct({
  apiVersion: Schema.Literal(1),
  releases: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isBetweenLength(1, 128)),
      version: Schema.String.check(Schema.isBetweenLength(1, 32)),
      digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
      withdrawn: Schema.Boolean,
    }),
  ).check(Schema.isMaxLength(64)),
});
const decode = Schema.decodeUnknownSync(index, { onExcessProperty: "error" });
const unavailable = () => ({ reason: "catalog_unavailable" as const });

// Only the Host operator sets the source. A Web request or a package cannot supply an endpoint.
const catalogOrigin = Effect.fn("ExtensionCatalog.origin")(function* () {
  const port = yield* Config.Int("EXODUS_EXTENSION_CATALOG_PORT").pipe(
    Effect.mapError(unavailable),
  );
  if (port < 1 || port > 65535) return yield* Effect.fail(unavailable());
  return "http://127.0.0.1:" + port;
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
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size));
}

const readIndex = Effect.fn("ExtensionCatalog.readIndex")(function* (origin: string) {
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const { releases } = decode(parseUniqueJson(await read(origin, "catalog", signal)));
      if (
        new Set(releases.map((row) => JSON.stringify([row.id, row.version]))).size !==
        releases.length
      )
        throw new Error("Duplicate release");
      return releases;
    },
    catch: unavailable,
  }).pipe(Effect.timeout("5 seconds"), Effect.mapError(unavailable));
});

export const discoverExtensions = Effect.fn("ExtensionCatalog.discover")(function* () {
  const origin = yield* catalogOrigin();
  const releases = yield* readIndex(origin);
  // A bad new release must not prevent the Host from withdrawing an older one.
  for (const release of releases.filter((item) => item.withdrawn))
    yield* syncPublishedVersion(origin, release);
  for (const release of releases.filter((item) => !item.withdrawn).reverse()) {
    const json = yield* Effect.tryPromise({
      try: async (signal) => {
        const json = await read(origin, "packages/" + release.digest, signal);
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
    yield* syncPublishedVersion(origin, release, json);
  }
});

// Installation checks the live index again after running the candidate examples.
// Installed versions run locally without needing a permanent server connection.
export const checkPublishedVersion = Effect.fn("ExtensionCatalog.check")(function* (
  id: string,
  digest: string,
) {
  const [entry] = yield* listDocumentExtensions(id);
  const release = entry?.releases.find((item) => item.digest === digest);
  if (!release?.origin) return;
  const origin = yield* catalogOrigin();
  if (origin !== release.origin) return yield* Effect.fail(unavailable());
  const current = (yield* readIndex(origin)).find(
    (row) => row.id === id && row.version === release.version,
  );
  if (!current || current.digest !== digest) return yield* Effect.fail(unavailable());
  if (current.withdrawn) {
    yield* syncPublishedVersion(origin, current);
    return yield* Effect.fail({ reason: "withdrawn" });
  }
});
