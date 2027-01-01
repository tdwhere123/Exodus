// @effect-diagnostics nodeBuiltinImport:off -- Hash file bytes without buffering an attachment in the SQL transaction.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { SourceId, type Revision } from "@exodus/contracts/protocol/identity";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { SourceRef } from "@exodus/contracts/source";
import { splitsSurrogatePair } from "@exodus/shared/assistantCitations";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { mainMessageDigest } from "./mainMessageSources.ts";
import { lookupFormalSource, openHumanSourceReader } from "./SourceReader.ts";
import type { VerifiedHumanPrincipal } from "../../access/session/HumanPrincipal.ts";

const pageText = (text: string, offset: number, limit: number) => {
  const boundary = offset + limit;
  // Single-unit probes must still advance. Normal pages end before a split pair.
  const end = limit > 1 && splitsSurrogatePair(text, boundary) ? boundary - 1 : boundary;
  return { kind: "page", text: text.slice(offset, end), hasMore: end < text.length } as const;
};

const mediaFault: InternalFault = { _tag: "internal_fault" };

// Bind the digest and every range to the same file. Blob detects in-place writes,
// and the identity check also catches a replacement with preserved modification time.
const mediaVersion = async (path: string) => {
  const stat = await NodeFS.promises.lstat(path, { bigint: true });
  if (!stat.isFile()) throw new Error("Expected a regular media file");
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
};

const openMedia = (path: string) =>
  Effect.tryPromise({
    try: async () => {
      const version = await mediaVersion(path);
      const blob = await NodeFS.openAsBlob(path);
      const hash = NodeCrypto.createHash("sha256");
      for await (const chunk of blob.stream()) hash.update(chunk);
      const check = async () => {
        if ((await mediaVersion(path)) !== version) throw new Error("Media version changed");
      };
      await check();
      return {
        digest: hash.digest("hex"),
        size: blob.size,
        read: async (offset: number, length: number) => {
          await check();
          const bytes = await blob.slice(offset, offset + length).arrayBuffer();
          await check();
          return new Uint8Array(bytes);
        },
      };
    },
    catch: () => mediaFault,
  });

const readThreadMessageBody = Effect.fn("UnifiedSourceReader.readThreadMessage")(function* (
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
) {
  if (source.locator.kind !== "thread_message") return { kind: "not_found" } as const;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly text: string | null; readonly textType: string | null }>`
    SELECT json_extract(payload_json, '$.text') AS text,
           json_type(payload_json, '$.text') AS textType
    FROM exodus_messages
    WHERE thread_id = ${source.locator.threadId} AND message_id = ${source.locator.messageId}
    LIMIT 1
  `;
  if (row === undefined || row.textType !== "text" || row.text === null) {
    return { kind: "not_found" } as const;
  }
  if (source.digest !== mainMessageDigest(row.text)) return { kind: "digest_mismatch" } as const;
  return pageText(row.text, range.offset, range.limit);
});

const readRoomMessageBody = Effect.fn("UnifiedSourceReader.readRoomMessage")(function* (
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
) {
  if (source.locator.kind !== "room_message") return { kind: "not_found" } as const;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly bodyText: string;
    readonly revision: number;
    readonly publicationStatus: string;
  }>`
    SELECT body_text AS bodyText, revision, publication_status AS publicationStatus
    FROM exodus_room_messages
    WHERE room_id = ${source.locator.roomId} AND message_id = ${source.locator.messageId}
    LIMIT 1
  `;
  if (row === undefined) return { kind: "not_found" } as const;
  if (row.publicationStatus === "deleted") return { kind: "deleted" } as const;
  if (row.revision !== source.revision) return { kind: "revision_mismatch" } as const;
  if (mainMessageDigest(row.bodyText) !== source.digest)
    return { kind: "digest_mismatch" } as const;
  return pageText(row.bodyText, range.offset, range.limit);
});

const resolveProjectFile = Effect.fn("UnifiedSourceReader.resolveProjectFile")(function* (
  projectId: string,
  relativePath: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;
  const [project] = yield* sql<{ readonly workspaceRoot: string }>`
    SELECT workspace_root AS workspaceRoot FROM exodus_projects
    WHERE project_id = ${projectId} LIMIT 1
  `;
  if (project === undefined) return undefined;
  const root = path.resolve(project.workspaceRoot);
  const candidate = path.resolve(root, relativePath);
  const relative = path.relative(root, candidate);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return undefined;
  }
  const fs = yield* FileSystem.FileSystem;
  const realRoot = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => undefined));
  if (realRoot === undefined) return undefined;
  const realCandidate = yield* fs.realPath(candidate).pipe(Effect.orElseSucceed(() => undefined));
  if (realCandidate === undefined) return undefined;
  const realRelative = path.relative(realRoot, realCandidate);
  if (
    realRelative === "" ||
    realRelative === ".." ||
    realRelative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(realRelative)
  ) {
    return undefined;
  }
  return realCandidate;
});

const readProjectText = Effect.fn("UnifiedSourceReader.readProjectText")(function* (
  projectId: string,
  relativePath: string,
  digest: string,
  range: { readonly offset: number; readonly limit: number },
) {
  const candidate = yield* resolveProjectFile(projectId, relativePath);
  if (candidate === undefined) return { kind: "not_found" } as const;
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(candidate).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
  );
  if (text === undefined) return { kind: "not_found" } as const;
  if (mainMessageDigest(text) !== digest) return { kind: "digest_mismatch" } as const;
  return pageText(text, range.offset, range.limit);
});

const readEnvironmentEventBody = Effect.fn("UnifiedSourceReader.readEnvironmentEvent")(function* (
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
) {
  if (source.locator.kind !== "environment_event") return { kind: "not_found" } as const;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly payload: string; readonly revision: number }>`
    SELECT payload_json AS payload, source_revision AS revision FROM exodus_observation_events
    WHERE source_id = ${source.sourceId} AND subscription_id = ${source.locator.subscriptionId}
      AND event_id = ${source.locator.eventId}
    LIMIT 1
  `;
  if (row === undefined) return { kind: "not_found" } as const;
  const payloadDigest = NodeCrypto.createHash("sha256").update(row.payload).digest("hex");
  if (row.revision !== source.revision || payloadDigest !== source.digest) {
    return row.revision !== source.revision
      ? ({ kind: "revision_mismatch" } as const)
      : ({ kind: "digest_mismatch" } as const);
  }
  return pageText(row.payload, range.offset, range.limit);
});

const readAutomationReportBody = Effect.fn("UnifiedSourceReader.readAutomationReport")(function* (
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
) {
  if (source.locator.kind !== "automation_report") return { kind: "not_found" } as const;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly bodyMarkdown: string; readonly revision: number }>`
    SELECT body_markdown AS bodyMarkdown, source_revision AS revision
    FROM exodus_automation_reports
    WHERE source_id = ${source.sourceId}
      AND rule_id = ${source.locator.ruleId}
      AND report_id = ${source.locator.reportId}
    LIMIT 1
  `;
  if (row === undefined) return { kind: "not_found" } as const;
  if (row.revision !== source.revision) return { kind: "revision_mismatch" } as const;
  if (mainMessageDigest(row.bodyMarkdown) !== source.digest)
    return { kind: "digest_mismatch" } as const;
  return pageText(row.bodyMarkdown, range.offset, range.limit);
});

// Internal to the authorized SourceReader path. Storage never changes project-relative
// scope or permission: only the previously committed bytes for that exact source are read.
const readRetainedWorkArtifact = Effect.fn("UnifiedSourceReader.readRetainedWorkArtifact")(
  function* (source: SourceRef) {
    if (source.locator.kind !== "work_artifact" || source.owner.kind !== "restricted_work") {
      return { kind: "not_retained" } as const;
    }
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      readonly text: string | null;
      readonly revision: number;
      readonly digest: string;
      readonly deletedAt: string | null;
    }>`
    SELECT CASE WHEN revision = ${source.revision} AND digest = ${source.digest}
           AND deleted_at IS NULL AND publication_status = 'committed' THEN retained_text END AS text,
           revision, digest, deleted_at AS deletedAt
    FROM exodus_source_refs
    WHERE source_id = ${source.sourceId} AND native_kind = 'work_artifact' AND owner_kind = 'restricted_work'
      AND native_scope_id = ${source.locator.workItemId} AND native_id = ${source.locator.artifactId}
      AND owner_id = ${source.owner.workItemId}
    LIMIT 1
  `;
    if (row === undefined) return { kind: "not_found" } as const;
    if (row.deletedAt !== null) return { kind: "deleted" } as const;
    if (row.revision !== source.revision) return { kind: "revision_mismatch" } as const;
    if (row.digest !== source.digest) return { kind: "digest_mismatch" } as const;
    if (row.text === null) return { kind: "not_retained" } as const;
    if (
      source.metadata?.byteSize !== Buffer.byteLength(row.text, "utf8") ||
      mainMessageDigest(row.text) !== source.digest
    ) {
      return { kind: "digest_mismatch" } as const;
    }
    return { kind: "retained", text: row.text } as const;
  },
);

const readUnifiedBody = Effect.fn("UnifiedSourceReader.readBody")(function* (
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
) {
  if (source.deletedAt !== null) return { kind: "deleted" } as const;
  if (source.metadata?.location.kind === "managed_attachment") {
    return { kind: "not_found" } as const;
  }
  switch (source.locator.kind) {
    case "thread_message":
      return yield* readThreadMessageBody(source, range);
    case "room_message":
      return yield* readRoomMessageBody(source, range);
    case "project_file":
      return yield* readProjectText(
        source.locator.projectId,
        source.locator.path,
        source.digest,
        range,
      );
    case "work_artifact": {
      const retained = yield* readRetainedWorkArtifact(source);
      if (retained.kind === "retained") return pageText(retained.text, range.offset, range.limit);
      if (retained.kind !== "not_retained") return retained;
      const location = source.metadata?.location;
      if (location?.kind !== "project_relative") return { kind: "not_found" } as const;
      return yield* readProjectText(
        location.projectId,
        location.relativePath,
        source.digest,
        range,
      );
    }
    case "environment_event":
      return yield* readEnvironmentEventBody(source, range);
    case "automation_report":
      return yield* readAutomationReportBody(source, range);
  }
});

/** Read one text page for any formal locator, checking the stored digest. */
export const readUnifiedBodyPage = (
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
) =>
  readUnifiedBody(source, range).pipe(
    Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );

export const openHumanBodyReader = Effect.fn("UnifiedSourceReader.openHuman")(function* (
  principal: VerifiedHumanPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* openHumanSourceReader({
    principal,
    readBodyPage: (source, range) =>
      readUnifiedBodyPage(source, range).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.map((page) => {
          if (page.kind === "page") return page;
          return {
            kind: page.kind === "digest_mismatch" ? ("revision_mismatch" as const) : page.kind,
          };
        }),
      ),
  });
});

const findManagedAttachment = Effect.fn("UnifiedSourceReader.findAttachment")(function* (
  attachmentId: string,
) {
  if (attachmentId.length === 0 || /[/\\]|\.\./.test(attachmentId)) return undefined;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectory(config.attachmentsDir).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed([]),
    ),
  );
  const root = path.resolve(config.attachmentsDir);
  for (const entry of entries) {
    const dot = entry.indexOf(".");
    const id = dot === -1 ? entry : entry.slice(0, dot);
    if (id !== attachmentId) continue;
    const candidate = path.resolve(path.join(root, entry));
    if (candidate.startsWith(`${root}${path.sep}`)) return candidate;
  }
  return undefined;
});

const locateMedia = Effect.fn("UnifiedSourceReader.locateMedia")(function* (source: SourceRef) {
  const location = source.metadata?.location;
  if (location === undefined || location.kind === "inline_data") return undefined;
  if (location.kind === "managed_attachment") {
    return yield* findManagedAttachment(location.attachmentId);
  }
  return yield* resolveProjectFile(location.projectId, location.relativePath);
});

/** Open a read-only byte range for a managed attachment or project file after authorization. */
export const openAuthorizedMediaStream = Effect.fn("UnifiedSourceReader.openMediaStream")(
  function* (caller: ExecutionCallerContext, sourceId: SourceId, revision: Revision) {
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    const sql = yield* SqlClient.SqlClient;
    const source = yield* lookupFormalSource(sourceId).pipe(
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
    if (source === undefined) return { kind: "not_found" } as const;
    const access = yield* authorization.authorizeSourceRead(caller, source);
    if (access.decision !== "allow") return { kind: "unauthorized" } as const;
    if (source.deletedAt !== null) return { kind: "deleted" } as const;
    if (source.revision !== revision) return { kind: "revision_mismatch" } as const;
    const retained = yield* readRetainedWorkArtifact(source).pipe(
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
    if (retained.kind !== "retained" && retained.kind !== "not_retained") return retained;
    if (source.metadata === undefined) return { kind: "not_found" } as const;
    const media = yield* Effect.gen(function* () {
      if (retained.kind === "retained") {
        const bytes = new TextEncoder().encode(retained.text);
        return {
          size: bytes.byteLength,
          digest: source.digest,
          read: (offset: number, length: number) =>
            Promise.resolve(bytes.slice(offset, offset + length)),
        };
      }
      const path = yield* locateMedia(source).pipe(
        Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
      return path === undefined ? undefined : yield* openMedia(path);
    });
    if (media === undefined) return { kind: "not_found" } as const;
    if (
      media.size !== source.metadata.byteSize ||
      (source.metadata.sha256 ?? source.digest) !== media.digest
    ) {
      return { kind: "digest_mismatch" } as const;
    }
    const mimeType = source.metadata.mimeType;
    const byteSize = source.metadata.byteSize;
    const authorizeRange = Effect.fn("UnifiedSourceReader.authorizeRange")(function* () {
      const current = yield* lookupFormalSource(sourceId).pipe(
        Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
      if (current === undefined || current.deletedAt !== null) {
        return yield* Effect.fail({ _tag: "internal_fault" } as const);
      }
      const stillAllowed = yield* authorization.authorizeSourceRead(caller, current);
      if (
        stillAllowed.decision !== "allow" ||
        current.revision !== revision ||
        current.digest !== source.digest
      ) {
        return yield* Effect.fail({ _tag: "internal_fault" } as const);
      }
    });
    const readMedia = Effect.fn("UnifiedSourceReader.readMedia")(function* (
      offset: number,
      length: number,
    ) {
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0
      ) {
        return yield* Effect.fail(mediaFault);
      }
      yield* authorizeRange();
      const bytes = yield* Effect.tryPromise({
        try: () => media.read(offset, length),
        catch: () => mediaFault,
      });
      yield* authorizeRange();
      return bytes;
    });
    const read = (offset: number, length: number) =>
      readMedia(offset, length).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(SourceAuthorization.SourceAuthorization, authorization),
      );
    return { kind: "stream", sourceId, revision, mimeType, byteSize, read } as const;
  },
);
