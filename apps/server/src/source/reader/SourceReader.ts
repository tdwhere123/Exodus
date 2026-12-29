import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  SourceRef,
  SourcePageCursor,
  type SourceReader,
  type SourceReadRequest,
} from "@exodus/contracts/source";
import {
  SourceId,
  Revision,
  NonNegativeInt,
  type ObservationRuleId,
  type SourceDisclosureId,
} from "@exodus/contracts/protocol/identity";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as HumanPrincipal from "../../access/session/HumanPrincipal.ts";
import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";

const Cursor = Schema.fromJsonString(Schema.Tuple([SourceId, Revision, NonNegativeInt]));
const encodeCursor = Schema.encodeSync(Cursor);
const decodeCursor = Schema.decodeUnknownOption(Cursor);

export function sourcePageOffset(sourceRef: SourceId, revision: Revision, cursor: string | null) {
  if (cursor === null) return 0;
  const decoded = decodeCursor(Buffer.from(cursor, "base64url").toString("utf8"));
  return Option.isSome(decoded) && decoded.value[0] === sourceRef && decoded.value[1] === revision
    ? decoded.value[2]
    : undefined;
}
const decodeSource = Schema.decodeUnknownEffect(SourceRef);
const decodeMetadataJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function sourceOwner(ownerKind: string, ownerId: string) {
  switch (ownerKind) {
    case "bot_private":
      return { kind: ownerKind, botId: ownerId };
    case "room":
      return { kind: ownerKind, roomId: ownerId };
    case "project":
      return { kind: ownerKind, projectId: ownerId };
    case "restricted_work":
      return { kind: ownerKind, workItemId: ownerId };
    case "user_private":
      return { kind: ownerKind };
  }
}

export function sourceLocator(nativeKind: string, scopeId: string, nativeId: string) {
  switch (nativeKind) {
    case "thread_message":
      return { kind: nativeKind, threadId: scopeId, messageId: nativeId };
    case "room_message":
      if (nativeId.startsWith("room-attachment:")) {
        const [, attachmentId, ...message] = nativeId.split(":");
        return { kind: nativeKind, roomId: scopeId, messageId: message.join(":"), attachmentId };
      }
      return { kind: nativeKind, roomId: scopeId, messageId: nativeId };
    case "project_file":
      return { kind: nativeKind, projectId: scopeId, path: nativeId };
    case "work_artifact":
      return { kind: nativeKind, workItemId: scopeId, artifactId: nativeId };
    case "environment_event":
      return { kind: nativeKind, subscriptionId: scopeId, eventId: nativeId };
    case "automation_report":
      return { kind: nativeKind, ruleId: scopeId, reportId: nativeId };
  }
}

export function sourceAuthor(authorKind: string, authorBotId: string | null) {
  switch (authorKind) {
    case "bot":
      return { kind: authorKind, botId: authorBotId };
    case "user":
    case "system":
      return { kind: authorKind };
  }
}

export function sourceResourceMetadata(metadata: unknown) {
  if (typeof metadata !== "object" || metadata === null) return undefined;
  if (!("workerAttemptId" in metadata)) return metadata;
  return "resourceKind" in metadata ? metadata : undefined;
}

export const lookupFormalSource = Effect.fn("ExodusSourceReader.lookupFormalSource")(function* (
  sourceId: SourceId,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* readSource(sql, sourceId);
});

const readSource = Effect.fn("ExodusSourceReader.readSource")(function* (
  sql: SqlClient.SqlClient,
  sourceId: SourceId,
) {
  const [row] = yield* sql<{
    readonly sourceId: string;
    readonly ownerKind: string;
    readonly ownerId: string;
    readonly nativeKind: string;
    readonly nativeScopeId: string;
    readonly nativeId: string;
    readonly authorKind: string;
    readonly authorBotId: string | null;
    readonly revision: number;
    readonly digest: string;
    readonly publicationStatus: string;
    readonly createdAt: string;
    readonly deletedAt: string | null;
    readonly metadataJson: string | null;
    readonly workerAttemptId: string | null;
    readonly responsibleBotId: string | null;
    readonly dispatchedByBotId: string | null;
  }>`
    SELECT source.source_id AS sourceId, owner_kind AS ownerKind, owner_id AS ownerId,
           native_kind AS nativeKind, native_scope_id AS nativeScopeId, native_id AS nativeId,
           author_kind AS authorKind, author_bot_id AS authorBotId, source.revision, digest,
           publication_status AS publicationStatus, source.created_at AS createdAt, source.deleted_at AS deletedAt,
           metadata_json AS metadataJson, attempt.attempt_id AS workerAttemptId,
           work.responsible_bot_id AS responsibleBotId,
           work.origin_initiator_bot_id AS dispatchedByBotId
    FROM exodus_source_refs AS source
    LEFT JOIN exodus_work_items AS work
      ON source.owner_kind = 'restricted_work' AND work.work_item_id = source.owner_id
    LEFT JOIN exodus_work_attempts AS attempt
      ON attempt.work_item_id = work.work_item_id
      AND (attempt.attempt_id = json_extract(source.metadata_json, '$.workerAttemptId')
        OR (source.author_kind = 'bot' AND source.native_kind = 'thread_message'
          AND source.source_id = 'worker-result:' || source.native_id
          AND source.native_scope_id = attempt.child_thread_id))
    WHERE source.source_id = ${sourceId}
  `.pipe(NodeSqliteClient.readOnly);
  if (row === undefined) return undefined;

  const {
    ownerKind,
    ownerId,
    nativeKind,
    nativeScopeId,
    nativeId,
    authorKind,
    authorBotId,
    metadataJson,
    workerAttemptId,
    responsibleBotId,
    dispatchedByBotId,
    ...ref
  } = row;
  const metadata = metadataJson === null ? undefined : yield* decodeMetadataJson(metadataJson);
  const resource = sourceResourceMetadata(metadata);
  return yield* decodeSource({
    ...ref,
    owner: sourceOwner(ownerKind, ownerId),
    locator: sourceLocator(nativeKind, nativeScopeId, nativeId),
    author:
      workerAttemptId === null
        ? sourceAuthor(authorKind, authorBotId)
        : { kind: "worker", attemptId: workerAttemptId, responsibleBotId, dispatchedByBotId },
    ...(resource === undefined ? {} : { metadata: resource }),
  });
});

type FormalBodyPage =
  | { readonly kind: "page"; readonly text: string; readonly hasMore: boolean }
  | { readonly kind: "not_found" | "revision_mismatch" | "deleted" };

export type SourceReaderHost = {
  // The formal owner must read the specified revision and digest, or report why it cannot.
  readonly readBodyPage: (
    source: SourceRef,
    range: { readonly offset: number; readonly limit: number },
  ) => Effect.Effect<FormalBodyPage, InternalFault>;
  readonly mode?: "standard" | "history_read_only";
  readonly ruleId?: ObservationRuleId;
  readonly disclosureId?: SourceDisclosureId;
} & (
  | { readonly caller: SourceAuthorization.SourceReadPrincipal; readonly principal?: never }
  | { readonly principal: HumanPrincipal.VerifiedHumanPrincipal; readonly caller?: never }
);

const authorizeSourceHost = Effect.fn("ExodusSourceReader.authorizeHost")(function* (
  authorization: SourceAuthorization.SourceAuthorization["Service"],
  host: SourceReaderHost,
  source: SourceRef,
) {
  if (host.mode === "history_read_only") {
    if (
      host.principal !== undefined ||
      HumanPrincipal.isVerifiedHumanPrincipal(host.caller) ||
      (host.caller as { readonly kind?: string }).kind === "verified_human"
    ) {
      return { decision: "deny", reason: "source_scope_denied" } as const;
    }
    return yield* authorization.authorizeHistorySourceReadOnly(host.caller, source);
  }
  const options =
    host.ruleId !== undefined || host.disclosureId !== undefined
      ? {
          ...(host.ruleId === undefined ? {} : { ruleId: host.ruleId }),
          ...(host.disclosureId === undefined ? {} : { disclosureId: host.disclosureId }),
        }
      : undefined;
  if (host.principal !== undefined) {
    if (!HumanPrincipal.isVerifiedHumanPrincipal(host.principal)) {
      return { decision: "deny", reason: "source_scope_denied" } as const;
    }
    if (authorization.authorizeHumanSourceRead !== undefined) {
      return yield* authorization.authorizeHumanSourceRead(host.principal, source);
    }
    return authorization.authorizePrincipalSourceRead !== undefined
      ? yield* authorization.authorizePrincipalSourceRead(host.principal, source, options)
      : ({ decision: "deny", reason: "source_scope_denied" } as const);
  }
  if (HumanPrincipal.isVerifiedHumanPrincipal(host.caller)) {
    if (authorization.authorizePrincipalSourceRead !== undefined) {
      return yield* authorization.authorizePrincipalSourceRead(host.caller, source, options);
    }
    return authorization.authorizeHumanSourceRead !== undefined
      ? yield* authorization.authorizeHumanSourceRead(host.caller, source)
      : ({ decision: "deny", reason: "source_scope_denied" } as const);
  }
  if ((host.caller as { readonly kind?: string }).kind === "verified_human") {
    return { decision: "deny", reason: "source_scope_denied" } as const;
  }
  return yield* authorization.authorizeSourceRead(host.caller, source, options);
});

export const openSourceReader = Effect.fn("ExodusSourceReader.open")(function* (
  host: SourceReaderHost,
) {
  const sql = yield* SqlClient.SqlClient;
  const authorization = yield* SourceAuthorization.SourceAuthorization;
  const resolve = Effect.fn("ExodusSourceReader.resolve")(function* (request: SourceReadRequest) {
    const source = yield* readSource(sql, request.sourceRef).pipe(
      Effect.tapError((cause) => Effect.logError("Exodus source lookup failed", cause)),
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
    if (source === undefined) return { kind: "not_found" } as const;
    const access = yield* authorizeSourceHost(authorization, host, source);
    if (access.decision !== "allow") return { kind: "unauthorized" } as const;
    if (source.deletedAt !== null) return { kind: "deleted" } as const;
    if (source.revision !== request.revision) return { kind: "revision_mismatch" } as const;
    return { kind: "resolved", source } as const;
  });

  const read: SourceReader["read"] = Effect.fn("ExodusSourceReader.read")(function* (request) {
    const resolved = yield* resolve(request);
    if (resolved.kind !== "resolved") return resolved;

    const { sourceRef, revision, limit, cursor } = request;
    const offset = sourcePageOffset(sourceRef, revision, cursor);
    if (offset === undefined) return { kind: "revision_mismatch" };
    const page = yield* host.readBodyPage(resolved.source, { offset, limit });
    // Formal readers may do I/O. Do not hold a SQL transaction while they run.
    const current = yield* resolve(request);
    if (current.kind !== "resolved") return current;
    if (page.kind !== "page") return page;

    const { text, hasMore } = page;
    const nextOffset = offset + text.length;
    if (
      text.length > limit ||
      (hasMore && (text.length === 0 || !Number.isSafeInteger(nextOffset)))
    ) {
      return yield* Effect.fail({ _tag: "internal_fault" } as const);
    }
    return {
      kind: "page",
      source: { sourceId: sourceRef, revision },
      ...(current.source.metadata === undefined ? {} : { metadata: current.source.metadata }),
      text,
      nextCursor: hasMore
        ? SourcePageCursor.make(
            Buffer.from(encodeCursor([sourceRef, revision, nextOffset])).toString("base64url"),
          )
        : null,
    };
  });
  return { read } satisfies SourceReader;
});

export const openHistorySourceReader = Effect.fn("ExodusSourceReader.openHistory")(
  function* (host: {
    readonly caller: ExecutionCallerContext;
    readonly readBodyPage: (
      source: SourceRef,
      range: { readonly offset: number; readonly limit: number },
    ) => Effect.Effect<FormalBodyPage, InternalFault>;
  }) {
    return yield* openSourceReader({
      caller: host.caller,
      readBodyPage: host.readBodyPage,
      mode: "history_read_only",
    });
  },
);

export const openHumanSourceReader = Effect.fn("ExodusSourceReader.openHuman")(function* (host: {
  readonly principal: HumanPrincipal.VerifiedHumanPrincipal;
  readonly readBodyPage: (
    source: SourceRef,
    range: { readonly offset: number; readonly limit: number },
  ) => Effect.Effect<FormalBodyPage, InternalFault>;
}) {
  return yield* openSourceReader({
    principal: host.principal,
    readBodyPage: host.readBodyPage,
  });
});
