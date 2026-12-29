// @effect-diagnostics nodeBuiltinImport:off -- hash the canonical Host-only document placement.
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { WorkspaceFileSystem } from "../../workspace/files/fs/WorkspaceFileSystem.ts";
import {
  audience,
  capture,
  documentRows,
  inspectFile,
  location,
} from "./workbenchDocumentCatalog.ts";
import { readWorkbenchRevision } from "./saveWorkbenchRevision.ts";

const invalid = { _tag: "target_invalidated" } as const;
const encodePlacement = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Tuple([Schema.String, Schema.NullOr(Schema.String), Schema.NullOr(Schema.String)]),
  ),
);

// Prepared bodies stay inside the Host. Only the immutable version reference is persisted
// in the action basis; neither this value nor the reference belongs in an execution snapshot.
export type PreparedWorkbenchVersion = {
  readonly row: Effect.Success<ReturnType<typeof documentRows>>[number];
  readonly baseDir: string;
  readonly identity: string;
  readonly digest: string;
  readonly locationDigest: string;
  readonly contents: string;
};

const versionTarget = Effect.fn("Workbench.versionTarget")(function* (
  documentId: string,
  baseDir: string,
) {
  const [row] = yield* documentRows(documentId);
  if (!row || row.pendingDigest || row.pendingMove || row.trashToken || !(yield* audience(row)))
    return yield* Effect.fail(invalid);
  const target = location(baseDir, row);
  const file = yield* inspectFile(target).pipe(Effect.mapError(() => invalid));
  if (!file) return yield* Effect.fail(invalid);
  const placement = yield* encodePlacement([file.full, row.ownerBotId, row.projectId]).pipe(
    Effect.mapError(() => invalid),
  );
  const locationDigest = NodeCrypto.createHash("sha256").update(placement).digest("hex");
  return { row, target, identity: file.identity, locationDigest };
});

// Call before entering the command transaction. Do not infer a file's current digest
// from the most recently captured row: ordinary files may have changed outside Exodus.
export const prepareWorkbenchVersions = Effect.fn("Workbench.prepareVersions")(function* (
  ids: readonly string[],
) {
  const versions: PreparedWorkbenchVersion[] = [];
  if (!ids.length) return versions;
  const config = yield* Effect.serviceOption(ServerConfig);
  const files = yield* Effect.serviceOption(WorkspaceFileSystem);
  if (Option.isNone(config) || Option.isNone(files)) return yield* Effect.fail(invalid);
  for (const documentId of ids) {
    const before = yield* versionTarget(documentId, config.value.baseDir);
    const current = yield* readWorkbenchRevision(before.target).pipe(
      Effect.provideService(WorkspaceFileSystem, files.value),
      Effect.mapError(() => invalid),
    );
    const after = yield* versionTarget(documentId, config.value.baseDir);
    if (!current || before.identity !== after.identity) return yield* Effect.fail(invalid);
    versions.push({
      row: before.row,
      baseDir: config.value.baseDir,
      identity: before.identity,
      locationDigest: before.locationDigest,
      ...current,
    });
  }
  return versions;
});

// Only catalog/permission checks and file stats occur in the SQL transaction. The
// before/after identity ties the prepared body to the file still present at admission.
export const checkWorkbenchVersionsInTx = Effect.fn("Workbench.checkVersions")(function* (
  ids: readonly string[],
  versions: readonly PreparedWorkbenchVersion[],
  save: boolean,
) {
  if (ids.length !== versions.length) return yield* Effect.fail(invalid);
  if (!ids.length) return [];
  const refs = [];
  for (const [index, documentId] of ids.entries()) {
    const prepared = versions[index]!;
    const current = yield* versionTarget(documentId, prepared.baseDir);
    const { row } = prepared;
    if (
      row.documentId !== documentId ||
      current.row.ownerBotId !== row.ownerBotId ||
      current.row.title !== row.title ||
      current.row.projectId !== row.projectId ||
      current.row.projectRoot !== row.projectRoot ||
      current.locationDigest !== prepared.locationDigest ||
      current.identity !== prepared.identity
    )
      return yield* Effect.fail(invalid);
    if (save)
      yield* capture(
        documentId,
        prepared.digest,
        prepared.contents,
        DateTime.formatIso(yield* DateTime.now),
      );
    refs.push({ documentId, digest: prepared.digest, locationDigest: prepared.locationDigest });
  }
  return refs;
});
