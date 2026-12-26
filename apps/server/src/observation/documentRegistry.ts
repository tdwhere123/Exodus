// @effect-diagnostics-next-line nodeBuiltinImport:off -- Hash the exact UTF-8 package bytes.
import * as NodeCrypto from "node:crypto";
import { DocumentExtensionState, type DocumentRegistryChange } from "@exodus/contracts/observation";
import { BotId } from "@exodus/contracts/protocol/identity";
import {
  documentCapabilities,
  parseDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { referenceId, referencePackages } from "./documentReference.ts";

export class DocumentRegistryError extends Schema.TaggedError<
  DocumentRegistryError,
  { readonly brand: unique symbol }
>()("DocumentRegistryError", {
  reason: Schema.Literals([
    "invalid_package",
    "confirmation_required",
    "digest_mismatch",
    "conflict",
    "version_conflict",
    "missing",
    "withdrawn",
    "not_installed",
    "bot_unavailable",
  ]),
}) {}

const readGrants = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Tuple([BotId, Schema.Int]))),
);
const readReleases = Schema.decodeUnknownSync(
  Schema.fromJsonString(DocumentExtensionState.fields.releases),
);
export const documentPackageDigest = (json: string) =>
  NodeCrypto.createHash("sha256").update(json, "utf8").digest("hex");
const matches = (json: string, digest: string) => documentPackageDigest(json) === digest;

export const bundledDocuments = referencePackages.map(({ json, ...metadata }) => {
  return {
    json,
    release: {
      source: "bundled",
      ...metadata,
      digest: documentPackageDigest(json),
      withdrawn: false,
    },
  } as const;
});

// Self-reported authors never establish provenance. Only these exact release bytes own the ID.
export const acceptsDocumentIdentity = (id: string, json: string) =>
  id !== referenceId || bundledDocuments.some((pkg) => pkg.json === json);

// No program or fixture text in the catalog. Read the revision and both collections in one snapshot.
export const listDocumentExtensions = Effect.fn("DocumentRegistry.list")(function* (id?: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    id: string;
    revision: number;
    installedDigest: string | null;
    enabled: number;
    grants: string;
    releases: string;
  }>`
    SELECT extension_id AS id, revision, installed_digest AS installedDigest, enabled,
      (SELECT json_group_array(json_array(g.bot_id,g.valid_from) ORDER BY g.bot_id)
       FROM exodus_document_grants g WHERE g.extension_id = e.extension_id) AS grants,
      (SELECT json_group_array(json_patch(json_object(
        'digest', p.digest, 'source', CASE WHEN e.origin IS NULL THEN p.source ELSE 'registry' END, 'version', p.version,
        'title', json_extract(p.document, '$.title'),
        'withdrawn', json(CASE p.withdrawn WHEN 1 THEN 'true' ELSE 'false' END)
      ), json_object('author', json_extract(p.document, '$.author'),
                     'origin', e.origin,
                     'view',json_extract(p.document,'$.view'),
                     'component',json_extract(p.document,'$.component'),
                     'runtime',CASE WHEN json_type(p.document,'$.program.javascript')='text' THEN 'quickjs' END,
                     'provides',p.document -> '$.manifest.provides',
                     'requires',CASE WHEN json_type(p.document,'$.manifest.input')='object'
                       THEN p.document -> '$.manifest.input' END,
                     'navigation', p.document -> '$.navigation',
                     'summary', CASE WHEN json_extract(p.document, '$.permissions[#-1]') = 'observationSummary'
                       THEN json('true') END,
                     'preview', CASE WHEN json_extract(p.document, '$.permissions[1]') = 'manualInput'
                       THEN json('true') END)) ORDER BY p.rowid DESC)
       FROM exodus_document_packages p WHERE p.extension_id = e.extension_id) AS releases
    FROM exodus_document_extensions e
    ${id === undefined ? sql`` : sql`WHERE extension_id = ${id}`}
    ORDER BY extension_id
  `;
  return rows.map(({ grants, ...row }): DocumentExtensionState => {
    const active = readGrants(grants);
    return {
      ...row,
      enabled: row.enabled === 1,
      botIds: active.map(([botId]) => botId),
      ...(active.length && { grantValidFrom: Object.fromEntries(active) }),
      releases: readReleases(row.releases).map((release) =>
        row.id === referenceId
          ? (bundledDocuments.find((pkg) => pkg.release.digest === release.digest)?.release ??
            release)
          : release,
      ),
    };
  });
});

export const getDocumentPackage = Effect.fn("DocumentRegistry.getPackage")(function* (
  digest: string,
  id?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [pkg] = yield* sql<{ id: string; document: string; withdrawn: number }>`
    SELECT extension_id AS id, document, withdrawn FROM exodus_document_packages WHERE digest = ${digest}
  `;
  if (!pkg || (id !== undefined && pkg.id !== id))
    return yield* new DocumentRegistryError({ reason: "missing" });
  if (pkg.withdrawn) return yield* new DocumentRegistryError({ reason: "withdrawn" });
  if (!matches(pkg.document, digest))
    return yield* new DocumentRegistryError({ reason: "digest_mismatch" });
  if (!acceptsDocumentIdentity(pkg.id, pkg.document))
    return yield* new DocumentRegistryError({ reason: "invalid_package" });
  return pkg.document;
});

// The host supplies the live caller. This grant does not confer access to the document itself.
export const getAuthorizedDocumentPackage = Effect.fn("DocumentRegistry.getAuthorizedPackage")(
  function* ({
    id,
    digest,
    revision,
    botId,
    summary,
  }: {
    readonly id: string;
    readonly digest: string;
    readonly revision: number;
    readonly botId: BotId;
    readonly summary?: true;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const [pkg] = yield* sql<{ document: string }>`
      SELECT p.document FROM exodus_document_extensions e
      JOIN exodus_document_packages p ON p.extension_id = e.extension_id AND p.digest = e.installed_digest
      JOIN exodus_document_grants g ON g.extension_id = e.extension_id
      JOIN exodus_bots b ON b.bot_id = g.bot_id
      WHERE e.extension_id = ${id} AND ${revision} BETWEEN g.valid_from AND e.revision AND e.enabled = 1
        AND p.digest = ${digest} AND p.withdrawn = 0
        AND b.bot_id = ${botId} AND b.lifecycle = 'active' AND b.deletion_barrier_at IS NULL
    `;
    if (!pkg) return undefined;
    if (!matches(pkg.document, digest))
      return yield* new DocumentRegistryError({ reason: "digest_mismatch" });
    if (!acceptsDocumentIdentity(id, pkg.document)) return undefined;
    if (summary) {
      const capabilities = documentCapabilities(parseDocumentPackage(pkg.document));
      if (!capabilities.summary) return undefined;
    }
    return pkg.document;
  },
);

const storePackage = Effect.fn("DocumentRegistry.storePackage")(function* (
  change: Extract<DocumentRegistryChange, { action: "publish" | "installLocal" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { id, json, digest } = change;
  const { manifest } = yield* Effect.try({
    try: () => parseDocumentPackage(json),
    catch: () => new DocumentRegistryError({ reason: "invalid_package" }),
  });
  if (
    manifest.id !== id ||
    !acceptsDocumentIdentity(id, json) ||
    (id === referenceId && change.action === "publish")
  ) {
    return yield* new DocumentRegistryError({ reason: "invalid_package" });
  }
  if (!matches(json, digest))
    return yield* new DocumentRegistryError({ reason: "digest_mismatch" });
  const [previous] = yield* sql<{ digest: string; withdrawn: number; document: string }>`
    SELECT digest, withdrawn, document FROM exodus_document_packages
    WHERE extension_id = ${id} AND version = ${manifest.version}
  `;
  if (previous) {
    if (previous.withdrawn) return yield* new DocumentRegistryError({ reason: "withdrawn" });
    if (previous.digest !== digest)
      return yield* new DocumentRegistryError({ reason: "version_conflict" });
    if (previous.document !== json)
      return yield* new DocumentRegistryError({ reason: "digest_mismatch" });
    if (change.action === "publish") {
      yield* sql`UPDATE exodus_document_packages SET source = 'local' WHERE digest = ${digest}`;
    }
    return;
  }
  const source = change.action === "publish" ? "local" : "personal";
  yield* sql`INSERT INTO exodus_document_packages(digest, extension_id, version, source, document)
    VALUES (${digest}, ${id}, ${manifest.version}, ${source}, ${json})`;
});

const applyChange = Effect.fn("DocumentRegistry.applyChange")(function* (
  change: DocumentRegistryChange,
  origin?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const { id, expectedRevision } = change;
  // Reserve the revision with the first write. Rejections roll back this reservation.
  const [entry] =
    expectedRevision === 0
      ? yield* sql<{ installed: string | null }>`
        INSERT INTO exodus_document_extensions(extension_id, revision,origin) VALUES (${id}, 1,${origin ?? null})
        ON CONFLICT DO NOTHING RETURNING installed_digest AS installed`
      : yield* sql<{ installed: string | null }>`
        UPDATE exodus_document_extensions SET revision = revision + 1
        WHERE extension_id = ${id} AND revision = ${expectedRevision}
        AND (${["installLocal", "publish", "withdraw"].includes(change.action) ? 1 : 0}=0 OR origin IS ${origin ?? null})
        RETURNING installed_digest AS installed`;
  if (!entry) return yield* new DocumentRegistryError({ reason: "conflict" });
  if (change.action === "publish" || change.action === "installLocal") yield* storePackage(change);
  let next = entry.installed;
  switch (change.action) {
    case "publish":
      break;
    case "install":
    case "installLocal": {
      const json = yield* getDocumentPackage(change.digest, id);
      const caps = documentCapabilities(parseDocumentPackage(json));
      if (
        (caps.runtime && !change.acceptScript) ||
        (caps.preview && !change.acceptPreview) ||
        (caps.summary && !change.acceptSummary)
      )
        return yield* new DocumentRegistryError({ reason: "confirmation_required" });
      next = change.digest;
      break;
    }
    case "withdraw": {
      const [pkg] = yield* sql<{ withdrawn: number }>`
        SELECT withdrawn FROM exodus_document_packages
        WHERE extension_id = ${id} AND digest = ${change.digest} AND source = 'local'`;
      if (!pkg) return yield* new DocumentRegistryError({ reason: "missing" });
      if (pkg.withdrawn) return yield* new DocumentRegistryError({ reason: "withdrawn" });
      yield* sql`UPDATE exodus_document_packages SET withdrawn = 1 WHERE digest = ${change.digest}`;
      if (entry.installed === change.digest) next = null;
      break;
    }
    default:
      if (!entry.installed) return yield* new DocumentRegistryError({ reason: "not_installed" });
      if (change.action === "uninstall") {
        next = null;
      } else if (change.action === "grant") {
        const [bot] = yield* sql`SELECT 1 FROM exodus_bots WHERE bot_id = ${change.botId}
          AND lifecycle = 'active' AND deletion_barrier_at IS NULL`;
        if (!bot) return yield* new DocumentRegistryError({ reason: "bot_unavailable" });
        yield* sql`INSERT INTO exodus_document_grants(extension_id, bot_id,valid_from)
          VALUES (${id}, ${change.botId},${expectedRevision + 1}) ON CONFLICT DO NOTHING`;
      } else if (change.action === "revoke") {
        yield* sql`DELETE FROM exodus_document_grants WHERE extension_id = ${id} AND bot_id = ${change.botId}`;
      } else {
        // Re-enabling an installation must never revive a pre-disable request.
        if (change.action === "enable")
          yield* sql`UPDATE exodus_document_grants
          SET valid_from=${expectedRevision + 1} WHERE extension_id=${id} AND EXISTS (
            SELECT 1 FROM exodus_document_extensions WHERE extension_id=${id} AND enabled=0)`;
        yield* sql`UPDATE exodus_document_extensions SET enabled = ${change.action === "enable" ? 1 : 0}
          WHERE extension_id = ${id}`;
      }
  }
  if (next !== entry.installed) {
    yield* sql`DELETE FROM exodus_document_grants WHERE extension_id = ${id}`;
    yield* sql`UPDATE exodus_document_extensions SET installed_digest = ${next}, enabled = 0 WHERE extension_id = ${id}`;
  }
  const [state] = yield* listDocumentExtensions(id);
  return state!;
});

export const changeDocumentExtension = Effect.fn("DocumentRegistry.change")(function* (
  change: DocumentRegistryChange,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(applyChange(change));
});

/** Only discovery can mutate a publisher-owned release. A repeated index is a no-op. */
export const syncPublishedVersion = Effect.fn("DocumentRegistry.sync")(function* (
  origin: string,
  release: { id: string; version: string; digest: string; withdrawn: boolean },
  json?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const { id, version, digest, withdrawn } = release;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const [row] = yield* sql<{
        origin: string | null;
        revision: number;
        digest: string | null;
        withdrawn: number | null;
      }>`
      SELECT e.origin,e.revision,p.digest,p.withdrawn FROM exodus_document_extensions e
      LEFT JOIN exodus_document_packages p ON p.extension_id=e.extension_id AND p.version=${version}
      WHERE e.extension_id=${id}`;
      // An unrelated withdrawn ID must never block revocations from this origin.
      if (withdrawn && (!row?.digest || row.origin !== origin)) return;
      if (row && row.origin !== origin)
        return yield* new DocumentRegistryError({ reason: "conflict" });
      if (row?.digest && row.digest !== digest)
        return yield* new DocumentRegistryError({ reason: "version_conflict" });
      if (withdrawn) {
        if (row?.digest && !row.withdrawn)
          yield* applyChange(
            { id, action: "withdraw", expectedRevision: row.revision, digest },
            origin,
          );
        return;
      }
      if (row?.withdrawn) return yield* new DocumentRegistryError({ reason: "withdrawn" });
      if (!row?.digest && json !== undefined)
        yield* applyChange(
          { id, action: "publish", expectedRevision: row?.revision ?? 0, json, digest },
          origin,
        );
    }),
  );
});

// Bundled versions are discoverable without creating a registry row or a revision.
export const availableDocumentExtensions = Effect.fn("DocumentRegistry.available")(function* () {
  const stored = yield* listDocumentExtensions();
  const installed = stored.find((entry) => entry.id === referenceId);
  const reference: DocumentExtensionState = {
    id: referenceId,
    revision: installed?.revision ?? 0,
    installedDigest: installed?.installedDigest ?? null,
    enabled: installed?.enabled ?? false,
    botIds: installed?.botIds ?? [],
    ...(installed?.grantValidFrom && { grantValidFrom: installed.grantValidFrom }),
    releases: bundledDocuments.map((pkg) => pkg.release),
  };
  return [reference, ...stored.filter((entry) => entry.id !== referenceId)];
});
