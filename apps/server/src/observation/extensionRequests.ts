import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import {
  ExtensionInstallRequest,
  type DocumentExtensionRequest,
  type ExtensionAssistantInput,
  type ExtensionAssistantResult,
} from "@exodus/contracts/observation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import { isVerifiedHumanOperatePrincipal } from "../access/session/HumanPrincipal.ts";
import type { VerifiedHumanPrincipal } from "../protocol/command/CommandDispatcher.ts";
import type { DocumentOperations } from "../platform/process/documentWorker.ts";
import { parseDocumentPackage } from "@exodus/observation-core/documentPackage";
import {
  acceptsDocumentIdentity,
  availableDocumentExtensions,
  bundledDocuments,
  changeDocumentExtension,
  documentPackageDigest,
  getDocumentPackage,
  listDocumentExtensions,
} from "./documentRegistry.ts";
import { checkPublishedVersion, unrefreshedExtensionSources } from "./extensionCatalog.ts";

type Caller = Pick<ExtensionInstallRequest, "botId" | "conversationId" | "runId">;
type RecordRow = { snapshot: string; status: ExtensionInstallRequest["status"] };
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ExtensionInstallRequest));
const encode = Schema.encodeEffect(Schema.fromJsonString(ExtensionInstallRequest));
const rejected = (reason: string) => ({ kind: "rejected", reason }) as const;
const example = JSON.stringify({
  manifest: {
    apiVersion: 1,
    id: "personal.upper",
    version: "1.0.0",
    provides: { name: "text.upper", major: 1 },
    input: "document",
  },
  title: "Uppercase",
  permissions: ["selection"],
  program: { apiVersion: 1, steps: [{ op: "uppercase" }] },
  tests: [{ input: "a", expected: "A" }],
});
const receipt = ({ requestId, digest, status, tests, workUnits }: ExtensionInstallRequest) =>
  ({
    kind: "requested",
    requestId,
    digest,
    status,
    tests,
    workUnits,
  }) as const;

const search = Effect.fn("ExtensionRequests.search")(function* (
  input: Extract<ExtensionAssistantInput, { action: "search" }>,
  live: Effect.Effect<boolean>,
) {
  // Search the trusted local snapshot without waiting for a publisher or sending the query.
  const sources = yield* unrefreshedExtensionSources();
  const query = input.query.toLowerCase().trim();
  const items = [];
  for (const entry of yield* availableDocumentExtensions()) {
    for (const release of entry.releases) {
      // Personal drafts and shared configuration never enter another Bot's context.
      if (
        release.withdrawn ||
        release.source === "personal" ||
        ![entry.id, release.title, release.provides.name].some((value) =>
          value.toLowerCase().includes(query),
        )
      )
        continue;
      const { title, version, digest, provides, source } = release;
      const permissions: ExtensionInstallRequest["permissions"][number][] = ["selection"];
      if (release.preview) permissions.push("manualInput");
      if (release.summary) permissions.push("observationSummary");
      items.push({
        id: entry.id,
        title,
        version,
        digest,
        provides,
        source,
        permissions,
        ...(release.runtime ? { runtime: release.runtime } : {}),
        ...(release.component ? { component: release.component } : {}),
      });
      if (items.length > 8) break;
    }
    if (items.length > 8) break;
  }
  return (yield* live)
    ? ({
        kind: "matches",
        items: items.slice(0, 8),
        more: items.length > 8,
        sources,
        ...(items.length === 0 ? { example } : {}),
      } as const)
    : rejected("permission_denied");
});

const assist = Effect.fn("ExtensionRequests.assist")(function* (
  input: ExtensionAssistantInput,
  caller: Caller,
  executor: DocumentOperations,
  live: Effect.Effect<boolean>,
) {
  if (!(yield* live)) return rejected("permission_denied");
  if (input.action === "search") return yield* search(input, live);
  const sql = yield* SqlClient.SqlClient;
  const digest = input.action === "draft" ? documentPackageDigest(input.json) : input.digest;
  const replay = Effect.gen(function* () {
    const [existing] =
      yield* sql<RecordRow>`SELECT snapshot,status FROM exodus_extension_requests WHERE run_id=${caller.runId} AND digest=${digest}`;
    if (!existing) return;
    const request = yield* decode(existing.snapshot);
    if (
      request.botId !== caller.botId ||
      request.conversationId !== caller.conversationId ||
      (input.action === "request" && input.id !== request.id)
    )
      return rejected("conflict");
    return receipt({ ...request, status: existing.status });
  });
  const prior = yield* replay;
  if (prior) return prior;
  let source: ExtensionInstallRequest["source"] = "personal";
  let origin: string | undefined;
  let json: string;
  if (input.action === "request") {
    const entry = (yield* availableDocumentExtensions()).find((row) => row.id === input.id);
    const release = entry?.releases.find((row) => row.digest === digest);
    if (!release || release.withdrawn || release.source === "personal") return rejected("missing");
    source = release.source;
    origin = release.origin;
    json =
      bundledDocuments.find((pkg) => pkg.release.digest === digest)?.json ??
      (yield* getDocumentPackage(digest, input.id));
  } else json = input.json;
  const pkg = yield* Effect.try({
    try: () => parseDocumentPackage(json),
    catch: () => ({ reason: "invalid_package" }),
  });
  const { id, version, provides } = pkg.manifest;
  if (
    !acceptsDocumentIdentity(id, json) ||
    (source === "personal" && bundledDocuments.some((p) => p.release.digest === digest))
  )
    return rejected("invalid_package");
  const [state] = yield* listDocumentExtensions(id);
  if (state?.installedDigest === digest) return rejected("already_installed");
  if (
    source === "personal" &&
    state?.releases.some((r) => r.source !== "personal" || r.version === version)
  )
    return rejected("version_conflict");
  const trial = yield* executor.execute({ operation: "trial", json });
  if (trial._tag !== "trial" || !trial.passed) return rejected("tests_failed");
  const snapshot: ExtensionInstallRequest = {
    ...caller,
    requestId: uuidV4Unsafe(),
    createdAt: DateTime.formatIso(yield* DateTime.now),
    status: "pending",
    expectedRevision: state?.revision ?? 0,
    json,
    source,
    ...(origin ? { origin } : {}),
    id,
    version,
    provides,
    digest,
    permissions: pkg.permissions,
    ...("javascript" in pkg.program ? { runtime: "quickjs" as const } : {}),
    ...(pkg.component ? { component: pkg.component } : {}),
    title: pkg.title,
    ...(pkg.author ? { author: pkg.author } : {}),
    tests: trial.tests.length,
    workUnits: trial.usage.workUnits,
  };
  const encoded = yield* encode(snapshot);
  if (!(yield* live)) return rejected("permission_denied");
  yield* sql`INSERT INTO exodus_extension_requests(request_id,conversation_id,run_id,bot_id,digest,snapshot,status)
    VALUES(${snapshot.requestId},${caller.conversationId},${caller.runId},${caller.botId},${digest},${encoded},'pending')
    ON CONFLICT(run_id,digest) DO NOTHING`;
  return (yield* replay) ?? rejected("unavailable");
});

export const extensionAssistant = Effect.fn("ExtensionRequests.tool")(function* (
  ...args: Parameters<typeof assist>
) {
  const result: ExtensionAssistantResult = yield* assist(...args).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        rejected(
          "reason" in error && typeof error.reason === "string" ? error.reason : "unavailable",
        ),
      ),
    ),
  );
  return result;
});

export const manageInstallRequests = Effect.fn("ExtensionRequests.manage")(function* (
  principal: VerifiedHumanPrincipal,
  input: Extract<DocumentExtensionRequest, { action: "requests" | "decide" }>,
  executor: DocumentOperations,
) {
  if (
    !isVerifiedHumanOperatePrincipal(principal) ||
    !principal.scopes.includes(AuthSettingsWriteScope)
  )
    return rejected("permission_denied");
  const sql = yield* SqlClient.SqlClient;
  if (input.action === "requests") {
    const filter = sql`
      WHERE (${input.conversationId ?? null} IS NULL OR conversation_id=${input.conversationId ?? null})
      ${input.requestId ? sql`AND request_id=${input.requestId}` : sql``}
      ${input.runId ? sql`AND run_id=${input.runId}` : sql``}
      AND (${input.before ?? null} IS NULL OR rowid < (SELECT rowid FROM exodus_extension_requests WHERE request_id=${input.before ?? null}))`;
    if (input.pendingOnly) {
      // The inbox needs identities, never package source or a page of completed decisions.
      const items = yield* sql<
        Pick<
          ExtensionInstallRequest,
          "requestId" | "conversationId" | "runId" | "botId" | "title" | "version" | "createdAt"
        >
      >`
        SELECT request_id AS requestId, conversation_id AS conversationId, run_id AS runId,
          bot_id AS botId, json_extract(snapshot,'$.title') AS title,
          json_extract(snapshot,'$.version') AS version, json_extract(snapshot,'$.createdAt') AS createdAt
        FROM exodus_extension_requests ${filter} AND status='pending' ORDER BY rowid DESC`;
      return { kind: "pendingRequests", items } as const;
    }
    const rows =
      yield* sql<RecordRow>`SELECT snapshot,status FROM exodus_extension_requests ${filter}
      ORDER BY rowid DESC LIMIT 9`;
    const items = yield* Effect.forEach(rows.slice(0, 8), (row) =>
      decode(row.snapshot).pipe(Effect.map((request) => ({ ...request, status: row.status }))),
    );
    const current =
      input.requestId && items[0]?.status === "pending"
        ? (yield* listDocumentExtensions(items[0].id))[0]
        : undefined;
    return { kind: "requests", items, more: rows.length > 8, ...(current && { current }) } as const;
  }
  const { requestId, digest } = input;
  const status = input.decision === "approve" ? "approved" : "rejected";
  const decision = { kind: "decision", requestId, status } as const;
  const [row] =
    yield* sql<RecordRow>`SELECT snapshot,status FROM exodus_extension_requests WHERE request_id=${requestId} AND digest=${digest}`;
  if (!row) return rejected("missing");
  if (row.status !== "pending") return row.status === status ? decision : rejected("conflict");
  const request = yield* decode(row.snapshot);
  const { id, expectedRevision, json, source } = request;
  if (
    request.requestId !== requestId ||
    request.digest !== digest ||
    documentPackageDigest(json) !== digest
  )
    return rejected("digest_mismatch");
  if (status === "approved") {
    const trial = yield* executor.execute({ operation: "trial", json });
    if (trial._tag !== "trial" || !trial.passed) return rejected("tests_failed");
    if (source === "registry") yield* checkPublishedVersion(id, digest);
  }
  // Reserve the decision and install in one transaction. Source I/O and trials stay outside it.
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [claimed] = yield* sql`UPDATE exodus_extension_requests SET status=${status}
      WHERE request_id=${requestId} AND digest=${digest} AND status='pending' RETURNING request_id`;
      if (!claimed) {
        const [current] =
          yield* sql<RecordRow>`SELECT status FROM exodus_extension_requests WHERE request_id=${requestId}`;
        return current?.status === status ? decision : rejected("conflict");
      }
      if (status === "approved") {
        const [active] =
          yield* sql`SELECT 1 FROM exodus_bots WHERE bot_id=${request.botId} AND lifecycle='active' AND deletion_barrier_at IS NULL`;
        if (!active) return yield* Effect.fail({ reason: "bot_unavailable" });
        const accepted = {
          id,
          expectedRevision,
          digest,
          ...(input.acceptPreview ? { acceptPreview: true as const } : {}),
          ...(input.acceptScript ? { acceptScript: true as const } : {}),
          ...(input.acceptSummary ? { acceptSummary: true as const } : {}),
        } as const;
        yield* changeDocumentExtension(
          source === "personal" || source === "bundled"
            ? { ...accepted, action: "installLocal", json }
            : { ...accepted, action: "install" },
        );
      }
      return decision;
    }),
  );
});
