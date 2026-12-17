// @effect-diagnostics nodeBuiltinImport:off -- host-local receipt ledger outside portable backups.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import {
  BackupError,
  BackupManageResult,
  type BackupManageRequest,
  type BackupCreateRequest,
} from "@exodus/contracts/host";
import { isNetworkPath } from "@exodus/shared/path";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { makeProtectedPathPolicy } from "../../filesystem/protectedPath.ts";
import { SqliteMigrator } from "../SqliteMigrationSupport.ts";
import { createBackup, defaultHomeDirectory, verifyBackup } from "./BackupRestore.ts";
import { hashFile } from "./archive.ts";
import { isEnoent } from "./restoreInstall.ts";

const ledger = Schema.Struct({
  schedule: BackupManageResult.fields.schedule,
  history: BackupManageResult.fields.history,
});
type Ledger = typeof ledger.Type;
const { protectionReason, isWithin } = makeProtectedPathPolicy(NodePath);
const failure = () =>
  new BackupError({
    code: "RESTORE_FAILED",
    detail:
      "Could not update the backup folder or history. Check permissions and archive ownership.",
  });
const io = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: failure });

export const makeBackupHistory = Effect.fn("BackupHistory.open")(function* (baseDir: string) {
  const lock = yield* Semaphore.make(1);
  const homeDir = defaultHomeDirectory();
  const root = NodePath.join(baseDir, "runtime");
  const file = NodePath.join(root, "backup-history.json");
  const read = io(async (): Promise<Ledger> => {
    try {
      return Schema.decodeUnknownSync(ledger)(JSON.parse(await NodeFSP.readFile(file, "utf8")));
    } catch (error) {
      if (isEnoent(error)) return { schedule: null, history: [] };
      throw error;
    }
  });
  const save = (data: Ledger) =>
    io(async () => {
      await NodeFSP.mkdir(root, { recursive: true });
      const tmp = file + "." + NodeCrypto.randomUUID();
      await NodeFSP.writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
      await NodeFSP.rename(tmp, file);
    });
  const checkFolder = async (folder: string) => {
    if (
      !NodePath.isAbsolute(folder) ||
      isNetworkPath(folder) ||
      protectionReason(folder, homeDir) ||
      isWithin(baseDir, folder)
    )
      throw failure();
    const real = await NodeFSP.realpath(folder);
    if (
      real !== NodePath.resolve(folder) ||
      !(await NodeFSP.stat(real)).isDirectory() ||
      isWithin(await NodeFSP.realpath(baseDir), real)
    )
      throw failure();
  };
  const remove = (item: Ledger["history"][number]) =>
    io(async () => {
      if (
        !item.automatic ||
        NodePath.basename(item.archivePath) !== "Exodus-auto-" + item.id + ".exodus-backup.tar.gz"
      )
        throw failure();
      await checkFolder(NodePath.dirname(item.archivePath));
      try {
        const stat = await NodeFSP.lstat(item.archivePath);
        if (
          !stat.isFile() ||
          stat.size !== item.bytes ||
          (await hashFile(item.archivePath)).sha256 !== item.digest
        )
          throw failure();
        await NodeFSP.unlink(item.archivePath);
      } catch (error) {
        if (!isEnoent(error)) throw error;
      }
    });
  const record = Effect.fn("BackupHistory.record")(function* (
    state: Ledger,
    request: BackupCreateRequest,
    id: string,
    automatic: boolean,
  ) {
    const migrator = yield* SqliteMigrator;
    if (!migrator) return yield* failure();
    const result = yield* createBackup({
      ...request,
      baseDir,
      homeDir,
      buildMigrationHead: migrator.buildMigrationHead,
    });
    if (automatic)
      yield* verifyBackup({
        archivePath: result.archivePath,
        homeDir,
        protectedBaseDir: baseDir,
        buildMigrationHead: migrator.buildMigrationHead,
      });
    const { bytes, sha256 } = yield* io(() => hashFile(result.archivePath));
    const entry = {
      id,
      archivePath: result.archivePath,
      createdAt: result.manifest.createdAt!,
      bytes,
      digest: sha256,
      automatic,
      encrypted: !!result.manifest.encrypted,
    };
    let history = [entry, ...state.history];
    yield* save({ ...state, history });
    if (automatic && state.schedule) {
      for (const old of history
        .filter((h) => h.automatic && NodePath.dirname(h.archivePath) === state.schedule?.folder)
        .slice(state.schedule.keep)) {
        yield* remove(old);
        history = history.filter((h) => h.id !== old.id);
        yield* save({ ...state, history });
      }
    }
    return result;
  });
  const exclusive = lock.withPermits(1);
  return {
    create: (input: BackupCreateRequest) =>
      exclusive(
        Effect.uninterruptible(
          Effect.flatMap(read, (state) => record(state, input, NodeCrypto.randomUUID(), false)),
        ),
      ),
    tick: exclusive(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const state = yield* read;
          const schedule = state.schedule;
          if (!schedule) return;
          const last = state.history.find(
            (h) => h.automatic && NodePath.dirname(h.archivePath) === schedule.folder,
          );
          if (
            last &&
            Date.parse(last.createdAt) + schedule.days * 86400000 > (yield* Clock.currentTimeMillis)
          )
            return;
          yield* io(() => checkFolder(schedule.folder));
          const id = NodeCrypto.randomUUID();
          yield* record(
            state,
            {
              confirmed: true,
              outputPath: NodePath.join(
                schedule.folder,
                "Exodus-auto-" + id + ".exodus-backup.tar.gz",
              ),
            },
            id,
            true,
          );
        }),
      ),
    ),
    manage: (input: BackupManageRequest) =>
      exclusive(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const state = yield* read;
            if (input.action === "schedule") {
              const schedule = input.schedule
                ? {
                    ...input.schedule,
                    folder: NodePath.isAbsolute(input.schedule.folder)
                      ? NodePath.resolve(input.schedule.folder)
                      : input.schedule.folder,
                  }
                : null;
              if (schedule) yield* io(() => checkFolder(schedule.folder));
              const next = { ...state, schedule };
              yield* save(next);
              return next;
            }
            if (input.action === "delete") {
              const entry = state.history.find((h) => h.id === input.id);
              if (!entry) return yield* failure();
              yield* remove(entry);
              const next = { ...state, history: state.history.filter((h) => h.id !== input.id) };
              yield* save(next);
              return next;
            }
            return state;
          }),
        ),
      ),
  };
});
