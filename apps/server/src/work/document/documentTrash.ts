// @effect-diagnostics nodeBuiltinImport:off -- move ordinary files without replacing a destination.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { AuthFilesystemWriteScope } from "@exodus/contracts/access";
import type { BotId } from "@exodus/contracts/protocol/identity";
import type { WorkbenchDocumentCommand } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { validDocumentName } from "../../platform/filesystem/documentPath.ts";
import { readContentRevision } from "../../workspace/files/fs/fileContentRevision.ts";
import { documentRows, inspectFile, location, type Receipt } from "./workbenchDocumentCatalog.ts";

type Management = Extract<
  WorkbenchDocumentCommand,
  {
    action: "trash" | "restore" | "purge" | "forgetMissing" | "resumeMove";
  }
>;
const conflict = { kind: "conflict" } as const;
const ok = { kind: "ok" } as const;
const unavailable = (cause: unknown) => ({
  _tag: "DocumentUnavailable" as const,
  code: (cause as NodeJS.ErrnoException).code,
});
const stat = async (path: string) =>
  NodeFSP.lstat(path, { bigint: true }).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
// ctime changes on link/unlink. The inode, mtime and captured digest survive both.
const identity = (file: NonNullable<Awaited<ReturnType<typeof stat>>>) =>
  [file.dev, file.ino, file.size, file.mtimeNs].join("/");

// Unknown size can also mean permission loss, a symlink, or a non-regular file.
// Only ENOENT below a verified managed directory authorizes record removal.
export const confirmedMissing = (baseDir: string, row: Receipt) =>
  Effect.tryPromise({
    try: async () => {
      if (row.projectId || !validDocumentName(row.title)) return false;
      const root = await NodeFSP.realpath(baseDir);
      const path = NodePath.join(root, location(baseDir, row).relativePath);
      const parent = NodePath.dirname(path);
      for (const directory of [NodePath.dirname(parent), parent]) {
        const info = await stat(directory);
        if (!info) return true;
        if (!info.isDirectory() || (await NodeFSP.realpath(directory)) !== directory) return false;
      }
      return !(await stat(path));
    },
    catch: unavailable,
  }).pipe(Effect.orElseSucceed(() => false));

const deleteRecord = Effect.fn("Workbench.deleteRecord")(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM exodus_document_reply_edits WHERE document_id=${id}`;
  yield* sql`DELETE FROM exodus_workbench_documents WHERE document_id=${id}`;
  return ok;
});

const prepare = Effect.fn("Workbench.prepareMove")(function* (
  row: Receipt,
  baseDir: string,
  action: "trash" | "restore" | "purge",
  name?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const file = yield* inspectFile(location(baseDir, row));
  if (!file) return { kind: "missing" } as const;
  const snapshot = yield* Effect.tryPromise({
    try: async () => {
      const info = await stat(file.full);
      const revision = await readContentRevision(file.full);
      return info && revision ? { identity: identity(info), digest: revision.digest } : null;
    },
    catch: unavailable,
  });
  if (!snapshot || (yield* inspectFile(location(baseDir, row)))?.identity !== file.identity)
    return conflict;
  if (
    row.trashToken &&
    row.trashIdentity !== (row.trashTitle ? "sha256:" + snapshot.digest : file.identity)
  )
    return conflict;
  const to =
    action === "trash"
      ? "exodus-trash-" + NodeCrypto.randomUUID()
      : action === "restore"
        ? (name ?? row.trashTitle ?? row.title)
        : "";
  if (action !== "purge" && !validDocumentName(to)) return { kind: "invalid" } as const;
  if (to && to !== row.title) {
    const taken =
      yield* sql`SELECT 1 FROM exodus_workbench_documents WHERE owner_bot_id=${row.ownerBotId}
      AND project_id IS NULL AND (title=${to} OR move_to=${to})`;
    if (
      taken.length ||
      (yield* Effect.tryPromise({
        try: () => stat(NodePath.join(NodePath.dirname(file.full), to)),
        catch: unavailable,
      }))
    )
      return conflict;
  }
  yield* sql`UPDATE exodus_workbench_documents SET pending_digest=${snapshot.digest},
    move_identity=${snapshot.identity}, move_kind=${action}, move_to=${to} WHERE document_id=${row.documentId}`;
  return { kind: "prepared", id: row.documentId } as const;
});

// A failed commit can leave either name or both. Never unlink an unrelated
// replacement and never use rename(), which would clobber an arriving file.
const finish = Effect.fn("Workbench.finishMove")(function* (id: string, baseDir: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* documentRows(id);
  if (
    !row?.pendingMove ||
    !row.pendingDigest ||
    row.moveTo == null ||
    row.projectId !== null ||
    !validDocumentName(row.title) ||
    (row.pendingMove !== "purge" && !validDocumentName(row.moveTo))
  )
    return conflict;
  const to = row.moveTo;
  const target = location(baseDir, row);
  const moved = yield* Effect.tryPromise({
    try: async () => {
      const root = await NodeFSP.realpath(baseDir);
      const from = NodePath.join(root, target.relativePath);
      const dir = NodePath.dirname(from);
      if ((await NodeFSP.realpath(dir)) !== dir) return false;
      const dest = to ? NodePath.join(dir, to) : null;
      const source = await stat(from);
      const present = dest && dest !== from ? await stat(dest) : null;
      const matches = async (path: string, info: NonNullable<typeof source>) =>
        info.isFile() &&
        identity(info) === row.moveIdentity &&
        (await readContentRevision(path))?.digest === row.pendingDigest;
      if (present && dest && !(await matches(dest, present))) {
        return source?.nlink === 1n && (await matches(from, source))
          ? ("occupied" as const)
          : false;
      }
      if (!source) return dest === null || present?.nlink === 1n;
      if (!(await matches(from, source)) || source.nlink !== (present ? 2n : 1n)) return false;
      if (dest === from) return true;
      if (dest && !present) {
        try {
          await NodeFSP.link(from, dest);
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code === "EEXIST") return "occupied" as const;
          throw cause;
        }
      }
      const current = await stat(from);
      if (!current || current.nlink !== (dest ? 2n : 1n) || !(await matches(from, current)))
        return false;
      if (dest) {
        const installed = await stat(dest);
        if (!installed || identity(installed) !== row.moveIdentity) return false;
      }
      await NodeFSP.unlink(from);
      return true;
    },
    catch: unavailable,
  });
  if (!moved) return conflict;
  if (moved === "occupied") {
    yield* sql`UPDATE exodus_workbench_documents SET pending_digest=NULL, move_to=NULL,
      move_identity=NULL, move_kind=NULL WHERE document_id=${id}`;
    return conflict;
  }
  if (row.pendingMove === "purge") return yield* deleteRecord(id);
  const trash = row.pendingMove === "trash";
  yield* sql`UPDATE exodus_workbench_documents SET title=${to}, trash_title=${trash ? row.title : null},
    trash_token=${trash ? NodeCrypto.randomUUID() : null}, trash_identity=${trash ? "sha256:" + row.pendingDigest : null},
    pending_digest=NULL, move_to=NULL, move_identity=NULL, move_kind=NULL WHERE document_id=${id}`;
  return ok;
});

export const manageDocument = Effect.fn("Workbench.manageDocument")(function* (
  input: Management | { action: "releaseName"; botId: BotId; name: string },
  baseDir: string,
  principal?: VerifiedHumanPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  const staged = yield* sql.withTransaction(
    Effect.gen(function* () {
      const prior =
        input.action === "releaseName"
          ? (yield* sql<{ id: string }>`SELECT document_id AS id FROM exodus_workbench_documents
          WHERE owner_bot_id=${input.botId} AND project_id IS NULL AND title=${input.name}
          AND trash_token IS NOT NULL AND trash_title IS NULL`)[0]?.id
          : input.documentId;
      if (!prior) return ok;
      if (
        !isVerifiedHumanOperatePrincipal(principal) ||
        !principal.scopes.includes(AuthFilesystemWriteScope)
      )
        return { kind: "denied" } as const;
      const [row] = yield* documentRows(prior);
      if (!row) return { kind: "missing" } as const;
      if (row.projectId !== null || !validDocumentName(row.title))
        return { kind: "denied" } as const;
      if (input.action === "resumeMove")
        return row.pendingMove ? ({ kind: "prepared", id: prior } as const) : conflict;
      if (row.pendingDigest) return conflict;
      if (input.action === "releaseName") return yield* prepare(row, baseDir, "trash");
      if (input.action === "forgetMissing") {
        if (
          !input.confirmed ||
          input.title !== (row.trashTitle ?? row.title) ||
          input.trashToken !== (row.trashToken ?? null)
        )
          return conflict;
        if (!(yield* confirmedMissing(baseDir, row))) return conflict;
        return yield* deleteRecord(prior);
      }
      if (
        input.action === "trash"
          ? !!row.trashToken
          : !row.trashToken || input.trashToken !== row.trashToken
      )
        return conflict;
      if (input.action === "purge" && !input.confirmed) return { kind: "denied" } as const;
      return yield* prepare(
        row,
        baseDir,
        input.action,
        input.action === "restore" ? input.name : undefined,
      );
    }),
  );
  return staged.kind === "prepared"
    ? yield* sql.withTransaction(finish(staged.id, baseDir))
    : staged;
});
